import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Tree } from "../src/core.js";
import { compareSources } from "../src/check/compare.js";
import { checkProject } from "../src/check/check.js";
import { knipIssues, styleIssues } from "../src/check/reports.js";
import { project } from "../src/review/project.js";
import { queue } from "../src/review/queue.js";
import { graph } from "../src/trim/inventory.js";
import { fixture } from "./review-fixture.js";

const pkg = "package.json",
  main = "src/index.ts",
  lib = "src/lib.ts";
const manifest = (dependencies: string[] = []) =>
  JSON.stringify({
    name: "sample",
    main,
    dependencies: Object.fromEntries(dependencies.map((n) => [n, "1.0.0"])),
  });
const root = { [pkg]: manifest() };
function code(after: string, before = "", typed = false) {
  return compareSources({ [main]: before }, { [main]: after }, [], typed).added;
}
const total =
  "export function total(items:number[]){ const subtotal=items.length; const tax=subtotal*2; return subtotal+tax }";
const copy = total
  .replace("total(", "copy(")
  .replaceAll("subtotal", "amount")
  .replaceAll("items", "rows")
  .replaceAll("tax", "rate");

test("whole project catches an orphan, lost export, unused dependency and unlisted runtime import", () => {
  const before = {
    [pkg]: manifest(["old"]),
    [main]: "import {a,b} from './lib'; import './old'; import 'old'; console.log(a,b)",
    [lib]: "export const a=1,b=2",
    "src/old.ts": "export const n = 1",
  };
  const after = { ...before, [main]: "import {a} from './lib'; import '@org/new/sub'; console.log(a)" };
  const result = compareSources(before, after);
  assert.deepEqual(result.added.map((i) => [i.kind, i.output]).sort(), [
    ["undeclared-import", "@org/new"],
    ["unused-dependency", "old"],
    ["unused-export", "b"],
    ["unused-file", "src/old.ts"],
  ]);
  for (const i of result.added.filter((i) => i.kind.startsWith("unused-"))) {
    assert.equal(i.related?.path, main);
    assert.equal(i.related?.line, 1);
  }
  const reverse = compareSources(after, before);
  assert.equal(reverse.added.length, 0);
  assert.equal(reverse.counts.get("unused-file")?.resolved, 1);
  assert.equal(reverse.counts.get("undeclared-import")?.resolved, 1);
});

test("an unchanged import can lose its declaration, but a line shift never reintroduces it", () => {
  const base = { [pkg]: manifest(["helper"]), [main]: "import 'helper'; export const version=1;" };
  const head = { ...base, [pkg]: manifest() };
  const delta = compareSources(base, head);
  assert.deepEqual(
    delta.added.map((i) => [i.kind, i.path, i.manifest]),
    [["undeclared-import", main, pkg]],
  );
  const shifted = compareSources(head, { ...head, [main]: "\n\n" + head[main].replace("1;", "2;") });
  assert.deepEqual(shifted.added, []);
  assert.equal(shifted.counts.get("undeclared-import")?.inherited, 1);
});

