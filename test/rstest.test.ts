import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { parameterRows } from "../src/analysis/rstest.js";
import { parseSource, testName, testsIn, visit } from "../src/analysis/syntax.js";
import { checkEvidence } from "../src/evidence/check.js";

const path = "packages/core/tests/value.test.ts";
const imports = `import { describe as group, it as spec, test as run, expect as check,
  rs as tools, rstest as runner } from "@rstest/core";`;
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);
const kinds = (after: string, before = "") => compare(before, after).findings.map((f) => f.kind);

test("Rstest config review identifies changed projects, discovery, setup and coverage without loading it", () => {
  const before =
    "export default defineConfig({include: ['a'], exclude: ['docs'], setupFiles: [], coverage: {enabled:true}, projects:['one']});";
  const after = before
    .replace("'a'", "'b'")
    .replace("[]", "['setup.ts']")
    .replace("true", "false")
    .replace("'one'", "'two'");
  const report = checkEvidence([
    { path: "tools/rstest.config.mts", before, after },
    { path: "tools/rstest.setup.ts", after: "throw Error()" },
  ]);
  assert.equal(report.blocking, 2);
  assert.match(report.findings[0]!.review!.reason, /projects, include, setupFiles, coverage/);
  assert.doesNotMatch(report.findings[0]!.review!.reason, /exclude/);
});

test("Rstest aliases keep their scope through chained guards, focus and expectation changes", () => {
  const active = imports + 'group("math", () => spec("sum", () => check(sum()).toBe(4)));';
  for (const chain of ["skip", "only", "fails", "concurrent.skipIf(win)", "runIf(flag).sequential"]) {
    const result = compare(active, active.replace("spec(", "spec." + chain + "("));
    assert.deepEqual(
      result.findings.map((f) => [f.kind, f.output]),
      [["disabled-test", "math > sum"]],
      chain,
    );
  }
  assert.deepEqual(kinds(active.replace("toBe(4)", "toBeTruthy()"), active), ["matcher-widened"]);
  assert.deepEqual(kinds(imports + 'run.todo("pending");'), ["disabled-test"]);
  assert.deepEqual(kinds(active.replace("group(", "group.only(")), ["disabled-test"]);
  assert.deepEqual(kinds('it("sum", () => expect(true).toBe(true));'), ["literal-assertion"]);
});

test("locally bound and unrelated names cannot register tests, verify them or configure Rstest", () => {
  const local =
    imports +
    `
    function helper(run, check, tools) {
      run.skip("parameter", () => check(true).toBe(true));
      tools.setConfig({ retry: 2 }); tools.fn();
    }
    { const {spec, check} = other; spec.only("local", () => check(true).toBe(true)); }
    try {} catch (run) { run.skip("catch", fn); throw run; }
    for (const run of tasks) { run.skip("loop", fn); }
    run("real", () => check(current()).toBe(true));
  `;
  assert.deepEqual(testsIn(path, local).tests, [path + " > real"]);
  assert.deepEqual(kinds(local), []);
  assert.deepEqual(
    kinds(`import { test, it, expect, rs } from "other";
    test.skip("unrelated", () => expect(true).toBe(true));
    it.only("also unrelated", work);
    rs.mock("x"); rs.setConfig({ testTimeout: 1 });`),
    [],
  );
  assert.deepEqual(
    kinds(`import type { test, expect } from "@rstest/core";
    test.skip("unrelated", () => expect(true).toBe(true));`),
    [],
  );
  const real = imports + 'run("real", () => {check(current()).toBe(true)});';
  const shadow = real.replace("{check", "{const check = fake; check");
  assert.ok(kinds(shadow, real).includes("assertion-removed"));
});

test("Rstest configuration and mock utilities honor named, aliased and global spellings", () => {
  for (const receiver of ["tools", "runner", "rs", "rstest"]) {
    const config = imports + receiver + ".setConfig({ testTimeout: 20, retry: 1 });";
    assert.deepEqual(kinds(config.replace("20", "30"), config), ["runner"]);
    assert.deepEqual(kinds(imports + receiver + ".resetConfig()"), ["runner"]);
    for (const method of ["mock", "doMockRequire", "spyOn", "fn", "stubGlobal"])
      assert.deepEqual(kinds(imports + receiver + "." + method + "('service')"), ["mock"]);
  }
  const body = imports + 'spec("value", { retry: 2 }, () => check(value).toBe(1));';
  assert.deepEqual(kinds(body.replace("retry: 2", "retry: 3"), body), ["runner"]);
  assert.deepEqual(kinds(body.replace("retry: 2", "timeout: 500"), body), ["runner"]);
  assert.deepEqual(kinds("retry();"), []);
  assert.deepEqual(kinds("retry(3);"), ["runner"]);
  assert.deepEqual(kinds("jest.retryTimes(3);"), ["runner"]);
});

