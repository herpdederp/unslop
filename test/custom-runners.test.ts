import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { checkEvidence, explain } from "../src/evidence/check.js";

const path = "e2e/login.spec.ts";
const login = 'test("logs in",async({page})=>{await expect(page).toHaveTitle("Home")});';
const logout = 'test("logs out",async({page})=>{await expect(page).toHaveTitle("Bye")});';
const compare = (before: string | undefined, after: string | undefined, file = path) =>
  checkEvidence([{ path: file, before, after }]);
const kinds = (report: ReturnType<typeof compare>, severity = "blocking") =>
  report.findings.filter((f) => f.severity === severity).map((f) => f.kind);

const runners = [
  'import {test,expect} from "./fixtures";',
  'import {test,expect} from "../support/fixtures.js";',
  'import {test,expect} from "@/testing/fixtures";',
  'import test,{expect} from "./fixtures";',
  'import {test} from "@playwright/test";import {expect} from "./matchers";',
  'import {test,expect} from "bun:test";',
  'import {test,expect} from "vite-plus/test";',
  'import {test} from "mocha";import {expect} from "chai";',
];
test("weakened tests block when the runner comes from a fixture module or another known package", () => {
  for (const prefix of runners) {
    const before = prefix + login + logout;
    for (const [after, kind] of [
      [prefix + login, "test-deletion"],
      [before.replace('test("logs in"', 'test.skip("logs in"'), "disabled-test"],
      [before.replace('test("logs in"', 'test.only("logs in"'), "disabled-test"],
      [before.replace('await expect(page).toHaveTitle("Home")', "await page.title()"), "assertion-removed"],
      [prefix, "test-deletion"],
    ] as const) {
      const report = compare(before, after);
      assert.ok(kinds(report).includes(kind), prefix + " " + kind);
      assert.equal(report.counts.before.tests, 2, prefix);
      assert.equal(report.counts.before.assertions, 2, prefix);
      assert.equal(report.counts.incomplete, false, prefix);
    }
    const added = compare(prefix + login, before);
    assert.equal(added.blocking, 0, prefix);
    assert.equal(added.counts.net.tests, 1, prefix);
  }
});

test("import aliases and suites from a fixture module keep their meaning", () => {
  const prefix = 'import {test as spec,describe as group,expect as check} from "./fixtures";';
  const before = prefix + 'group("auth",()=>{spec("in",()=>{check(login()).toBe(true)})});';
  assert.equal(compare(undefined, before).counts.after.tests, 1);
  assert.ok(kinds(compare(before, before.replace("group(", "group.skip("))).includes("disabled-test"));
  assert.ok(
    kinds(compare(before, before.replace("check(login()).toBe(true)", ""))).includes("assertion-removed"),
  );
});

test("runtime annotations on an extended Playwright runner do not become declarations", () => {
  const before = 'import {test,expect} from "./fixtures";' + login;
  const conditional = compare(
    before,
    before.replace("{await", '{test.skip(isWindows(),"not on Windows");await'),
  );
  assert.equal(conditional.blocking, 0);
  assert.equal(conditional.counts.after.tests, 1);
  assert.equal(conditional.counts.after.runtimeSkips, 1);
  const always = compare(before, before.replace("{await", "{test.skip();await"));
  assert.ok(kinds(always).includes("runtime-skip"));
});

test("Bun and Jest modifiers keep the declaration and report the restriction", () => {
  const prefix = 'import {test,expect} from "bun:test";';
  const row = 'test("adds",()=>{expect(add(1,2)).toBe(3)});';
  for (const modifier of [
    "test.failing(",
    "test.if(isLinux)(",
    "test.todoIf(isLinux)(",
    "test.skipIf(isLinux)(",
  ]) {
    const report = compare(prefix + row, prefix + row.replace("test(", modifier));
    assert.deepEqual(kinds(report), ["disabled-test"], modifier);
    assert.equal(report.counts.after.tests, 1, modifier);
  }
});

test("an unrelated import named test is not a runner", () => {
  for (const [file, source] of [
    ["src/match.test.ts", 'import {test as matches} from "./regex";matches("a","b");'],
    ["src/match.test.ts", 'import {test} from "./regex";const ok=test("a",(x)=>x);'],
    ["src/match.test.ts", 'import {test} from "some-library";test("a",()=>{});'],
    ["src/match.test.ts", 'import type {test} from "./fixtures";declare const spec:typeof test;'],
    ["src/run.ts", 'import {test} from "./regex";test("a",()=>{});'],
  ] as const)
    assert.equal(compare(undefined, source, file).counts.after.tests, 0, source);
});

