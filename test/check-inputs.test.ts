import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Tree } from "../src/core.js";
import { checkProject } from "../src/check/check.js";
import { compareSources } from "../src/check/compare.js";
import { project } from "../src/review/project.js";
import { fixture } from "./review-fixture.js";

const main = "src/index.ts";
const manifest = (value: object = {}) => JSON.stringify({ name: "sample", main, ...value });
const initial: Tree = { "package.json": manifest(), [main]: "export const entry=1;" };
function undeclared(tree: Tree) {
  return compareSources({}, tree)
    .added.filter((i) => i.kind === "undeclared-import")
    .map((i) => [i.output, i.uncertain, i.manifest]);
}
const missing = (name: string) => [[name, false, "package.json"]];

test("an import used only for types needs its types package, a value still needs the runtime package", () => {
  const typed = manifest({ devDependencies: { "@types/aws-lambda": "8", "@types/scope__pkg": "1" } });
  const check = (source: string, extra: Tree = {}, path = main) =>
    undeclared({ "package.json": typed, [path]: source, ...extra });
  for (const source of [
    "import { Handler } from 'aws-lambda'; export const h: Handler = async () => 1;",
    "import * as L from 'aws-lambda'; export let h: L.Handler;",
    "import L from 'aws-lambda'; export type H = typeof L;",
    "import { Handler } from 'aws-lambda'; export class A implements Handler {}",
    "import { Handler } from 'aws-lambda'; export interface A extends Handler {}",
    "import { Handler } from 'aws-lambda'; export const h: Handler = x.Handler;",
    "import { T } from '@scope/pkg'; export let t: T;",
  ])
    assert.deepEqual(check(source), [], source);
  for (const source of [
    "import { Handler } from 'aws-lambda'; export const h: Handler = Handler;",
    "import * as L from 'aws-lambda'; export const h = L.run();",
    "import { Base } from 'aws-lambda'; export class A extends Base {}",
    "import { Base } from 'aws-lambda'; export { Base };",
    "import { a } from 'aws-lambda'; export const value = { a };",
    "import { make } from 'aws-lambda'; export const typed = make<string>;",
    "import 'aws-lambda';",
    "import {} from 'aws-lambda';",
  ])
    assert.deepEqual(check(source), missing("aws-lambda"), source);
  const source = "import { Handler } from 'aws-lambda'; export let h: Handler;";
  assert.deepEqual(
    check(source, { "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}' }),
    missing("aws-lambda"),
  );
  assert.deepEqual(check("import { a } from 'aws-lambda';", {}, "src/index.js"), missing("aws-lambda"));
  // Without a types package there is nothing to resolve the import against.
  assert.deepEqual(undeclared({ ...initial, [main]: source }), missing("aws-lambda"));
});

test("the editor module is available only to a package that targets the editor", () => {
  const source = "import * as vscode from 'vscode'; export const w = vscode.window;";
  const extension = manifest({ engines: { vscode: "^1.90.0" } });
  assert.deepEqual(undeclared({ "package.json": extension, [main]: source }), []);
  assert.deepEqual(undeclared({ ...initial, [main]: source }), missing("vscode"));
});

test("aliases in a referenced sibling config resolve, and other missing packages still block", () => {
  const tree: Tree = {
    ...initial,
    "tsconfig.json": '{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./packages/a"}]}',
    "tsconfig.app.json": '{ /* app */ "compilerOptions":{"paths":{"@app/*":["./src/*"]}} }',
    "packages/a/tsconfig.json": '{"compilerOptions":{"paths":{"other/*":["./*"]}}}',
    "src/lib.ts": "export const live=1, dead=2;",
    [main]: "import { live } from '@app/lib'; import 'absent'; import 'other/x'; console.log(live);",
  };
  assert.deepEqual(undeclared(tree), [...missing("absent"), ...missing("other")]);
  const unused = compareSources({}, tree).added.filter((i) => i.kind === "unused-export");
  assert.deepEqual(
    unused.map((i) => i.output),
    ["dead"],
  );
  tree["tsconfig.app.json"] = '{"compilerOptions":{"baseUrl":"./src","paths":{"@app/*":["./*"]}}}';
  assert.deepEqual(
    undeclared(tree).map(([name, uncertain]) => [name, uncertain]),
    [
      ["absent", true],
      ["other", true],
    ],
  );
});

test("a nested manifest without a name or dependencies leaves ownership with its parent", () => {
  const tree = {
    "package.json": manifest({ dependencies: { zod: "4" } }),
    "src/package.json": '{"type":"module","main":"./extra.js"}',
    "src/extra.ts": "export const extra=1;",
    [main]: "import 'zod'; import 'absent';",
  };
  assert.deepEqual(undeclared(tree), missing("absent"));
  const files = compareSources({}, tree).added.filter((i) => i.kind === "unused-file");
  assert.deepEqual(files, []);
  assert.deepEqual(undeclared({ ...tree, "src/package.json": '{"dependencies":{}}' }), [
    ["zod", false, "src/package.json"],
    ["absent", false, "src/package.json"],
  ]);
});

test("repairing or deleting a source that did not parse completes, breaking one does not", (t) => {
  const f = fixture(t, { ...initial, "src/broken.ts": "export const a = ;" });
  f.write("src/broken.ts", "export const a = 1; import 'absent';");
  const repaired = f.commit();
  const r = checkProject(project(f.repo, f.base, repaired));
  assert.equal(r.status, "fail");
  assert.deepEqual(
    r.findings.filter((i) => i.severity === "blocking").map((i) => i.output),
    ["absent"],
  );
  assert.deepEqual(r.quality.scope.base.skipped, ["src/broken.ts"]);
  rmSync(join(f.repo, "src/broken.ts"));
  const deleted = f.commit();
  assert.equal(checkProject(project(f.repo, f.base, deleted)).status, "pass");
  assert.equal(checkProject(project(f.repo, repaired, f.base)).status, "incomplete");
});

test("unrelated unreadable files are named without stopping the check", (t) => {
  const f = fixture(t, initial);
  function raw(path: string, body: Buffer | string) {
    mkdirSync(dirname(join(f.repo, path)), { recursive: true });
    writeFileSync(join(f.repo, path), body);
  }
  raw("src/legacy.js", Buffer.from("// caf\xe9\nexport const q=1;\n", "latin1"));
  raw("test/fixtures/bad/package.json", "{ nope");
  raw("test/fixtures/list/package.json", '{"dependencies":{"a":1},"scripts":[]}');
  raw("examples/bad/tsconfig.json", '{ "compilerOptions": { "a" ');
  const names = [
    "examples/bad/tsconfig.json",
    "src/legacy.js",
    "test/fixtures/bad/package.json",
    "test/fixtures/list/package.json",
  ];
  if (process.platform !== "win32") {
    symlinkSync("index.ts", join(f.repo, "src/link.ts"));
    names.splice(2, 0, "src/link.ts");
  }
  const base = f.commit();
  f.write(main, "export const entry=2;");
  const next = f.commit();
  const clean = checkProject(project(f.repo, base, next));
  assert.equal(clean.status, "pass");
  assert.deepEqual(clean.quality.scope.head.skipped, names);
  assert.ok(clean.warnings.length);
  f.write(main, "import 'absent';");
  assert.equal(checkProject(project(f.repo, base, f.commit())).status, "fail");
  raw("src/legacy.js", Buffer.from("// caf\xe9\nexport const q=2;\n", "latin1"));
  assert.equal(checkProject(project(f.repo, base, f.commit())).status, "incomplete");
});

test("settings that production sources depend on must be readable", (t) => {
  for (const [path, body] of [
    ["package.json", "{ nope"],
    ["tsconfig.json", "{ nope"],
  ] as const) {
    const f = fixture(t, { ...initial, [path]: body });
    f.write(main, "import 'absent';");
    const head = f.commit();
    const r = checkProject(project(f.repo, f.base, head));
    assert.equal(r.status, "incomplete");
    assert.ok(r.warnings.some((w) => w.includes(path)));
    f.write(path, path === "package.json" ? manifest({ dependencies: { absent: "1" } }) : "{}");
    const fixed = checkProject(project(f.repo, head, f.commit()));
    assert.notEqual(fixed.status, "incomplete");
    f.write(path, body);
    assert.equal(checkProject(project(f.repo, f.base, f.commit())).status, "incomplete");
  }
});
