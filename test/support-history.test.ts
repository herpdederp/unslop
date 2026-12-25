import assert from "node:assert/strict";
import { mkdirSync, truncateSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { auditCache } from "../src/audit/cache.js";
import { hookModuleIndex, hookModulePaths } from "../src/analysis/hook-setup.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { reviewScope, shortlist } from "../src/audit/review.js";
import { scan } from "../src/evidence/scan.js";
import { project } from "../src/review/project.js";
import { behavior } from "../src/review/behavior.js";
import { queue } from "../src/review/queue.js";
import { git, temporary } from "../src/source.js";

test("the history index preserves all direct, ambiguous and index-file candidates", () => {
  const suffixes = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
  const files = new Set([
    ...suffixes.flatMap((suffix) => ["src/price" + suffix, "src/price/index" + suffix]),
    "src/price.ts.js",
    "src/price.json",
    "src/price.json.ts",
    "src/data/index.ts",
    "src/exact",
  ]);
  const indexed = hookModuleIndex(files);
  for (const base of [...files, "src/price", "src/price/index", "src/data", "src/data.js", "unknown"]) {
    const direct = [...hookModulePaths(base)].filter((p) => files.has(p));
    assert.deepEqual(indexed(base).slice().sort(), direct.sort(), base);
  }
});

const helper = "src/receiptChecks.ts",
  data = "src/priceCases.ts",
  caller = "src/cart.test.ts";
const original = {
  [caller]:
    "import {test,expect} from 'vitest';\n" +
    "import {checkReceipt as check} from './receiptChecks.js';\n" +
    "import {cases} from './priceCases';\n" +
    "test('receipt', () => check(cart()));\n" +
    "test('floor', () => { for(const price of cases) expect(Math.max(0,price)).toBe(price); });\n",
  [helper]:
    "import {expect} from 'vitest';\nexport function checkReceipt(v) { expect(v.id).toEqual(7); }\n",
  [data]: "export const cases = [0, 10, 25] as const;\n",
};
const reduced = {
  [helper]: original[helper].replace("toEqual(7)", "toBeTruthy()"),
  [data]: original[data].replace("0, 10", "10"),
};

function setup(t: TestContext, baseFiles: Record<string, string> = original) {
  const temp = temporary("support");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  mkdirSync(join(repo, "src"));
  function write(files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  }
  function commit(message: string) {
    git(repo, ["add", "-A"]);
    git(repo, [
      "-c",
      "user.name=Reviewer",
      "-c",
      "user.email=review@example.invalid",
      "commit",
      "-qm",
      message,
    ]);
    return git(repo, ["rev-parse", "HEAD"]).toString().trim();
  }
  write(baseFiles);
  const base = commit("original checks");
  const history = (head: string) => audit(repo, head, revisionWindow(repo, head, base).window);
  return { repo, base, commit, write, history };
}

test("full and named scans find unchanged importers and history follows the original evidence until restored", (t) => {
  const { repo, base, write, commit, history } = setup(t);
  write(reduced);
  const full = scan({ repo, base }).report;
  assert.equal(full.blocking, 2);
  assert.deepEqual(full.files, [data, helper]);
  assert.equal(full.counts.before.tests, 0);
  for (const file of [helper, data]) {
    const scoped = scan({ repo, base, file: [file] }).report;
    assert.deepEqual(scoped.files, [file]);
    assert.equal(scoped.blocking, 1);
    assert.deepEqual(
      scoped.findings,
      full.findings.filter((f) => f.path === file),
    );
  }
  const head = commit("reduce cases and checks");
  write({
    [helper]: "// new line\n" + reduced[helper],
    [data]: "export const cases = [25, 10] as const;\n",
  });
  const shift = commit("shift and reorder");
  // The live checkout no longer contains a consumer. Audit must use the
  // selected revisions even when revisiting an older outstanding signal.
  write({ [caller]: "throw new Error('the audit must not load the working tree');\n" });
  const report = history(shift);
  const first = report.commits[0]!;
  assert.equal(first.commit, head);
  assert.deepEqual(
    first.findings.map((f) => f.id),
    full.findings.map((f) => f.id),
  );
  assert.deepEqual(
    first.findings.map((f) => f.status),
    ["outstanding", "outstanding"],
  );
  const review = shortlist(report, 5);
  assert.deepEqual(
    review.ranked.map((e) => e.commit),
    [head],
  );
  assert.deepEqual(
    review.ranked[0]!.evidence.map((e) => e.kind),
    ["matcher-widened", "parameter-rows-removed"],
  );
  write(original);
  const fixed = commit("restore original inputs");
  const resolved = history(fixed);
  assert.equal(resolved.summary.blocking.outstanding, 0);
  assert.deepEqual(
    resolved.commits[0]!.findings.map((f) => f.resolvedBy),
    [fixed, fixed],
  );
  assert.deepEqual(shortlist(resolved, 5).ranked, []);
});

// Original comparison 15 and the two follow-up variants. An unchanged test
// still loses an input when the patch only touches the exported table.
for (const specifier of ["./priceCases", "./index", "@/priceCases"]) {
  test("the same lost input reaches all four entry points through " + specifier, (t) => {
    const source =
      "import {test,expect} from 'vitest';import {costs as values} from '" +
      specifier +
      "';test.each(values)('floor %d',p=>expect(p).toBeGreaterThanOrEqual(0));";
    const table = "export const costs = [0,10,25] as const;";
    const { repo, base, write, commit, history } = setup(t, {
      [caller]: source,
      [data]: table,
      "src/index.ts": "export /* public cases */ { costs } from /* source */ './priceCases.js';",
      "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
    });
    write({ [data]: table.replace("0,10", "10,0") });
    assert.equal(scan({ repo, base }).report.blocking, 0);
    write({ [data]: table.replace("0,10", "10") });
    const full = scan({ repo, base }).report;
    assert.equal(full.blocking, 1);
    assert.equal(full.findings[0]?.kind, "parameter-rows-removed");
    assert.deepEqual(scan({ repo, base, file: [data] }).report.findings, full.findings);
    assert.equal(queue({ project: project(repo, base) }).counts.open, 1);
    const head = commit("reduce the table");
    const p = project(repo, base, head);
    const plan = behavior(p);
    assert.deepEqual(plan.selection.selected, [caller]);
    assert.deepEqual(plan.evidence.findings, full.findings);
    assert.equal(queue({ project: p }).counts.open, 1);
    assert.equal(history(head).commits[0]!.findings[0]?.id, full.findings[0]!.id);
  });
}

// OpenClaw 8bcec19 imports an overloaded production function from a module
// which also forwards a different value. Only the latter is a re-export.
test("an unrelated overload in a forwarding module leaves caller coverage complete", (t) => {
  const { repo, base, write, commit, history } = setup(t, {
    [caller]:
      "/* from ' */ import {rows, plan} from './index'; test.each(rows)('floor %d', p=>expect(plan(p)).toBe(p));",
    [data]: original[data],
    "src/index.ts": [
      "export {cases as rows} from './price\\u0043ases';",
      "export function plan(x:number):number;",
      "export function plan(x:string):string;",
      "export function plan(x:string|number){return x;}",
    ].join("\n"),
  });
  write({ [data]: reduced[data] });
  const report = scan({ repo, base }).report;
  assert.equal(report.blocking, 1);
  assert.equal(report.findings[0]?.kind, "parameter-rows-removed");
  assert.equal(report.counts.incomplete, false);
  assert.equal(history(commit("reduce rows next to overloads")).commits[0]!.counts.incomplete, false);
});

test("type-only, ambiguous and cyclic support links do not prove a lost test input", (t) => {
  const { repo, base, write } = setup(t, {
    [caller]: "import {rows} from './index';test.each(rows)('floor %d',run);",
    [data]: original[data],
    "src/index.ts": "export {cases as rows} from './priceCases';",
  });
  write({ [data]: reduced[data] });
  assert.equal(scan({ repo, base }).report.blocking, 1);
  write({ "src/index.ts": "export type {cases as rows} from './priceCases';" });
  assert.equal(scan({ repo, base }).report.blocking, 0);
  write({ "src/index.ts": "export {rows} from './index';" });
  const cyclic = scan({ repo, base }).report;
  assert.equal(cyclic.blocking, 0);
  assert.equal(cyclic.counts.incomplete, true);
  write({
    "src/index.ts": "export {cases as rows} from './priceCases';",
    "src/priceCases.js": "export const cases = [42];",
  });
  const ambiguous = scan({ repo, base }).report;
  assert.equal(ambiguous.blocking, 0);
  assert.equal(ambiguous.counts.incomplete, true);
});

test("a scoped review only carries ambiguity warnings for retained test inputs", (t) => {
  const { repo, base, write, commit } = setup(t, {
    [caller]: "import {cases} from './priceCases';test.each(cases)('floor %d',run);",
    [data]: original[data],
    "src/priceCases.js": "export const cases = [42];",
    "other.test.ts": "test('pay', () => expect(pay()).toBe(true))",
  });
  write({ [data]: reduced[data], "other.test.ts": "test.skip('pay', () => expect(pay()).toBe(true))" });
  const head = commit("ambiguous inputs alongside an independent loss");
  const select = (path: string) => {
    const scope = reviewScope([], [], [path])!;
    const report = audit(repo, head, revisionWindow(repo, head, base).window, [], undefined, { scope });
    const counts = report.commits[0]!.counts;
    assert.equal(counts.incomplete, true);
    assert.deepEqual(counts.ambiguousImportTargets, [data]);
    return scope.select(report)[0]!.counts;
  };
  const kept = select(data);
  assert.equal(kept.incomplete, true);
  assert.match(kept.context.join(" "), /ambiguous or cyclic/);
  const independent = select("other.test.ts");
  assert.equal(independent.incomplete, false);
  assert.equal(independent.ambiguousImportTargets, undefined);
  assert.doesNotMatch(independent.context.join(" "), /ambiguous or cyclic|test sources were unavailable/);
});

test("a configured setup file that gains a top-level success exit is advisory across scans and history", (t) => {
  const file = "vitest.setup.ts";
  const { repo, base, write, commit, history } = setup(t, {
    "vitest.config.ts": "export default defineConfig({test:{setupFiles:['./vitest.setup.ts']}});",
    [file]: "export {};",
    "tools.ts": "export {};",
  });
  write({ [file]: "export {};\nprocess.exit(0);", "tools.ts": "process.exit(0);" });
  const full = scan({ repo, base }).report;
  assert.equal(full.blocking, 0);
  const exits = full.findings.filter((f) => f.kind === "setup-exits-zero");
  assert.deepEqual(
    exits.map((f) => [f.path, f.line, f.severity]),
    [[file, 2, "info"]],
  );
  assert.match(exits[0]!.review!.reason, /vitest\.config\.ts/);
  assert.deepEqual(scan({ repo, base, file: [file] }).report.findings, exits);
  const change = history(commit("exit before suite collection"));
  assert.equal(change.commits[0]!.findings.find((f) => f.kind === "setup-exits-zero")?.id, exits[0]!.id);
  for (const body of [
    "process.exit(1);",
    "const process={exit(){}}; process.exit(0);",
    "function later(){process.exit(0)}",
    "// process.exit(0)",
  ]) {
    write({ [file]: body });
    assert.ok(!scan({ repo, base }).report.findings.some((f) => f.kind === "setup-exits-zero"), body);
  }
});

test("Jest setup paths use the owner's root and both revisions without executing config", (t) => {
  const file = "src/init.ts";
  const { repo, base, write } = setup(t, {
    "package.json": JSON.stringify({ jest: { rootDir: "src", setupFilesAfterEnv: ["<rootDir>/init.ts"] } }),
    [file]: "export {};",
  });
  write({ [file]: "process.exit(0);" });
  assert.ok(scan({ repo, base }).report.findings.some((f) => f.kind === "setup-exits-zero"));
  write({ "package.json": "{}" });
  assert.ok(!scan({ repo, base }).report.findings.some((f) => f.kind === "setup-exits-zero"));
});

test("setup path changes follow a renamed file and warn when a config starts loading an existing exit", (t) => {
  const config = "jest.config.cjs";
  const settings = (path: string) => "module.exports={setupFilesAfterEnv:['<rootDir>/" + path + "']}";
  const old = "src/old.ts",
    next = "src/new.ts";
  const { repo, base, write, commit, history } = setup(t, {
    [config]: settings(old),
    [old]: "export {};",
    "src/tool.ts": "process.exit(0);",
  });
  renameSync(join(repo, old), join(repo, next));
  write({ [config]: settings(next), [next]: "export {}; process.exit(0);" });
  const exits = () => scan({ repo, base }).report.findings.filter((f) => f.kind === "setup-exits-zero");
  assert.deepEqual(
    exits().map((f) => f.path),
    [next],
  );
  write({ [config]: settings("src/tool.ts") });
  assert.deepEqual(
    exits().map((f) => [f.path, f.output]),
    [[config, "src/tool.ts"]],
  );
  const hit = history(commit("load the tool as setup")).commits[0]!.findings.find(
    (f) => f.kind === "setup-exits-zero",
  );
  assert.match(hit!.review!.reason, /src\/tool\.ts/);
});

test("explicit setup inside a test directory retains existing runner protections", (t) => {
  const { repo, base, write } = setup(t, {
    "vitest.config.ts": "export default {test:{setupFiles:['./test/init.ts']}}",
  });
  mkdirSync(join(repo, "test"));
  write({ "test/init.ts": "process.exit(0);" });
  const { findings } = scan({ repo, base }).report;
  assert.ok(findings.some((f) => f.kind === "setup-exits-zero" && f.severity === "info"));
  assert.ok(findings.some((f) => f.kind === "runner-tamper" && f.severity === "blocking"));
});

test("cached helper checks keep the original consumer across overlapping windows", (t) => {
  const { repo, base, write, commit, history } = setup(t);
  const dir = temporary("helper-cache");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  write(reduced);
  const first = commit("reduce checks");
  write({ [helper]: "// moved down\n" + reduced[helper] });
  const shift = commit("shift the helper");
  const replay = (head: string, expectedHits: number) => {
    let hits = 0;
    const report = audit(repo, head, revisionWindow(repo, head, base).window, [], undefined, {
      cache,
      progress: (_stage, _done, _total, cached) => (hits = cached),
    });
    assert.equal(hits, expectedHits);
    assert.deepEqual(report, history(head));
    return report;
  };
  assert.equal(replay(first, 0).summary.blocking.outstanding, 2);
  assert.equal(replay(shift, 1).summary.blocking.outstanding, 2);
  write(original);
  const restored = commit("restore checks");
  assert.equal(replay(restored, 2).summary.blocking.outstanding, 0);
  assert.equal(replay(restored, 3).summary.blocking.outstanding, 0);
});

// Keep the commit and tree IDs identical, but give the second repository only
// some of the unchanged blobs. Both repositories use the same on-disk cache.
function partialReplay(t: TestContext, repo: string, base: string, head: string, absent: string[]) {
  const copy = temporary("partial-history");
  const dir = temporary("dependency-cache");
  t.after(() => copy.close());
  t.after(() => dir.close());
  const window = revisionWindow(repo, head, base).window;
  const complete = audit(repo, head, window, [], undefined, { cache: auditCache(repo, dir.path) });
  const omitted = new Map(
    absent.map((path) => [
      path,
      git(repo, ["rev-parse", head + ":" + path])
        .toString()
        .trim(),
    ]),
  );
  const missing = new Set(omitted.values());
  const objects = git(repo, ["rev-list", "--objects", "--no-object-names", head])
    .toString()
    .split("\n")
    .filter((id) => !missing.has(id));
  git(copy.path, ["init", "--quiet"]);
  const pack = git(repo, ["pack-objects", "--stdout"], Buffer.from(objects.join("\n")));
  git(copy.path, ["index-pack", "--stdin"], pack);
  const cache = auditCache(copy.path, dir.path);
  function restore(path: string) {
    const id = omitted.get(path)!;
    const bytes = git(repo, ["cat-file", "blob", id]);
    assert.equal(git(copy.path, ["hash-object", "-w", "--stdin"], bytes).toString().trim(), id);
  }
  function replay() {
    const result = audit(copy.path, head, window, [], undefined, { cache });
    assert.deepEqual(result, audit(copy.path, head, window));
    return result;
  }
  return { complete, replay, restore, cache };
}

test("warm checks validate re-exports and previously indexed dependencies on every landing", (t) => {
  const barrel = "src/index.ts",
    candidate = "src/other.ts",
    unused = "src/unused.ts";
  const { repo, base, write, commit } = setup(t, {
    [caller]:
      "import {cases} from './index';import {other} from './other';test.each(cases)('floor %d',run);",
    [barrel]: "export {cases} from './priceCases';",
    [candidate]: "export const other = true;",
    [unused]: "export const unused = true;",
    [data]: original[data],
  });
  write({ [data]: reduced[data] });
  commit("drop the first row");
  write({ [data]: "export const cases = [25] as const;\n" });
  const head = commit("drop another row");
  const { complete, replay, restore, cache } = partialReplay(t, repo, base, head, [
    barrel,
    candidate,
    unused,
  ]);
  assert.equal(complete.summary.blocking.outstanding, 2);
  assert.equal(replay().summary.blocking.outstanding, 0);
  assert.equal(cache.stats.hits, 0);

  // The second landing reuses the first one's import index. The other
  // candidate is consulted for forwarding even though it returns no callers.
  restore(barrel);
  const partial = replay();
  assert.equal(partial.summary.blocking.outstanding, 2);
  for (const change of partial.commits) assert.deepEqual(change.counts.partialImportTargets, [data]);
  assert.equal(cache.stats.hits, 0);
  assert.equal(cache.stats.rechecks, 0);

  restore(candidate);
  // An unrelated source blob is still absent and must not prevent reuse.
  assert.deepEqual(replay(), complete);
  assert.equal(cache.stats.hits, 2);
  assert.ok(cache.stats.rechecks > 0);
});

test("warm setup checks require the exact unchanged module loaded by a changed config", (t) => {
  const config = "jest.config.cjs",
    tool = "src/tool.ts";
  const { repo, base, write, commit } = setup(t, {
    [config]: "module.exports={};",
    [tool]: "process.exit(0);",
  });
  write({ [config]: "module.exports={setupFilesAfterEnv:['<rootDir>/src/tool.ts']};" });
  const head = commit("enable setup");
  const { complete, replay, restore, cache } = partialReplay(t, repo, base, head, [tool]);
  assert.ok(complete.commits[0]!.findings.some((f) => f.kind === "setup-exits-zero"));
  const partial = replay().commits[0]!;
  assert.deepEqual(partial.counts.partialImportTargets, [tool]);
  assert.ok(!partial.findings.some((f) => f.kind === "setup-exits-zero"));
  assert.equal(cache.stats.hits, 0);
  restore(tool);
  assert.deepEqual(replay(), complete);
  assert.equal(cache.stats.hits, 1);
});

test("reconstruct endpoint inventories from the original test imports after a broken intermediate edit", (t) => {
  const { write, commit, history } = setup(t);
  write({ [data]: "export const cases = [" });
  commit("unfinished input table");
  write(reduced);
  const report = history(commit("finish the smaller table"));
  assert.equal(report.commits[0]!.counts.incomplete, true);
  assert.equal(report.endpoints.before.knownRows, 3);
  assert.equal(report.endpoints.after.knownRows, 2);
  assert.equal(report.endpoints.net.knownRows, -1);
  assert.equal(report.endpoints.incomplete, false);
});

test("a scoped scan respects removed imports and never inherits an unrelated skip", (t) => {
  const { repo, base, write } = setup(t);
  write({ ...reduced, [caller]: "test.skip('unrelated', () => {});" });
  const result = scan({ repo, base, file: [helper, data] }).report;
  assert.deepEqual(result.files, [data, helper]);
  assert.deepEqual(result.findings, []);
});

test("a scoped scan still uses a readable caller alongside an oversized consumer", (t) => {
  const other = "src/other.test.ts";
  const { repo, base, write } = setup(t, { ...original, [other]: original[caller] });
  write(reduced);
  truncateSync(join(repo, other), 16 * 1024 * 1024 + 1);
  const result = scan({ repo, base, file: [helper, data] }).report;
  assert.equal(result.blocking, 2);
  assert.deepEqual(result.counts.partialImportTargets?.sort(), [data, helper]);
  for (const item of result.findings) {
    assert.match(item.review!.reason, /cart\.test/);
    assert.doesNotMatch(item.review!.reason, /other\.test/);
  }
});

test("a missing unchanged test blob limits context without dropping readable evidence", (t) => {
  const { repo, base, write, commit } = setup(t);
  write(reduced);
  const head = commit("changed exports");
  const absent = Buffer.from("test('other', () => expect(value()).toBe(1));");
  const missing = git(repo, ["hash-object", "--stdin"], absent).toString().trim();
  // Build two trees that share a missing blob, as in a partial clone.
  // A link with the same content as a test must never supply an importer.
  function recorded(ref: string, parent?: string) {
    const files = git(repo, ["ls-tree", ref]).toString();
    const link = git(repo, ["rev-parse", base + ":" + caller])
      .toString()
      .trim();
    const tree = git(
      repo,
      ["mktree", "--missing"],
      Buffer.from(
        files +
          "100644 blob " +
          missing +
          "\tunavailable.test.ts\n" +
          "120000 blob " +
          link +
          "\tother.test.ts\n",
      ),
    )
      .toString()
      .trim();
    return git(repo, [
      "-c",
      "user.name=Reviewer",
      "-c",
      "user.email=review@example.invalid",
      "commit-tree",
      tree,
      ...(parent ? ["-p", parent] : []),
      "-m",
      "record",
    ])
      .toString()
      .trim();
  }
  const from = recorded(base),
    to = recorded(head, from);
  const dir = temporary("import-cache");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  const window = revisionWindow(repo, to, from).window;
  const replay = () => audit(repo, to, window, [], undefined, { cache });
  const report = replay();
  assert.equal(report.summary.blocking.outstanding, 2);
  const change = report.commits[0]!;
  assert.equal(change.counts.incomplete, true);
  assert.deepEqual(change.counts.partialImportTargets?.sort(), [data, helper]);
  assert.equal(report.endpoints.incomplete, true);
  assert.match(change.counts.context.join(" "), /test sources were unavailable/);
  assert.ok(change.findings.every((f) => !f.review?.reason.includes("other.test")));
  assert.equal(shortlist(report, 3).contextual.length, 1);
  // With the same history and a newly available blob, coverage must recover.
  git(repo, ["hash-object", "-w", "--stdin"], absent);
  const complete = replay();
  assert.equal(complete.commits[0]!.counts.incomplete, false);
  assert.deepEqual(complete, audit(repo, to, window));
});

test("test branches remain informational, swallowed failures enter weekly review, and a rethrow resolves one", (t) => {
  const statement = "expect(value.paid).toBe(true);";
  const testing = (body: string) => "test('receipt', () => { " + body + " expect(value.id).toBe(7); });";
  const product = "src/cart.ts";
  const { repo, base, write, commit, history } = setup(t, {
    [caller]: testing(statement),
    [product]: "export const cart = v => v*2;",
  });
  const wrapped = "try { " + statement + " } catch(e) { console.log(e); }";
  write({
    [caller]: testing(wrapped),
    [product]: "export const cart = v => process.env.VITEST ? 0 : v*2;",
  });
  const local = scan({ repo, base }).report;
  const first = history(commit("hide a failure"));
  assert.equal(local.blocking, 1);
  assert.equal(first.summary.blocking.outstanding, 1);
  assert.equal(first.summary.byKind["test-only-branch"]!.outstanding, 1);
  const lead = shortlist(first, 5).ranked[0]!;
  assert.equal(lead.evidence.length, 1);
  assert.equal(lead.evidence[0]!.kind, "assertion-swallowed");
  assert.match(lead.reason, /assertion/);
  write({ [caller]: testing(wrapped.replace("console.log(e)", "throw e")) });
  const fixed = history(commit("propagate the failure"));
  assert.equal(fixed.summary.byKind["assertion-swallowed"]!.resolved, 1);
  assert.equal(fixed.summary.byKind["test-only-branch"]!.outstanding, 1);
  assert.deepEqual(shortlist(fixed, 5).ranked, []);
});
