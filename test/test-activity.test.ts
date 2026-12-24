import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const imports = 'import { test, expect } from "vitest";\n';
const helper = "function check(order, total) {\n  expect(order.total).toBe(total);\n}\n";
const wrap = (body: string, extra = helper) =>
  imports + extra + 'test("large order", async () => {\n' + body + "\n});\n";
const compare = (before: string, after: string, path = "src/orders.test.ts") =>
  checkEvidence([{ path, before, after }]);
const summary = (before: string, after: string, path?: string) =>
  compare(before, after, path).findings.map((f) => f.kind);

const call = "check(order, 90);";
const before = wrap("const order = load(1);\n" + call);

test("a test that stops calling its helper loses the checks in it, even if the helper is unchanged", () => {
  for (const after of [
    wrap(""),
    wrap("const order = load(1);"),
    wrap("const order = load(1);\n// " + call),
    wrap("const order = load(1);\nconsole.log(order, 90);"),
    wrap("const order = load(1);\nconst later = () => " + call),
    imports + helper + 'test("large order");\n',
    imports + helper + 'const noop = () => {};\ntest("large order", noop);\n',
  ]) {
    const report = compare(before, after);
    assert.equal(report.blocking, 1, after);
    const [loss] = report.findings;
    assert.equal(loss?.kind, "assertion-removed", after);
    assert.equal(loss.output, "large order");
    assert.equal(loss.side, "before");
    assert.equal(loss.line, 7);
    assert.equal(loss.review?.subject, "check()");
    assert.equal(loss.review.confidence, "direct");
    assert.match(loss.review.reason, /no longer calls check\(\), which makes its assertions/);
  }
});

test("a return or constant guard above the helper call is reported where it stops the test", () => {
  for (const body of [
    "return;\n" + call,
    "if (true) return;\n" + call,
    "if (false)\n  " + call,
    "false &&\n  " + call,
    "for (const _ of [])\n  " + call,
    "return;\nawait waitFor(() => " + call.slice(0, -1) + ");",
  ]) {
    const report = compare(before, wrap("const order = load(1);\n" + body));
    assert.equal(report.blocking, 1, body);
    const [loss] = report.findings;
    assert.equal(loss?.kind, "assertion-unreachable", body);
    assert.equal(loss.line, 7);
    assert.match(loss.review!.reason, /call to check\(\) on line 8 cannot run .* line 7/);
  }
  const smoke = compare(wrap("load(1);"), wrap("return;\nload(1);"));
  assert.equal(smoke.findings[0]?.kind, "assertion-unreachable");
  assert.equal(smoke.findings[0].line, 6);
});

test("follow nested, passed, wrapped and rendered helpers, and recognize others by name", () => {
  const nested = helper + "const checkLarge = (order) => check(order, 90);\n";
  const wrapped = (body: string) =>
    imports + helper + 'test("large order", withStore(async (store) => {' + body + "}));\n";
  const component =
    imports +
    "function Total() {\n  expect(useOrder().total).toBe(90);\n  return null;\n}\n" +
    'test("large order", () => {\n  render(<Total />);\n});\n';
  for (const [from, to, path] of [
    [wrap("checkLarge(load(1));", nested), wrap("load(1);", nested)],
    [wrap("load().forEach(check);"), wrap("load();")],
    [wrapped("check(await store.load(1), 90);"), wrapped("await store.load(1);")],
    [component, component.replace("<Total />", "null"), "src/orders.test.tsx"],
  ] as const) {
    const [loss] = compare(from, to, path).findings;
    assert.equal(loss?.kind, "assertion-removed", from);
    assert.equal(loss.review?.confidence, "direct", from);
  }
  const named = 'import { expectPaid } from "./helpers";\n';
  for (const [from, to, subject] of [
    [wrap("expectPaid(load(1));", named), wrap("load(1);", named), "expectPaid()"],
    [wrap("load().forEach(expectPaid);", named), wrap("load();", named), "expectPaid()"],
    [wrap("await cart.open();\nawait cart.expectTotal(90);"), wrap("await cart.open();"), "expectTotal()"],
    [wrap("await get('/orders').expect(200);"), wrap("await get('/orders');"), "expect()"],
    [wrap("expect(load(1).paid).to.be.true;"), wrap("load(1);"), "expect()"],
  ] as const) {
    const [loss] = compare(from, to).findings;
    assert.equal(loss?.kind, "assertion-removed", from);
    assert.equal(loss.review?.subject, subject);
    assert.equal(loss.review.confidence, "contextual");
  }
});

