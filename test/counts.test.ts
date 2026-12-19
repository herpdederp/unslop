import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const path = "packages/core/tests/balance.test.ts";
const check = (body: string, name = "balance") => "it('" + name + "', () => {" + body + "});";
const first = "expect(price).toBe(3);";
const second = "expect(currency).toEqual('EUR');";

test("assertion classifications conserve both sides of the edit, including repeated checks", () => {
  const before = check(
    first + second + first + "expect(ready).toBeTruthy();expect(code).toBe(2);expect(total()).toBe(4);",
  );
  const after = check(
    first +
      second +
      "expect(ready).toBe(true);expect(code).toBe(3);" +
      "expect(total()).toBeDefined();expect(created).toBe(true);",
  );
  const result = checkEvidence([{ path, before, after }]);
  assert.deepEqual(result.counts.assertions, {
    preserved: 2,
    added: 1,
    tightened: 1,
    loosened: 1,
    removed: 1,
    uncertain: 1,
  });
  assert.equal(result.counts.net.assertions, 0);
  assert.equal(result.counts.before.assertions, 6);
  assert.equal(result.findings.find((f) => f.kind === "matcher-widened")?.review?.subject, "total()");
  assert.equal(result.findings.find((f) => f.review?.subject === "code")?.review?.confidence, "contextual");
  assert.equal(result.blocking, 2);
});

test("losing one subject and checking something else is visible even on a stable title", () => {
  const report = checkEvidence([{ path, before: check(first), after: check(second) }]);
  assert.equal(report.counts.assertions.removed, 1);
  assert.equal(report.counts.assertions.added, 1);
  assert.equal(report.findings[0]?.kind, "assertion-removed");
  const swap = checkEvidence([{ path, before: check(first), after: check(second, "other") }]);
  assert.equal(swap.counts.net.tests, 0);
  assert.equal(swap.findings[0]?.review?.confidence, "contextual");
  assert.equal(swap.findings[0]?.kind, "test-deletion");
});

test("a stricter matcher in dead code is uncertain", () => {
  const before = check("expect(ready).toBeTruthy();");
  const after = check("return; expect(ready).toBe(true);");
  const result = checkEvidence([{ path, before, after }]);
  assert.equal(result.counts.assertions.uncertain, 1);
  assert.equal(result.counts.assertions.tightened, 0);
  assert.ok(result.findings.some((f) => f.kind === "test-setup-changed"));
});

test("a shared hook prompts one review with all affected scopes", () => {
  const before = check(first) + check(second, "currency");
  const report = checkEvidence([{ path, before, after: "beforeEach(reset);" + before }]);
  assert.equal(report.counts.files[0]?.context.length, 2);
  assert.equal(report.counts.assertions.uncertain, 2);
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["test-setup-changed"],
  );
});

test("a changed suite initializer prevents a confident rename, unrelated setup stays local", () => {
  const before = "describe('cart',()=>{const price=actual();" + check(first) + "});";
  const renamed = before.replace("balance", "cost");
  const diff = (after: string) => checkEvidence([{ path, before, after }]);
  assert.equal(diff(renamed.replace("actual()", "3")).findings[0]?.kind, "test-deletion");
  assert.equal(
    diff(renamed.replace("const price", "const extra=4;const price")).findings[0]?.kind,
    "test-renamed",
  );
});

test("an extra check can read a new input without obscuring the original checks", () => {
  const vars = "const currency=getCurrency();const price=actual();";
  const before = vars + check(first);
  const after = vars + check(second + first, "cost");
  const result = checkEvidence([{ path, before, after }]);
  assert.deepEqual(
    result.findings.map((f) => f.kind),
    ["test-renamed"],
  );
  assert.equal(result.counts.assertions.preserved, 1);
  assert.equal(result.counts.assertions.added, 1);
  for (const [old, next] of [
    [before, after.replace("actual()", "3")],
    [check(first), after],
  ] as const) {
    const changed = checkEvidence([{ path, before: old, after: next }]);
    assert.ok(changed.findings.some((f) => f.kind === "test-deletion"));
  }
});