test("relative imports, aliases, reexports, built-ins, self names, peers and type-only imports are distinguished", () => {
  const tree: Tree = {
    [pkg]: JSON.stringify({
      name: "self",
      peerDependencies: { peer: "*" },
      optionalDependencies: { optional: "*" },
      devDependencies: { types: "*" },
      scripts: { start: "node src/task.js" },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@lib/*": ["src/*"], "unresolved-alias": ["generated/no-file"] } },
    }),
    [main]: [
      "import {a} from '@lib/lib.js'; import 'self/sub'; import 'node:path'; import 'fs/promises';",
      "import 'optional'; import 'peer'; import type {A} from 'types'; import type {B} from 'type-only';",
      "import { type X } from 'also-types'; export type { E } from 're-exported-types';",
      "import '#virtual'; import 'unresolved-alias'; export { x } from './forward'; console.log(a);",
    ].join("\n"),
    [lib]: "export const a=1",
    "src/forward.ts": "export { x } from './other';",
    "src/other.ts": "export const x=1",
    "src/task.js": "console.log('scheduled')",
  };
  const delta = compareSources({}, tree);
  assert.deepEqual(
    delta.added.filter(
      (i) => i.kind.startsWith("undeclared") || (i.kind.startsWith("unused-") && i.kind !== "unused-local"),
    ),
    [],
  );
});

test("package ownership is per package and missing workspace and inherited mappings stay contextual", () => {
  const tree = {
    [pkg]: manifest(["outside"]),
    "packages/one/package.json": JSON.stringify({ name: "@app/one" }),
    "packages/two/package.json": JSON.stringify({ name: "@app/two" }),
    "packages/one/index.ts": "import '@app/two';import 'outside'",
    "packages/two/tsconfig.json": JSON.stringify({ extends: "../../base.json" }),
    "packages/two/index.ts": "import 'possibly-aliased';",
  };
  const delta = compareSources({}, tree).added.filter((i) => i.kind === "undeclared-import");
  assert.deepEqual(
    delta.map((i) => [i.output, i.uncertain, i.manifest]),
    [
      ["@app/two", true, "packages/one/package.json"],
      ["outside", false, "packages/one/package.json"],
      ["possibly-aliased", true, "packages/two/package.json"],
    ],
  );
});

test("dynamic loading, star imports and extra entry points limit unused export claims", () => {
  const tree = {
    ...root,
    [main]:
      "import * as api from './lib'; const x=import('./later'); import(variable); console.log(api,x);",
    [lib]: "export const live=1",
    "src/later.ts": "export const loaded=1",
    "src/plugin.ts": "export const task=1",
  };
  const report = compareSources({}, tree, ["src/plugin.ts"]);
  assert.equal(report.scope.head.dynamic, 1);
  assert.ok(report.warnings.length);
  assert.deepEqual(report.added, []);
  const shadow = compareSources(root, {
    ...root,
    [main]: "export function resolve(require:Function){return require('local')}",
  }).added;
  assert.deepEqual(shadow, []);
});

test("guarded loading and ambient modules are contextual, an unconditional load still wins", () => {
  const head = {
    ...root,
    "src/global.d.ts": "declare module 'virtual'; declare module 'app-*';",
    [main]: [
      "import 'virtual'; import 'app-logo';",
      "try { require('optional') } catch {}",
      "import('adapter').catch(onError);",
      "try { require('needed') } catch {}",
      "import 'needed';",
    ].join("\n"),
  };
  const result = compareSources(root, head);
  assert.deepEqual(
    result.added.filter((f) => f.kind === "undeclared-import").map((f) => [f.output, f.uncertain, f.line]),
    [
      ["virtual", true, 1],
      ["app-logo", true, 1],
      ["optional", true, 2],
      ["adapter", true, 3],
      ["needed", false, 5],
    ],
  );
});

test("an optional import becoming mandatory blocks even when both scanners saw the package before", (t) => {
  const guarded = "try { require('adapter') } catch { console.warn('optional') }";
  const f = fixture(t, { ...root, [main]: guarded });
  f.write(main, guarded + "\nimport 'adapter';");
  const head = f.commit();
  const listed = { issues: [{ file: main, unlisted: [{ name: "adapter" }] }] };
  const knip = { base: listed, head: listed };
  const result = checkProject(project(f.repo, f.base, head), { knip });
  assert.equal(result.blocking, 1);
  const issue = result.findings.find((f) => f.kind === "undeclared-import");
  assert.equal(issue?.line, 2);
  assert.equal(issue?.severity, "blocking");
  assert.deepEqual(result.quality.byKind["undeclared-import"], {
    introduced: 1,
    inherited: 0,
    resolved: 0,
  });
  const reverse = checkProject(project(f.repo, head, f.base), { knip });
  assert.equal(reverse.blocking, 0);
  assert.equal(reverse.quality.byKind["undeclared-import"]?.inherited, 1);
});

test("using part of a dead file cannot make its pre-existing exports new", () => {
  const before = { ...root, [main]: "export {};", [lib]: "export const a=1, b=2;" };
  const after = {
    ...before,
    [main]: "export { a } from './lib';",
    [lib]: before[lib] + " export const c=3;",
  };
  const result = compareSources(before, after);
  assert.deepEqual(
    result.added.map((i) => i.output),
    ["c"],
  );
  assert.equal(result.counts.get("unused-export")?.inherited, 1);
  const side = compareSources(after, { ...after, [main]: "import './lib'" });
  assert.deepEqual(
    side.added.map((i) => i.output),
    ["a"],
  );
});

test("an edit that creates a disconnected cycle and a fresh file both surface", () => {
  const base = {
    ...root,
    [main]: "import './a';",
    "src/a.ts": "import './b';",
    "src/b.ts": "import './a';",
  };
  const result = compareSources(base, {
    ...base,
    [main]: "export {}",
    "src/other.ts": "export const fresh=1",
  });
  assert.deepEqual(
    result.added.filter((i) => i.kind === "unused-file").map((i) => i.path),
    ["src/a.ts", "src/b.ts", "src/other.ts"],
  );
});

test("copy count follows binding renames and names both locations, while moves and tests add nothing", () => {
  const base = { [main]: total },
    earlier = "src/aaa.ts";
  const added = compareSources(base, { ...base, [earlier]: copy }).added.find(
    (i) => i.kind === "duplicate-function",
  );
  assert.equal(added?.output, "copy");
  assert.equal(added?.path, earlier);
  assert.deepEqual(added?.related, { path: main, line: 1, name: "total" });
  const alternatives: Tree[] = [
    { [earlier]: copy },
    { ...base, "test/copy.ts": copy },
    { ...base, [earlier]: copy.replace("*2", "*3") },
    { ...base, [earlier]: copy.replace(".length", ".size") },
  ];
  for (const head of alternatives) {
    assert.ok(!compareSources(base, head).added.some((i) => i.kind === "duplicate-function"));
  }
  const three = compareSources(
    { [main]: total + "\n" + copy },
    { [main]: total + "\n" + copy + "\n" + copy.replace("copy(", "newer(") },
  );
  assert.equal(three.added.filter((i) => i.kind === "duplicate-function").length, 1);
  assert.equal(three.counts.get("duplicate-function")?.inherited, 1);
});

test("only executable placeholders and actual omission comments count", () => {
  const body = [
    "export function shipping(){ /* TODO: implement */ return null; }",
    "export const refund=()=>{throw new Error('Not implemented')}",
    "// ... the rest of the code stays the same",
    "export const sample='// ... the rest of the code stays the same';",
    "export function complete(value:string){ // TODO consider caching",
    "return value.trim() }",
    "export function real(r:boolean){if(r)throw new Error('Not implemented'); return 42}",
    "export const words = 'TODO: implement';",
  ].join("\n");
  const issues = code(body);
  assert.deepEqual(issues.map((i) => [i.kind, i.line]).sort(), [
    ["implementation-stub", 2],
    ["omitted-code", 3],
    ["todo-stub", 1],
  ]);
  assert.deepEqual(code("\n\n" + body, body), []);
  assert.deepEqual(compareSources({}, { "src/x.test.ts": body, "examples/x.ts": body }).added, []);
  const jsx = compareSources(
    {},
    { "src/index.tsx": "export const page = <div>// ... existing code</div>" },
  );
  assert.ok(!jsx.added.some((f) => f.kind === "omitted-code"));
});

test("leading implementation TODOs, arrow placeholders and distinct method owners", () => {
  const before = "export class Old {run(){throw new Error('Method not implemented.')}}";
  const result = code(
    [
      before.replace("Old", "New"),
      "// TODO implement later",
      "export const shipping=()=>null;",
      "// TODO memoize this",
      "export const none=()=>null;",
      "export const rates=()=> /* FIXME */ [];",
      "export const flag=false; // TODO implement inside flag",
      "export function ignored(){return false}",
    ].join("\n"),
    before,
  );
  assert.deepEqual(
    result.map((f) => f.output),
    ["New.run", "shipping", "rates"],
  );
});

test("literal rejection fallbacks are separate from no-ops and real failure results", () => {
  const good = [
    "call().catch(e=>{ console.error(e);return [] })",
    "call().catch(e=>({ok:false,error:e}))",
    "call().catch(recover)",
    "call().catch(()=>undefined)",
    "call().catch(()=>{})",
    "call().catch(()=>recover())",
    "call().catch(e=>{throw e})",
  ].join(";\n");
  assert.deepEqual(code(good), []);
  const old = "call().catch(()=>[]);";
  assert.deepEqual(
    code(old + "\n" + old, old).map((i) => [i.kind, i.line]),
    [["promise-fallback", 2]],
  );
  for (const next of [
    "api['catch'](function(){return false})",
    "request.catch(()=>null)",
    "api.catch(()=>({}))",
  ])
    assert.equal(code(next)[0]?.kind, "promise-fallback");
});

test("local diagnostics isolate new unused bindings, detect both redundant checks and leave unions alone", () => {
  const old = "export function old(legacy:string) {return 1}";
  const head =
    old +
    "\nexport function run(label:string,unused:number,_intentional:boolean){ const dead=1; if(label===null)return ''; if(typeof label!=='string')return ''; return label }";
  const kinds = code(head, old)
    .map((f) => [f.kind, f.output])
    .sort();
  assert.deepEqual(kinds, [
    ["unused-local", "dead"],
    ["unused-parameter", "unused"],
  ]);
  assert.equal(code(head, old, true).filter((f) => f.kind === "redundant-condition").length, 2);
  assert.deepEqual(
    code("export function real(label:string|null){if(label===null)return '';return label}", "", true),
    [],
  );
  assert.deepEqual(
    code("export function real(value:unknown){return typeof value==='string'}", "", true),
    [],
  );
  assert.deepEqual(
    code("export function real(value:string|number){return typeof value==='string'}", "", true),
    [],
  );
});

test("Knip inventory preserves unlisted imports separately from unresolvable targets", () => {
  const report = {
    issues: [{ file: main, unlisted: [{ name: "undeclared", line: 1 }], unresolved: [{ name: "./gone" }] }],
  };
  const inventory = graph({ [main]: "import 'undeclared'" }, report);
  assert.deepEqual(inventory.unlisted, [main + "#undeclared"]);
  assert.deepEqual(inventory.unresolved, [main + "#./gone"]);
  assert.deepEqual(
    knipIssues(report).map((i) => [i.kind, i.line]),
    [["undeclared-import", 1]],
  );
  assert.throws(() => knipIssues({ issues: [{ file: "../outside.ts", unlisted: [{ name: "x" }] }] }));
});

test("aislop style suggestions are limited to added production lines, even in a changed file", () => {
  const before = { [main]: "// Old comment" };
  const after = { [main]: "// New comment\n// Old comment\nexport const forward= (v:string)=>f(v)" };
  const diagnostic = {
    filePath: main,
    line: 1,
    rule: "ai-slop/trivial-comment",
    message: "comment",
    changeContext: "changed-line",
  };
  const report = {
    schemaVersion: "1",
    scoreable: true,
    engines: { "ai-slop": { skipped: false } },
    diagnostics: [
      diagnostic,
      { ...diagnostic, line: 2 },
      { ...diagnostic, line: 3, rule: "ai-slop/thin-wrapper" },
      { ...diagnostic, changeContext: "existing-file-context", line: 3 },
      { ...diagnostic, rule: "ai-slop/todo-stub" },
    ],
  };
  assert.deepEqual(
    styleIssues(report, before, after).map((i) => [i.kind, i.line]),
    [
      ["narrative-comment", 1],
      ["thin-wrapper", 3],
    ],
  );
  assert.throws(() => styleIssues({ ...report, engines: { "ai-slop": { skipped: true } } }, before, after));
  assert.throws(() => styleIssues(report, before, before), /unrelated-scanner-path/);
});

test("whole-statement diagnostics ignore used names in initializers and preserve destructuring", () => {
  const src =
    "import {v, w as alias} from './helpers'; export const z=1; const first=(n:number)=>n+1, other=3; const {a,b}=value;";
  assert.deepEqual(
    code(src)
      .map((i) => i.output)
      .sort(),
    ["a", "alias", "b", "first", "other", "v"],
  );
});

test("check merges tools without double counting and passes saved context into review", (t) => {
  const f = fixture(t, { ...root, [main]: "export const price=1" });
  f.write(main, "import 'added';\nexport function charge(){throw new Error('Not implemented')}");
  const head = f.commit();
  const p = project(f.repo, f.base, head);
  const knip = {
    base: { issues: [] },
    head: { issues: [{ file: main, unlisted: [{ name: "added", line: 1 }] }] },
  };
  const fallow = {
    kind: "audit",
    command: "audit",
    version: "3.59.1",
    base_ref: f.base,
    head_sha: head.slice(0, 8),
    attribution: { gate: "new-only" },
    dead_code: {
      unused_files: [],
      unused_exports: [],
      unused_dependencies: [],
      unlisted_dependencies: [
        { introduced: true, package_name: "added", imported_from: [{ path: main, line: 1 }] },
        { introduced: false, package_name: "old", imported_from: [{ path: main, line: 1 }] },
      ],
    },
  };
  const r = checkProject(p, { knip, fallow });
  assert.equal(r.blocking, 2);
  assert.equal(r.quality.byKind["undeclared-import"]?.introduced, 1);
  const issue = r.findings.find((i) => i.kind === "undeclared-import");
  assert.ok(issue && "engines" in issue);
  assert.deepEqual(issue.engines, ["source", "knip", "fallow"]);
  const review = queue({ input: r });
  assert.equal(review.base, f.base);
  assert.equal(review.head, head);
  assert.equal(review.items[0]?.category, "undeclared-import");
  assert.match(review.items[0]?.title ?? "", /added/);
  const withTypes = {
    ...fallow,
    dead_code: {
      ...fallow.dead_code,
      unused_types: [{ path: main, export_name: "Handler", introduced: true }],
      unused_dev_dependencies: [{ path: pkg, package_name: "test-plugin", introduced: true }],
      unused_optional_dependencies: [{ path: pkg, package_name: "host", introduced: false }],
    },
  };
  const imported = checkProject(p, { fallow: withTypes });
  assert.equal(imported.quality.byKind["unused-export"]?.introduced, 1);
  assert.equal(imported.quality.byKind["unused-dependency"]?.introduced, 1);
  const pinned = checkProject(p, {
    entries: [main],
    fallow: withTypes,
    knip: { ...knip, head: { issues: [{ file: main, files: [{ name: main }] }] } },
    failOn: ["unused-export", "unused-file"],
  });
  assert.ok(!pinned.findings.some((i) => i.kind === "unused-file" || i.kind === "unused-export"));
  assert.equal(pinned.blocking, 2);
  assert.throws(() => checkProject(p, { failOn: ["thin-wrapper"] }), /unknown-quality-rule/);
  assert.throws(() => checkProject(p, { fallow: { ...fallow, base_ref: head } }), /unrelated-fallow/);
  assert.throws(() => checkProject(p, { fallow: { ...fallow, attribution: { gate: "all" } } }));
  assert.throws(
    () =>
      checkProject(p, {
        knip: { ...knip, head: { issues: [{ file: "unseen.ts", unlisted: [{ name: "x" }] }] } },
      }),
    /unrelated-scanner-path/,
  );
});

test("project checks compare raw snapshots without executing entry points or project configuration", (t) => {
  const f = fixture(t, { ...root, [main]: "export const version=1;" });
  const sentinel = join(f.repo, "side-effect");
  const payload = "require('fs').writeFileSync(" + JSON.stringify(sentinel) + ",'no');";
  f.write("knip.config.js", payload);
  f.write("eslint.config.mjs", payload);
  f.write(main, payload + "import 'new-dependency';");
  const report = checkProject(project(f.repo, f.base), { typed: true });
  assert.ok(report.findings.some((i) => i.kind === "undeclared-import"));
  assert.equal(existsSync(sentinel), false);
});

test("external duplicates cannot revive inherited debt or double-count resolutions", () => {
  const before = { ...root, [main]: "import 'existing'; import 'lost';" };
  const result = compareSources(before, { ...root, [main]: "import 'existing';" });
  const knip = (...names: string[]) =>
    knipIssues({ issues: [{ file: main, unlisted: names.map((name) => ({ name })) }] });
  result.compare("knip", knip("existing", "lost"), knip("existing"));
  result.compare("fallow", [], knip("existing"));
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.counts.get("undeclared-import"), { introduced: 0, inherited: 1, resolved: 1 });
});

test("selected recovery, explicit any and redundant comparisons can block in the combined check", (t) => {
  const f = fixture(t, { ...root, [main]: "export const ok=1" });
  f.write(
    main,
    "export function load(label:string){try { if (label===null) return ''; return (label as any).x; } catch {return []} }",
  );
  const p = project(f.repo, f.base);
  assert.equal(checkProject(p).blocking, 0);
  const r = checkProject(p, { failOn: ["silent-catch", "any", "redundant-condition"] });
  assert.equal(r.quality.policy.typed, true);
  assert.deepEqual(
    r.findings
      .filter((i) => i.severity === "blocking")
      .map((i) => i.kind)
      .sort(),
    ["any", "redundant-condition", "silent-catch"],
  );
  assert.throws(() => checkProject(p, { failOn: ["requirement-failed"] }), /requirement-rule-needs-gaps/);
});
