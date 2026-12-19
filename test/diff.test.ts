import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/analysis/diff.js";
import { editId, evidence, routeEvidence } from "../src/analysis/evidence.js";
import { symbolIndex } from "../src/analysis/syntax.js";
import { digest, filePath } from "../src/core.js";
import { assertPolicyEvolution, policySchema, specSchema } from "../src/policy.js";
import { invoice, policy } from "./fixtures.js";

test("T2.surface · additions do not net against removals, public members cost surface", () => {
  const result = analyze(
    {
      "src/index.ts": "export interface User { id:string; } export const old = 0;",
      "src/schema.sql": "CREATE TABLE users(id int);",
      "package.json": '{"dependencies":{"old":"1"}}',
    },
    {
      "src/index.ts":
        "export interface User { id:string; name:string; } export const next = 0; app.get('/api/new', f)",
      "src/schema.sql": "CREATE TABLE users(id int, name text);",
      "package.json": '{"dependencies":{"new":"1"}}',
    },
    invoice,
    policy(),
  );
  assert.deepEqual(result.surface.count, {
    exports: 1,
    public_members: 1,
    endpoints: 1,
    schema_fields: 1,
    dependencies: 1,
  });
  assert.deepEqual(result.over.sort(), ["dependencies", "public_members", "schema_fields"]);
  assert.ok(result.classes.includes("public-api"));
  assert.ok(result.classes.includes("unknown"));
  assert.ok(result.surface.removals.exports.includes("src/index.ts#old"));
  assert.equal(result.risk, "High");
});
test("T2.signatures · changed types, inferred members, dependency versions and uncertain route facts", () => {
  const p = policy();
  p.risk.dependencies["known"] = "money";
  const change = (a: string, b: string, path = "src/index.ts") =>
    analyze({ [path]: a }, { [path]: b }, invoice, p);
  const first = change(
    "interface User { id:string }; export { User as U };",
    "interface User { id:number; quota:number }; export { User as U };",
  );
  assert.deepEqual(first.surface.additions.public_members, ["src/index.ts#U.quota"]);
  assert.deepEqual(first.surface.signatures, ["src/index.ts"]);
  assert.equal(
    change("export const a = { id:1 };", "export const a = { id:1, x:2 }").surface.count.public_members,
    1,
  );
  const original = "export function calc(n:number): number {return n;}";
  assert.equal(change(original, original.replace("n:number", "n:string")).risk, "High");
  assert.deepEqual(change(original, original.replace("return n", "return n+1")).surface.signatures, []);
  const manifest = (v: string) => JSON.stringify({ dependencies: { known: v } });
  const upgrade = change(manifest("1"), manifest("2"), "package.json");
  assert.ok(upgrade.classes.includes("money"));
  assert.equal(upgrade.surface.count.dependencies, 0);
  const remove = change(manifest("1"), "{}", "package.json");
  assert.ok(remove.classes.includes("money") && remove.classes.includes("D2"));
  assert.ok(change("app.post(route,handler)", "app.post(path,handler)").classes.includes("unknown"));
});
test("T2.classify · independently detect path, D1, test deletion and gate changes", () => {
  const p = policy();
  const before = {
    "src/auth/id.ts": "type Local = string; const n = 1;",
    "test/check.ts": "it('real',()=>expect(1).toBe(1))",
  };
  const after = { "src/auth/id.ts": "const n = 1;", "AGENTS.md": "new policy" };
  const result = analyze(before, after, invoice, p);
  for (const tag of ["D1", "authentication", "test-deletion", "gate"] as const)
    assert.ok(result.classes.includes(tag), tag);
  assert.ok(result.edits.some((e) => e.kind === "protected"));
  assert.equal(analyze({}, { "src/invoices/work.ts": "function run(){}" }, invoice, p).risk, "High");
  assert.equal(analyze({}, { "src/other.ts": "app.post('/new', handler)" }, invoice, p).risk, "High");
  assert.equal(
    analyze({ "src/main.ts": "let a=2;" }, { "src/main.ts": "// note\nlet a=2;" }, invoice, p).risk,
    "Low",
  );
  const tests = analyze({}, { "test/new.test.ts": "it('ok',()=>expect(1).toBe(1))" }, invoice, p);
  assert.equal(tests.risk, "Low");
  assert.deepEqual(tests.tests, ["test/new.test.ts > ok"]);
  assert.equal(
    analyze(
      {},
      Object.fromEntries(Array.from({ length: 7 }, (_, i) => ["src/" + i + ".ts", "void 0"])),
      invoice,
      p,
    ).soft,
    true,
  );
});
test("T3.snapshots · exact scope only, opaque and sibling outputs require review", () => {
  const { path } = invoice.expected_evidence_changes[0]!;
  const render = (heading: string, other: string) =>
    `exports["export-dialog-heading"]="${heading}";\nexports["other"]="${other}";`;
  const edits = evidence(path, render("a", "b"), render("c", "d"), policy().risk).edits;
  assert.deepEqual(
    routeEvidence(edits, invoice, []).map((e) => e.bucket),
    ["pre-approved", "undeclared"],
  );
  assert.equal(
    routeEvidence(edits, invoice, [{ edit: editId(edits[1]!), reason: "spelling correction" }])[1]!.bucket,
    "declared",
  );
  assert.equal(
    routeEvidence(evidence(path, "base", "changed", policy().risk).edits, invoice, [])[0]!.bucket,
    "undeclared",
  );
  assert.throws(() =>
    specSchema.parse({
      ...invoice,
      expected_evidence_changes: [{ kind: "snapshot", path: "ui/**", output: "*" }],
    }),
  );
});
test("T7.shortcut · suppressions, type loosening, runner, assertion and mock changes", () => {
  const before = `it("returns invoice",()=>{expect(real()).toEqual([123]);expect(count).toBe(1)});`;
  const after = `// @ts-expect-error
    const x = input as any; x!.run();
    vi.mock("./real"); it.skip("returns invoice",()=>{expect(real()).toBeTruthy(); process.exit(0)});
    try { work() } catch (e) {return;}`;
  const result = evidence("test/x.test.ts", before, after, policy().risk);
  const kinds = result.edits.map((e) => e.kind);
  for (const expected of [
    "suppression",
    "any",
    "cast",
    "non-null",
    "mock",
    "disabled-test",
    "runner-tamper",
    "matcher-widened",
  ])
    assert.ok(kinds.includes(expected), expected);
  assert.ok(result.warnings.includes("silent-catch"));
  for (const path of [
    ".github/workflows/build.yml",
    "tsconfig.json",
    "eslint.config.js",
    "vitest.config.ts",
    "knip.json",
    "ci/policy.yml",
    "AGENTS.md",
  ]) {
    assert.ok(
      evidence(path, "", "// hi", policy().risk).edits.some((e) => e.kind === "protected"),
      path,
    );
  }
});
test("T11.policy · safe paths, fail-closed history and principal separation", () => {
  const p = policy("full");
  assert.equal(policySchema.parse({ ...p, history: undefined }).history, "snapshot");
  assert.throws(() => assertPolicyEvolution(policy(), p), /permanent/);
  assert.throws(() => assertPolicyEvolution(p, { ...p, risk: { ...p.risk, baseline: [digest("new")] } }));
  assert.throws(() => policySchema.parse({ ...p, authority: { ...p.authority, reviewers: ["10"] } }));
  for (const path of [
    "/root",
    "../escape",
    ".git/config",
    "A\\.env",
    "x/./y",
    "C:/foo",
    "a//b",
    "path/.GIT/hidden",
    "GIT~1/config",
    "path/git~12.lock",
  ])
    assert.equal(filePath.safeParse(path).success, false, path);
  // Only the short name of Git's own directory is reserved.
  for (const path of ["src/digit~1.ts", "legit~1/index.ts"])
    assert.equal(filePath.safeParse(path).success, true, path);
  assert.equal(
    symbolIndex({ "src/api.ts": "/** Reuse this */\nexport function shared() {}" })[0]!.purpose,
    "Reuse this",
  );
});