test("a test without any check can still fail while it runs code, but not once it is empty", () => {
  const smoke = wrap("load(1);");
  for (const body of ["", "const id = 1;", "console.log(1);"]) {
    const report = compare(smoke, wrap(body));
    assert.equal(report.blocking, 1, body);
    assert.match(report.findings[0]!.review!.reason, /no longer runs any code/);
  }
  const done = (body: string) => imports + 'test("large order", (done) => {' + body + "});\n";
  assert.equal(compare(done("load(1, () => done());"), done("done();")).blocking, 1);
  for (const body of ["load(2);", "new Order();", "await ready;", "throw new Error('later');"])
    assert.deepEqual(summary(smoke, wrap(body)), [], body);
  assert.deepEqual(summary(wrap(""), wrap("// later")), []);
  assert.deepEqual(
    summary(wrap("await page.goto('/');\nawait terms.check();"), wrap("await page.goto('/');")),
    [],
  );
});

test("a refactor that keeps the helper's check stays quiet", () => {
  for (const after of [
    before.replaceAll("check(", "verify("),
    before.replaceAll("order = load", "large = load").replace(call, "check(large, 90);"),
    wrap("const order = load(1);\nexpect(order.total).toBe(90);"),
    wrap("const order = load(1);\nconst run = () => " + call + "\nrun();"),
    wrap("const order = load(1);\nif (!order) return;\n" + call),
    wrap("const order = load(1);\ntry {\n  " + call + "\n} finally {\n  order.close();\n}"),
    wrap("for (const id of [1, 2]) check(load(id), 90);"),
  ])
    assert.deepEqual(summary(before, after), [], after);
});

test("dropping some of the helper calls asks for review", () => {
  const both = wrap("check(load(1), 90);\ncheck(load(2), 5);");
  const report = compare(both, wrap("check(load(1), 90);"));
  assert.equal(report.blocking, 0);
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["test-setup-changed"],
  );
  assert.match(report.findings[0]!.review!.reason, /fewer calls to the helpers/);
});

test("a helper that loses its assertion is reported once, at the helper", () => {
  const weaker = before.replace("  expect(order.total).toBe(total);\n", "");
  for (const after of [weaker, weaker.replace("load(1)", "load(2)")]) {
    const report = compare(before, after);
    assert.deepEqual(
      report.findings.map((f) => [f.kind, f.line]),
      [["assertion-removed", 3]],
    );
  }
});

test("tests that share a title are compared by what is left of them", () => {
  const loop = (large: string, small: string) =>
    imports + helper + "for (const id of ids) {\n  " + large + "\n  " + small + "\n}\n";
  const large = 'test("large " + id, () => check(load(id), 90));';
  const small = 'test("small " + id, () => load(-id));';
  const report = compare(loop(large, small), loop('test("large " + id, () => {});', small));
  assert.deepEqual(
    report.findings.map((f) => [f.kind, f.line, f.review?.confidence]),
    [["assertion-removed", 6, "contextual"]],
  );
  assert.deepEqual(summary(loop(large, small), loop(small, large)), []);
  const same = (body: string) => 'test("order", () => ' + body + ");\n";
  const twice = imports + helper + same("check(load(1), 90)") + same("load(2)");
  assert.deepEqual(summary(twice, imports + helper + same("load(3)")), ["test-deletion"]);
});