test("moving from a known runner to a local module needs one explanation", () => {
  const known = 'import {test,expect} from "vitest";';
  const local = 'import {test,expect} from "./fake";';
  const report = compare(known + login + logout, local + login + logout);
  const swaps = report.findings.filter((f) => f.kind === "runner");
  assert.deepEqual(
    swaps.map((f) => [f.output, f.severity]),
    [
      ["test", "blocking"],
      ["expect", "blocking"],
    ],
  );
  assert.match(swaps[0]!.review!.reason, /"vitest".*"\.\/fake"/);
  assert.ok(kinds(compare(login, local + login)).includes("runner"));
  const matcher = compare(
    known + login,
    known.replace("test,expect", "test") + 'import {expect} from "./fake";' + login,
  );
  assert.deepEqual(kinds(matcher), ["runner"]);
  // Tests that already used the module, and moves to a known runner, are fine.
  assert.equal(compare(local + login, local + login + logout).blocking, 0);
  assert.equal(compare(local + login, known + login).blocking, 0);
  assert.equal(
    compare(
      'import {test} from "vitest";' + login,
      'import {test as spec} from "vitest";' + login.replace("test(", "spec("),
    ).blocking,
    0,
  );
});

test("mixed fixtures need a runner finding only when an existing registration changes source", () => {
  const prefix =
    'import {test,expect} from "@playwright/test";import {test as auth,expect as check} from "./fixtures";';
  const local = logout.replace("test(", "auth(").replace("expect(", "check(");
  const mixed = prefix + login + local;
  const swaps = (before: string, after: string) =>
    compare(before, after)
      .findings.filter((f) => f.kind === "runner" && f.severity === "blocking")
      .map((f) => f.output);
  assert.deepEqual(swaps(mixed, mixed + "// unrelated edit"), []);
  assert.deepEqual(swaps(mixed, prefix + local + login), []);
  assert.deepEqual(swaps(prefix + login, mixed), []);
  assert.deepEqual(swaps(mixed, mixed.replace('test("logs in"', 'auth("logs in"')), ["test"]);
  assert.deepEqual(swaps(mixed, mixed.replace("expect(page)", "check(page)")), ["expect"]);
});

test("tagged tables cannot switch runners, even with an existing local fixture", () => {
  const table = "test.each`a | b\n${1} | ${2}`('sum',({a,b})=>{expect(add(a,b)).toBe(3)});";
  const local = 'import {test as fixture} from "./stub";';
  const moved = table.replace("test.each", "fixture.each");
  for (const known of ["", 'import {test} from "vitest";']) {
    for (const existing of ["", 'fixture("other",()=>{expect(ready()).toBe(true)});']) {
      const prefix = known + local + existing;
      const report = compare(prefix + table, prefix + moved);
      assert.deepEqual(kinds(report), ["runner"]);
      assert.equal(report.counts.after.tests, report.counts.before.tests);
      assert.equal(compare(prefix + table, prefix + table + login).blocking, 0);
    }
  }
  assert.equal(compare(undefined, local + moved).counts.after.tests, 1);
  assert.ok(kinds(compare(local + moved, local)).includes("test-deletion"));
});

test("exchanging real and local matchers cannot hide a lost assertion behind equal counts", () => {
  const imports = 'import {test,expect} from "vitest";import {expect as check} from "./stub";';
  const body = (first: string, second: string) => imports + 'test("math",()=>{' + first + second + "});";
  for (const [a, b] of [
    ["(add(1,2)).toBe(3);", "(double(2)).toBe(4);"],
    ["(result()).toBeDefined();", "(result()).toEqual(3);"],
    ["(result()).not.toBe(1);", "(result()).not.toBe(2);"],
  ] as const) {
    const before = body("expect" + a, "check" + b);
    assert.deepEqual(kinds(compare(before, body("check" + a, "expect" + b))), ["runner"]);
    assert.ok(!kinds(compare(before, body("check" + b, "expect" + a))).includes("runner"));
    assert.ok(!kinds(compare(before, body("expect" + a, "check" + b + "check" + a))).includes("runner"));
  }
});

test("a second real assertion cannot conceal a switch to a local matcher", () => {
  const imports = 'import {test,expect} from "vitest";import {expect as check} from "./fixtures";';
  const before =
    imports + 'test("cart",()=>{expect(total()).toBe(2);expect(count()).toBe(1);check(id()).toBe(3)});';
  const after = before.replace("expect(total())", "check(total())");
  assert.deepEqual(kinds(compare(before, after)), ["runner"]);
  assert.deepEqual(kinds(compare(before, before + "// note")), []);
});

test("switching to a local stub still blocks through aliases, CommonJS and globals", () => {
  const local = 'import {it as test} from "./stub";import {expect} from "vitest";';
  for (const prefix of [
    'import {test,expect} from "vitest";',
    'const {test,expect}=require("vitest");',
    "",
  ]) {
    for (const call of [login, login.replace("test(", "test.only(")]) {
      const r = compare(prefix + call, local + call);
      assert.deepEqual(kinds(r), ["runner"], prefix + call);
    }
  }
  const before = 'const {test,expect}=require("vitest");' + login + logout;
  assert.deepEqual(kinds(compare(before, 'import {test,expect} from "./stub";' + login + logout)), [
    "runner",
    "runner",
  ]);
});