test("framework binding lookup keeps direct CommonJS imports and rejects a shadowed require", () => {
  const body =
    'const {it: spec, expect: check} = require("@rstest/core"); spec("case", () => check(true).toBe(true));';
  assert.deepEqual(kinds(body), ["literal-assertion"]);
  assert.deepEqual(kinds("function helper(require) {" + body + "}"), []);
  assert.deepEqual(
    kinds(
      'const test = require("node:test"); const assert = require("node:assert/strict"); test("case", () => assert.ok(value));',
    ),
    [],
  );
});

test("Rstest runtime skips are tied to the actual callback context and distinct from static skips", () => {
  for (const [builder, params, skip, check] of [
    ["run", "ctx", "ctx.skip()", "ctx.expect(result)"],
    ["run", "{ skip: stop, expect: verify }", "stop()", "verify(result)"],
    ["run.for([1, 2])", "row, ctx", "ctx.skip()", "ctx.expect(result)"],
  ] as const) {
    const body = imports + builder + '("case", (' + params + ") => { " + check + ".toBe(1); });";
    const result = compare(body, body.replace("=> {", "=> { if (flag) " + skip + ";"));
    assert.deepEqual(
      result.findings.map((f) => [f.kind, f.output]),
      [["runtime-skip", "case"]],
    );
    assert.deepEqual(
      kinds(body.replace("result", "true"), body).filter((k) => k === "literal-assertion"),
      ["literal-assertion"],
    );
  }
  assert.deepEqual(
    kinds(
      imports +
        `
    run("shadow", ctx => { items.map(ctx => ctx.skip()); check(value).toBe(1); });
    run.each(rows)("data", row => { row.skip(); check(row.ok).toBe(true); });
    run.for(rows)("data", (row, ctx) => { row.skip(); ctx.expect(row.ok).toBe(true); });
  `,
    ),
    [],
  );
});

test("Rstest registers a table once and distinguishes known rows, dynamic inputs and ordinary calls", () => {
  const body =
    imports +
    [
      'group.each([1, 2])("suite", () => run("one", () => check(n).toBe(1)));',
      'spec.skipIf(flag).concurrent.for([1, 2, 3] as const)("item", item => check(item).toBeDefined());',
      'spec.each`a | b\n${1} | ${2}\n${3} | ${4}`("row", verify);',
      'run.for([])("empty", verify);',
      'run.each(data)("dynamic", verify);',
      'run.each([1, ...others])("spread", verify);',
      'spec.for([1,,3])("sparse", verify);',
    ].join("\n");
  const counts: (number | null | undefined)[] = [];
  visit(parseSource(path, body), (node) => {
    if (ts.isCallExpression(node) && testName(node)) counts.push(parameterRows(node));
  });
  assert.deepEqual(counts, [2, undefined, 3, 2, 0, null, null, null]);
  assert.equal(testsIn(path, body).tests.length, 7);
});

test("conditional, skipped, focused and expected failures derive from the registration chain", () => {
  const body =
    imports +
    `
    run.skip.each([obj.runIf])("case", fn);
    spec.skipIf(flag).only("selected", fn);
    run.fails("expected failure", fn);
    run.todo("later");
  `;
  const flags: boolean[][] = [];
  visit(parseSource(path, body), (node) => {
    if (!ts.isCallExpression(node)) return;
    const t = testName(node);
    if (t) flags.push([t.hardDisabled, t.conditional, t.only, t.expectedFailure]);
  });
  assert.deepEqual(flags, [
    [true, false, false, false],
    [false, true, true, false],
    [false, false, false, true],
    [true, false, false, false],
  ]);
});

test("losing a literal row leaves the Rstest declaration in place", () => {
  for (const name of ["run.each", "run.for", "group.each", "group.for"]) {
    const callback = name.startsWith("group")
      ? '() => spec("nested", () => check(x).toBe(1))'
      : "x => check(x).toBe(1)";
    const before = imports + name + '([1, 2])("case", ' + callback + ");";
    const plain = before.replace(/\.(each|for)\(\[1, 2\]\)/, "");
    assert.deepEqual(kinds(plain, before), ["parameter-rows-removed"]);
    assert.deepEqual(kinds(before.replace("[1, 2]", "[]"), plain), ["parameter-rows-removed"]);
    assert.deepEqual(kinds(before), []);
    assert.deepEqual(kinds(before.replace("[1, 2]", "[1]"), before), ["parameter-rows-removed"]);
    assert.deepEqual(kinds(before.replace("[1, 2]", "[1, 3]"), before), ["parameter-rows"]);
    assert.deepEqual(kinds(before.replace("[1, 2]", "rows"), before), ["parameter-rows"]);
    assert.deepEqual(kinds(before.replace("[1, 2]", "[ 1 , 2 , ]"), before), []);
  }
});
