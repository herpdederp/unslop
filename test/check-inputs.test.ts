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

test("CommonJS output keeps runtime loads separate from erased type bindings", () => {
  const pkg = manifest({ devDependencies: { "@types/lodash": "4", "@types/scope__lib": "1" } });
  const check = (source: string) => undeclared({ "package.json": pkg, "src/index.cts": source });
  assert.deepEqual(
    check('import {chunk} from "lodash"; export const groups=chunk([1,2],1);'),
    missing("lodash"),
  );
  assert.deepEqual(
    check('import * as lib from "@scope/lib"; export const result=lib.run();'),
    missing("@scope/lib"),
  );
  assert.deepEqual(
    check('import chunk from "lodash/chunk"; export const xs=chunk([1],1);'),
    missing("lodash"),
  );
  const types = 'import {Dictionary} from "lodash"; export const values:Dictionary<number>={};';
  assert.deepEqual(check(types), []);
  assert.deepEqual(check(types + 'try { require("lodash") } catch {}'), [["lodash", true, "package.json"]]);
});

test("JSX factories and decorator metadata still require a runtime package", () => {
  const typed = manifest({ devDependencies: { "@types/react": "18", "@types/ui": "1" } });
  const check = (source: string, compilerOptions: object) =>
    undeclared({
      "package.json": typed,
      "tsconfig.json": JSON.stringify({ compilerOptions }),
      "src/index.tsx": source,
    });
  const view = "import React from 'react'; export const view = () => <span/>;";
  assert.deepEqual(check(view, { jsx: "react" }), missing("react"));
  // The automatic transform erases the type binding. Only its generated
  // jsx-runtime import determines whether React is required in these cases.
  const automatic = "import { ReactNode } from 'react'; export const view = (): ReactNode => <span/>;";
  assert.deepEqual(check(automatic, { jsx: "react-jsx" }), missing("react"));
  assert.deepEqual(check(automatic, { jsx: "react-jsx", jsxImportSource: "other" }), []);
  assert.deepEqual(
    check("import { T } from 'ui';export let value:T;try{ await import('ui'); }catch {}", {}),
    [["ui", true, "package.json"]],
  );
  assert.deepEqual(
    check("import { h } from 'ui'; export const view = () => <span/>;", { jsx: "react", jsxFactory: "h" }),
    missing("ui"),
  );
  const dependency = "import { Service } from 'ui'; @inject class App { constructor(service:Service){} }";
  assert.deepEqual(
    check(dependency, { experimentalDecorators: true, emitDecoratorMetadata: true }),
    missing("ui"),
  );
  assert.deepEqual(check(dependency, { experimentalDecorators: true }), []);
  assert.deepEqual(check("import { Service } from 'ui'; export type { Service };", {}), []);
});

test("only referenced projects that own a source can resolve its imports", () => {
  const root = '{"files":[],"references":[{"path":"./tsconfig.app.json"},{"path":"./tsconfig.node.json"}]}';
  const tree: Tree = {
    ...initial,
    "tsconfig.json": root,
    "tsconfig.app.json": '{"include":["src"]}',
    "scripts/tool.ts": "export const value = 1;",
    [main]: "import 'missing';",
  };
  const compilerOptions = {
    baseUrl: ".",
    paths: { missing: ["scripts/tool.ts"] },
    verbatimModuleSyntax: true,
  };
  for (const selectors of [
    { include: ["./scripts"] },
    { files: ["scripts/tool.ts"] },
    { include: ["**/*.ts"], exclude: ["src"] },
    { exclude: ["src/**/*.ts"] },
    { include: [] },
  ]) {
    tree["tsconfig.node.json"] = JSON.stringify({ ...selectors, compilerOptions });
    assert.deepEqual(undeclared(tree), missing("missing"));
    assert.deepEqual(
      undeclared({
        ...tree,
        "package.json": manifest({ devDependencies: { "@types/x": "1" } }),
        [main]: "import {T} from 'x'; export let value:T;",
      }),
      [],
    );
  }
  tree["tsconfig.node.json"] = JSON.stringify({
    files: ["./src/index.ts"],
    exclude: ["src"],
    compilerOptions,
  });
  assert.deepEqual(undeclared(tree), []);
  tree["tsconfig.node.json"] = JSON.stringify({ include: ["scripts/**/*"], compilerOptions });
  assert.deepEqual(undeclared({ ...tree, [main]: "import 'absent';" }), missing("absent"));
});