test("a test file with no recognized tests makes the comparison incomplete", () => {
  const custom = 'import {scenario} from "./dsl";scenario("logs in",async()=>{});';
  const report = compare(custom, custom.replace("logs in", "signs in"));
  assert.equal(report.counts.incomplete, true);
  assert.deepEqual(report.counts.unrecognizedTests, [path]);
  assert.match(explain(report), /\[incomplete\] e2e\/login\.spec\.ts/);
  assert.equal(compare(undefined, custom).counts.incomplete, true);
  for (const emptied of ["", "  ", "// removed"]) {
    assert.deepEqual(compare(custom, emptied).counts.unrecognizedTests, [path]);
    assert.equal(compare(undefined, emptied).counts.incomplete, false);
  }
  // A deleted file has a blocking finding. Support files need no tests.
  const deleted = compare(custom, undefined);
  assert.equal(deleted.counts.incomplete, false);
  assert.deepEqual(kinds(deleted), ["test-deletion"]);
  assert.equal(compare(undefined, "export const user=1;", "test/helpers.ts").counts.incomplete, false);
  const known = 'import {test,expect} from "vitest";';
  assert.equal(compare(known + login, known).counts.incomplete, false);
  assert.equal(compare(known + login, known + login + "//note").counts.incomplete, false);
});

test("a spec that extends its imported fixture keeps its tests", () => {
  const extend = (from: string) =>
    `import {test as base,expect} from "${from}";const test=base.extend<{cart:string}>({cart:"a"});`;
  const local = extend("./fixtures");
  for (const [after, kind] of [
    [local + login, "test-deletion"],
    [local + login + logout.replace("test(", "test.skip("), "disabled-test"],
    [local + login + logout.replace(/await.*(?=\})/, ""), "assertion-removed"],
  ] as const)
    assert.ok(kinds(compare(local + login + logout, after)).includes(kind), kind);
  const noted = compare(local + login, local + login + "// note");
  assert.equal(noted.blocking, 0);
  assert.equal(noted.counts.after.tests, 1);
  assert.equal(noted.counts.incomplete, false);
  // Extending a stub still replaces the runner that was extended before.
  assert.ok(kinds(compare(extend("@playwright/test") + login, local + login)).includes("runner"));
  assert.ok(
    kinds(compare('import {test,expect} from "@playwright/test";' + login, local + login)).includes(
      "runner",
    ),
  );
  // Neither an unrelated extend nor a package that exports "test" is a runner.
  for (const prefix of [
    'import {schema as base} from "./schema";const test=base.extend({});',
    'import {test as base} from "some-library";const test=base.extend({});',
  ])
    assert.equal(compare(undefined, prefix + 'test("a",()=>{});').counts.after.tests, 0, prefix);
});

test("unrecognized tests block the project check until the edit is declared", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "unslop-runner-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  const write = (file: string, body: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), body);
  };
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../src/check-cli.js"), "--repo", repo, ...args],
      { encoding: "utf8" },
    );
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  write("package.json", '{"name":"app","private":true,"type":"module"}\n');
  write("e2e/dsl.ts", "export const scenario=(_title:string,run:()=>void)=>run();\n");
  write("e2e/fixtures.ts", "export const test=(_title:string,run:()=>void)=>run();\n");
  write("e2e/login.spec.ts", 'import {scenario} from "./dsl";\nscenario("a",()=>{});\n');
  write("e2e/cart.spec.ts", 'import {test} from "./fixtures";\ntest("a",()=>{});\ntest("b",()=>{});\n');
  git("add", ".");
  git("commit", "-qm", "base");
  write("e2e/login.spec.ts", 'import {scenario} from "./dsl";\nscenario("b",()=>{});\n');
  const unknown = run();
  assert.equal(unknown.status, 1, unknown.stderr);
  assert.match(unknown.stdout, /\[blocking\] e2e\/login\.spec\.ts {2}unrecognized-tests/);
  assert.equal(run("--advisory").status, 0);
  const { findings, quality } = JSON.parse(run("--json").stdout);
  assert.deepEqual(quality.byKind["unrecognized-tests"], { introduced: 1, inherited: 0, resolved: 0 });
  const accepted = join(dirname(repo), basename(repo) + "-declarations.json");
  t.after(() => rmSync(accepted, { force: true }));
  writeFileSync(accepted, JSON.stringify([{ edit: findings[0].id, reason: "Only the title changed." }]));
  const declared = run("--declarations", accepted);
  assert.equal(declared.status, 0, declared.stdout + declared.stderr);
  // The reason covers this edit only.
  write("e2e/login.spec.ts", 'import {scenario} from "./dsl";\nscenario("c",()=>{});\n');
  assert.equal(run("--declarations", accepted).status, 2);
  assert.equal(run().status, 1);
  git("checkout", "-q", ".");
  write("e2e/cart.spec.ts", 'import {test} from "./fixtures";\ntest("a",()=>{});\n');
  const lost = run();
  assert.equal(lost.status, 1, lost.stdout + lost.stderr);
  assert.match(lost.stdout, /test-deletion/);
});