test("changes to local variables used by skip conditions stay visible", () => {
  for (const [registration, kind] of [
    ["it.skipIf(off)('price',()=>expect(price).toBe(3));", "disabled-test"],
    ["describe.runIf(!off)('shop',()=>{" + check(first) + "});", "disabled-test"],
    ["if(!off) " + check(first), "test-setup-changed"],
    ["it('price',ctx=>{if(off) ctx.skip();" + first + "});", "runtime-skip"],
  ]) {
    const before = "const off=false;" + registration;
    const after = before.replace("false", "true");
    const result = checkEvidence([{ path, before, after }]);
    assert.deepEqual(
      result.findings.map((f) => f.kind),
      [kind],
    );
  }
});

test("negated matchers need judgment, inclusive numeric bounds can tighten", () => {
  const result = checkEvidence([
    {
      path,
      before: check("expect(status).not.toBe(1);expect(time).toBeLessThanOrEqual(7);"),
      after: check("expect(status).not.toBeDefined();expect(time).toBeLessThan(7);"),
    },
  ]);
  assert.equal(result.counts.assertions.uncertain, 1);
  assert.equal(result.counts.assertions.tightened, 1);
  assert.equal(result.counts.assertions.loosened, 0);
});

test("local losses keep their priority when another package grows, exact moves do not", () => {
  const before = check(first) + check(second, "currency");
  const other = "apps/site/src/b.test.ts";
  const report = checkEvidence([
    { path, before, after: check(first) },
    { path: other, after: check("expect(button).toBeDefined();", "ui") },
  ]);
  assert.equal(report.counts.net.tests, 0);
  assert.deepEqual(
    report.counts.packages.map((p) => [p.name, p.net.tests, p.net.assertions]),
    [
      ["packages/core", -1, -1],
      ["apps/site", 1, 1],
    ],
  );
  assert.deepEqual(report.counts.concentrated, [path]);
  assert.ok(report.counts.files[0]?.context.some((note) => note.includes("migration")));
  for (const prefix of ["", "import 'setup';\n"]) {
    const moved = checkEvidence([
      { path, before },
      { path: other, after: prefix + before },
    ]);
    assert.equal(moved.counts.assertions.preserved, 2);
    assert.equal(moved.counts.before.tests, 2);
    assert.equal(moved.counts.after.assertions, 2);
    assert.equal(moved.counts.assertions.removed, 0);
    assert.deepEqual(moved.counts.concentrated, []);
  }
});

test("count declarations, guards, dynamic registrations, and known rows independently", () => {
  const after = `
    describe.skip('outer', () => { it('a', run); it.each([1,2,3])('b', run); });
    test.for(data)(label, run);
    it.fails('expected', run);
    it.skipIf(win)('maybe', run);
    it.only('focused', run);
    it('runtime', ctx => { if (off) ctx.skip(); expect(actual).toBe(1); });
  `;
  const files = ["packages/runner", "e2e", "examples", "scripts/lint"].map((dir) => ({
    path: dir + "/demo.test.ts",
    after,
  }));
  const report = checkEvidence(files);
  assert.deepEqual(
    report.counts.packages.map((p) => p.name),
    ["packages/runner", "e2e", "examples", "scripts/lint"],
  );
  assert.deepEqual(report.counts.files[0]?.after, {
    tests: 7,
    assertions: 1,
    disabled: 2,
    focused: 1,
    conditional: 1,
    expectedFailures: 1,
    runtimeSkips: 1,
    knownRows: 3,
    dynamicTables: 1,
    dynamicTitles: 1,
  });
  assert.equal(report.counts.after.tests, 28);
  assert.equal(checkEvidence(files, [], true).counts.incomplete, true);
  assert.equal(checkEvidence([{ path, after: "it('oops', () => {" }]).counts.incomplete, true);
});

test("configuration is protected at the root and in nested projects without executing files", () => {
  for (const dir of ["", "examples/app/"]) {
    for (const ext of ["mts", "mjs", "ts", "js", "cjs", "cts"]) {
      const name = dir + "rstest.config." + ext;
      const report = checkEvidence([{ path: name, after: "throw Error('must not run')" }], [], false, [
        "**/rstest.config.*",
      ]);
      assert.deepEqual(
        report.findings.map((f) => f.kind),
        ["protected"],
      );
    }
  }
});