test("a path alias that shares an Object property name can resolve normally", () => {
  assert.deepEqual(
    undeclared({
      ...initial,
      "tsconfig.json": '{"compilerOptions":{"paths":{"constructor":["./src/ctor.ts"]}}}',
      "src/ctor.ts": "export const value=1;",
      [main]: "import 'constructor'; import 'missing';",
    }),
    missing("missing"),
  );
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

test("a referenced config keeps the path aliases it inherits", () => {
  const unused = (tree: Tree) =>
    compareSources({}, { "package.json": manifest(), ...tree })
      .added.filter((i) => i.kind === "unused-file" || i.kind === "undeclared-import")
      .map((i) => [i.kind, i.path]);
  const sources = {
    [main]: "import {b} from '@/feature'; export const a=b;",
    "src/feature.ts": "export const b=2;",
  };
  const aliases = { paths: { "@/*": ["./src/*"] } };
  const root = (options: object = {}, extra: object = {}) =>
    JSON.stringify({ compilerOptions: options, references: [{ path: "./tsconfig.build.json" }], ...extra });
  const build = (value: object) => JSON.stringify({ include: ["src"], ...value });
  const variants: Tree[] = [
    { "tsconfig.json": root(aliases), "tsconfig.build.json": build({ extends: "./tsconfig.json" }) },
    { "tsconfig.json": root(aliases), "tsconfig.build.json": build({ extends: "./tsconfig" }) },
    {
      "tsconfig.json": root({ baseUrl: "src", paths: { "@/*": ["*"] } }),
      "tsconfig.build.json": build({ extends: ["./tsconfig.json"] }),
    },
    {
      "tsconfig.json": root(),
      "tsconfig.build.json": build({ extends: "./config/tsconfig.base.json" }),
      "config/tsconfig.base.json": JSON.stringify({
        extends: "../tsconfig.build.json",
        compilerOptions: { paths: { "@/*": ["../src/*"] } },
      }),
    },
    {
      "tsconfig.json": root(),
      "tsconfig.build.json": build({ extends: "./config/tsconfig.base.json" }),
      "config/tsconfig.base.json": JSON.stringify({
        compilerOptions: { baseUrl: "../src", paths: { "@/*": ["*"] } },
      }),
    },
  ];
  for (const configs of variants)
    assert.deepEqual(unused({ ...sources, ...configs }), [], JSON.stringify(configs));
  // The config's own aliases replace inherited ones, as they do in TypeScript.
  const replaced = {
    "tsconfig.json": root(aliases),
    "tsconfig.build.json": build({
      extends: "./tsconfig.json",
      compilerOptions: { paths: { "~/*": ["./src/*"] } },
    }),
  };
  assert.ok(unused({ ...sources, ...replaced }).some(([, path]) => path === "src/feature.ts"));
});

test("an unreadable config stops the check only when it governs production sources", (t) => {
  // Not UTF-8. A symbolic link is unreadable in the same way, but Windows restricts it.
  const body = Buffer.from('{"compilerOptions":{}} // caf\xe9\n', "latin1");
  for (const [config, path, status] of [
    ["{}", "tsconfig.base.json", "pass"],
    ['{"extends":"./tsconfig.base.json"}', "tsconfig.base.json", "pass"],
    ["{}", "jsconfig.json", "pass"],
    ['{"files":[],"references":[{"path":"./tsconfig.app.json"}]}', "tsconfig.app.json", "incomplete"],
    [undefined, "tsconfig.json", "incomplete"],
  ] as const) {
    const f = fixture(t, { ...initial, ...(config && { "tsconfig.json": config }) });
    writeFileSync(join(f.repo, path), body);
    const base = f.commit();
    f.write(main, "export const entry=2;");
    const r = checkProject(project(f.repo, base, f.commit()));
    assert.equal(r.status, status, path);
    assert.ok(r.quality.scope.head.skipped.includes(path));
  }
});
