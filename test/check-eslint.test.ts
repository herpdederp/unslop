import assert from "node:assert/strict";
import { test } from "node:test";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { checkProject } from "../src/check/check.js";
import { eslintIssues } from "../src/check/eslint.js";
import { project } from "../src/review/project.js";
import { fixture } from "./review-fixture.js";

const file = "src/index.ts",
  model = "src/model.ts",
  local = "src/local.ts";

async function lint(cwd: string): Promise<unknown> {
  const engine = new ESLint({
    cwd,
    ignore: false,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [
      ...tseslint.configs.strictTypeChecked,
      {
        files: ["**/*.ts"],
        languageOptions: { parserOptions: { project: "./tsconfig.json", tsconfigRootDir: cwd } },
      },
    ],
  });
  const formatter = await engine.loadFormatter("json");
  return JSON.parse(await formatter.format(await engine.lintFiles(["src/**/*.ts"])));
}

test("strict typed ESLint compares imported types in unchanged callers and confirms a local diagnostic once", async (t) => {
  const before = {
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, types: [], target: "ES2022" },
      include: ["src"],
    }),
    [model]: "export type Label = string | null;",
    [file]:
      "import type {Label} from './model';\nexport function show(label:Label){if(label===null)return '';return label}",
  };
  const a = fixture(t, before),
    b = fixture(t, before);
  b.write(model, "export type Label = string;");
  b.write(local, "export function local(name:string){if(name===null)return '';return name}");
  const eslint = { base: await lint(a.repo), head: await lint(b.repo) };
  const p = project(b.repo, b.base);
  const r = checkProject(p, { typed: true, eslint });
  const conditions = r.findings.filter((i) => i.kind === "redundant-condition");
  assert.equal(conditions.length, 2);
  const cross = conditions.find((i) => i.path === file),
    same = conditions.find((i) => i.path === local);
  assert.ok(cross && "engines" in cross && same && "engines" in same);
  assert.deepEqual(cross.engines, ["eslint"]);
  assert.deepEqual(same.engines, ["typescript", "eslint"]);
  assert.equal(cross.line, 2);
  assert.equal(r.status, "pass");
  assert.equal(checkProject(p, { eslint, failOn: ["redundant-condition"] }).blocking, 2);
  b.write(local, "export const other = 1;");
  assert.throws(() => checkProject(project(b.repo, b.base), { eslint }), /stale-eslint-source/);
});

test("partial, unsafe and failed ESLint scans cannot masquerade as clean", () => {
  const tree = { [file]: "export {}" };
  const clean = { filePath: file, messages: [] };
  const check = (head: unknown[]) => eslintIssues({ base: [clean], head }, tree, tree);
  assert.throws(() => check([]), /mismatched-eslint-scope/);
  assert.throws(() => check([clean, clean]), /duplicate-eslint-file/);
  assert.throws(() => check([{ ...clean, filePath: "../src/index.ts" }]), /unrelated-scanner-path/);
  assert.throws(
    () => check([{ ...clean, messages: [{ ruleId: null, fatal: true, message: "parse error" }] }]),
    /incomplete-eslint/,
  );
});
