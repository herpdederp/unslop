import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, deletionClasses, digest, type Tree } from "../src/core.js";
import type { Spec } from "../src/policy.js";
import { exerciseSelector, recordDecoys, scoreDecoys, shadow } from "../src/trim/decoys.js";
import { graph } from "../src/trim/inventory.js";
import { discover, select, verifyTrim, type Base, type Selection } from "../src/trim/selector.js";
import { proposals } from "../src/trim/supervised.js";
import { typeRemoval } from "../src/trim/transform.js";
import { policy } from "./fixtures.js";
import { doc, enrolled, t0 } from "./decisions.js";

function input(tree: Tree): Base {
  const p = policy();
  return {
    tree,
    commit: "a".repeat(40),
    policy: p,
    at: t0,
    active: [],
    modified: Object.fromEntries(Object.keys(tree).map((k) => [k, t0 - 15 * DAY])),
    normal: graph(tree, { issues: [] }),
  };
}
function specFor(b: Base, p: Selection) {
  const spec: Spec = {
    ...doc,
    declared_class: p.kind,
    hard_surface: { exports: 0, public_members: 0, endpoints: 0, schema_fields: 0, dependencies: 0 },
    soft_surface: { internal_files: 0 },
    standing: {
      kind: p.kind,
      version: "1",
      purpose: p.purpose,
      preserve: "no runtime change",
      allowed: ["**"],
      maxLines: 400,
    },
  };
  b.policy.standing = [digest(spec)];
  return spec;
}
const emitted = { "src/index.js": "export const a=1;\n", "src/index.d.ts": "export declare const a=1;\n" };
const output = { emitted, skipped: false, findings: [] };
const outputs = { base: output, candidate: output };
test("T5.D1 · module-local types, two clean outputs, exact patch, latest inventory and history", () => {
  const path = "src/index.ts";
  const b = input({ [path]: "type Gone = string;\nexport const a=1;\n" });
  const p = discover(b)[0]!,
    spec = specFor(b, p);
  assert.equal(p.kind, "D1");
  const result = select(b, p);
  assert.ok(result.trace.proposed, result.trace.reason);
  assert.deepEqual(result.after, { [path]: "export const a=1;\n" });
  assert.ok(verifyTrim(b, p, spec, result.after!, result.proof!, outputs).passed);
  assert.throws(
    () => verifyTrim(b, p, spec, { [path]: "export const a=2;\n" }, result.proof!, outputs),
    /changed/,
  );
  for (const key of Object.keys(emitted)) {
    const candidate = { ...output, emitted: { ...emitted, [key]: "changed" } };
    assert.throws(
      () => verifyTrim(b, p, spec, result.after!, result.proof!, { ...outputs, candidate }),
      /declarations/,
    );
  }
  assert.throws(
    () => verifyTrim({ ...b, commit: "b".repeat(40) }, p, spec, result.after!, result.proof!, outputs),
    /changed/,
  );
  b.policy.risk.inventory.version = "2";
  assert.throws(() => verifyTrim(b, p, spec, result.after!, result.proof!, outputs), /changed/);
  b.active = [path];
  assert.equal(select(b, p).trace.filtered, "active");
  b.modified[path] = t0 - 1;
  assert.equal(select(b, p).trace.filtered, "young");
  for (const unsafe of [
    "type Gone = string;",
    "export type Gone = string;",
    "type Gone = string; export const n: Gone = 's';",
    "interface Gone {} interface Gone {} export {};",
    "declare global { interface Gone {} } export {};",
  ])
    assert.throws(() => typeRemoval(path, unsafe, "Gone"));
  assert.match(typeRemoval(path, "import type { Gone } from './a.js'; export {};", "Gone").reason, /^TS/);
});
test("T5.D2 · preserve route registration, reject deletion of live call and helper, default graph and release-only tools", () => {
  const path = "src/index.ts";
  const b = input({
    [path]:
      'export function register(route:string){ return route; }\nconst unused = register("/health");\n',
  });
  const p: Selection = {
    id: "t",
    kind: "D2",
    purpose: "Remove unused local",
    targets: [{ kind: "local", path, name: "unused" }],
  };
  const spec = specFor(b, p);
  const r = select(b, p);
  assert.ok(r.trace.proposed, r.trace.reason);
  assert.ok(r.after![path]!.includes('register("/health");'));
  assert.throws(
    () =>
      verifyTrim(
        b,
        p,
        spec,
        { [path]: "export function register(route:string){ return route; }\n" },
        r.proof!,
        outputs,
      ),
    /changed/,
  );
  const live = input({
    [path]: 'import {serve} from "./server.js"; serve();',
    "src/server.ts": "export function serve(){}",
  });
  live.normal!.files.push("src/server.ts");
  const file: Selection = { ...p, targets: [{ path: "src/server.ts", kind: "file" }] };
  assert.equal(select(live, file).trace.proposed, false);
  assert.equal(
    select(live, { ...file, kind: "D3", targets: [...file.targets, { path, kind: "file" }] }).trace
      .proposed,
    false,
  );
  const dependency = input({
    [path]: "export {};",
    "package.json": '{"devDependencies":{"release-push":"1"}}',
    ".github/workflows/release.yml": "run: release-push deploy",
  });
  dependency.normal!.dependencies = ["package.json#release-push"];
  const dep: Selection = {
    ...p,
    targets: [{ path: "package.json", kind: "dependency", name: "release-push" }],
  };
  assert.equal(select(dependency, dep).trace.reason, "release-or-runtime-use");
  dependency.normal!.production = true;
  assert.equal(select(dependency, dep).trace.reason, "unverified-graph");
});
test("T5.lockfile · dependency removal respects a protected lockfile in a hidden directory", () => {
  const path = "nested/.tool/package.json",
    lock = "nested/.tool/package-lock.json";
  const pkg = { dependencies: { "unused-leaf": "1" } };
  const b = input({
    "src/index.ts": "export {};",
    [path]: JSON.stringify(pkg),
    [lock]: JSON.stringify({
      lockfileVersion: 3,
      packages: { "": pkg, "node_modules/unused-leaf": { version: "1.0.0" } },
    }),
  });
  b.normal!.dependencies = [path + "#unused-leaf"];
  const p = discover(b).find((item) => item.targets[0]!.kind === "dependency")!;
  const allowed = select(b, p);
  assert.ok(allowed.trace.proposed, allowed.trace.reason);
  assert.deepEqual(allowed.proof!.diff, [lock, path]);
  b.policy.risk.protected.push("**/package-lock.json");
  const blocked = select(b, p);
  assert.equal(blocked.trace.proposed, false);
  assert.equal(blocked.trace.reason, "not-allowed");
  assert.equal(blocked.after, undefined);
});
test("T5.hidden · the guards against a trim cover hidden paths and built-in names in any case", () => {
  const unused = (path: string, body = "export const a = 1;\n") => {
    const b = input({ "src/index.ts": "export {};", [path]: body });
    b.normal!.files.push(path);
    return b;
  };
  const file = (path: string): Selection => ({
    id: "t",
    kind: "D2",
    purpose: "Remove unused file",
    targets: [{ path, kind: "file" }],
  });
  assert.ok(select(unused("lib/.gen/a.ts"), file("lib/.gen/a.ts")).trace.proposed);
  for (const path of ["scripts/run.ts", "scripts/.hidden/run.ts", "tools/Scripts/.cache/run.ts"])
    assert.equal(select(unused(path), file(path)).trace.reason, "protected-file", path);
  const generated = "lib/.gen/generated/a.ts";
  const excluded = unused(generated);
  excluded.policy.risk.inventory.exclusions = { "**/generated/**": "Generated client" };
  assert.equal(select(excluded, file(generated)).trace.reason, "excluded");
  const typed = unused(generated, "type Gone = string;\nexport const a = 1;\n");
  typed.policy.risk.inventory.exclusions = { "**/generated/*.ts": "Generated client" };
  const type = discover(typed).find((p) => p.kind === "D1" && p.targets[0]!.path === generated)!;
  assert.equal(select(typed, type).trace.reason, "annotated-exception");
});
test("T5.discovery · exact local and value import edits keep runtime effects and module scope", () => {
  const path = "src/index.ts";
  const body =
    'import {boot} from "./startup.js";\nimport {type Info} from "./data.js";\nexport function register() {}\nconst unused = register();\nconst used = 1;\nexport const answer = used;\n';
  const b = input({
    [path]: body,
    "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
    "src/startup.ts": "export const boot=42;",
    "src/data.ts": "export interface Info {}",
  });
  const items = proposals(b).filter((p) => p.trace.proposed && p.selection.kind === "D2");
  assert.deepEqual(
    items.map((p) => p.selection.targets[0]!.name),
    ["boot", "unused"],
  );
  assert.equal(items[0]!.files?.[path], body.replace("{boot} from ", ""));
  assert.equal(items[1]!.files?.[path], body.replace("const unused = ", ""));
  assert.equal(
    select(b, { ...items[0]!.selection, targets: [{ kind: "import", path, name: "Info" }] }).trace.proposed,
    false,
  );
  const lonely = input({ [path]: "export {};", "src/alone.ts": "export function alone(){}" });
  lonely.normal!.exports.push("src/alone.ts#alone");
  assert.equal(proposals(lonely)[0]!.trace.reason, "module-scope-changed");
});
test("T5.D3/D4 · only owned tests and uniform active branches", () => {
  const b = input({
    "src/index.ts": "export {};",
    "src/abandoned.ts": "export function gone(){}",
    "test/abandoned.test.ts": 'import {gone} from "../src/abandoned.js"; test("gone",gone);',
  });
  b.production = { ...b.normal!, production: true, files: ["src/abandoned.ts"] };
  const cluster = discover(b).find((c) => c.kind === "D3")!;
  const result = select(b, cluster);
  assert.ok(result.trace.proposed, result.trace.reason);
  assert.deepEqual(pathsOf(result.after!), ["src/index.ts"]);
  const flag = input({ "src/index.ts": 'export const ui=flagEnabled("old-ui") ? "yes" : "no";' });
  flag.policy.risk.inventory.flagReaders = ["flagEnabled"];
  flag.policy.risk.inventory.flagEnvironments = ["prod", "dev"];
  const selection: Selection = {
    kind: "D4",
    purpose: "Retire rollout",
    id: "flag",
    targets: [{ kind: "flag", path: "src/index.ts", name: "old-ui" }],
    flag: {
      reader: "flagEnabled",
      reference: digest("proof"),
      provider: "provider",
      environments: { prod: true, dev: false },
      observed: t0,
      validUntil: t0 + DAY,
      exceptions: [],
    },
  };
  assert.equal(select(flag, selection).trace.proposed, false);
  selection.flag!.environments.dev = true;
  assert.equal(select(flag, selection).after?.["src/index.ts"], 'export const ui=("yes");');
  selection.flag!.exceptions = ["staff"];
  assert.equal(select(flag, selection).trace.proposed, false);
});
function pathsOf(t: Tree) {
  return Object.keys(t);
}
test("T6.decoys · complete private selector trace required, live proposals reset all deletion classes", async () => {
  const b = input({ "src/index.ts": "export {};" });
  const { manifest, traces, score } = await exerciseSelector(b, "D1");
  assert.ok(score.pass, JSON.stringify(traces));
  b.policy.risk.inventory.flagEnvironments = ["demo", "release"];
  b.policy.risk.inventory.flagReaders = ["flagEnabled"];
  const flag = await exerciseSelector(b, "D4");
  assert.ok(flag.score.pass, JSON.stringify(flag.traces));
  assert.equal(scoreDecoys("D1", [], []).pass, false);
  assert.equal(
    scoreDecoys(
      "D1",
      manifest,
      traces.map((t) => ({ ...t, filtered: "young", evaluated: false })),
    ).pass,
    false,
  );
  const dead = manifest.find((m) => m.label === "dead")!.id;
  assert.equal(
    scoreDecoys(
      "D1",
      manifest,
      traces.map((t) => (t.id === dead ? { ...t, proposed: false } : t)),
    ).misses.length,
    1,
  );
  const { base, tasks, manifest: hidden } = shadow(b, "D2");
  base.normal = graph(base.tree, {
    issues: tasks.flatMap((t) =>
      t.targets.map((target) => ({ file: target.path, files: [{ name: target.path }] })),
    ),
  });
  const real = tasks.map((task) => select(base, task).trace);
  assert.equal(scoreDecoys("D2", hidden, real).pass, true, JSON.stringify(real));
  const dynamic = hidden.find((m) => m.dynamic)!.id;
  const unsafe = scoreDecoys(
    "D2",
    hidden,
    real.map((t) => (t.id === dynamic ? { ...t, proposed: true } : t)),
  );
  const s = enrolled();
  for (const tag of deletionClasses) s.tracks[tag]!.earned = 1;
  recordDecoys(s, unsafe, s.approved, t0);
  assert.ok(s.blockedInventory);
  assert.ok(deletionClasses.every((tag) => s.tracks[tag]!.earned === 0));
});
