import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

function compare(from: string, to: string, target = "send") {
  const check = (spy: string, matcher: string) => `it('delivery', () => expect(${spy}).${matcher});`;
  return checkEvidence([
    { path: "delivery.test.ts", before: check("send", from), after: check(target, to) },
  ]);
}

test("removing a call count or broadening an existing argument constraint still blocks", () => {
  for (const [from, to] of [
    ["toHaveBeenCalledTimes(1)", "toHaveBeenCalled()"],
    [
      "toHaveBeenCalledExactlyOnceWith({ id: 7, urgent: true })",
      "toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }))",
    ],
  ] as const) {
    const report = compare(from, to);
    assert.equal(report.blocking, 1, from);
    assert.equal(report.counts.assertions.loosened, 1, from);
    assert.equal(report.findings[0]?.kind, "matcher-widened");
    assert.equal(report.findings[0]?.review?.subject, "send");
  }
});

test("constraining a different spy cannot preserve a missing call check", () => {
  const report = compare(
    "toHaveBeenCalledOnce()",
    "toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }))",
    "retry",
  );
  assert.equal(report.counts.assertions.removed, 1);
  assert.equal(report.counts.assertions.added, 1);
  assert.equal(report.blocking, 1);
  assert.equal(report.findings[0]?.kind, "assertion-removed");
  assert.equal(report.findings[0]?.review?.subject, "send");
});

const path = "delivery.test.ts";
const check = (matcher: string) => `it('delivery', () => expect(send).${matcher});`;
const withArgument = check("toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }))");

for (const count of ["toHaveBeenCalledOnce()", "toHaveBeenCalledTimes(1)"]) {
  test(`adding an argument constraint to ${count} strengthens the check`, () => {
    const report = checkEvidence([{ path, before: check(count), after: withArgument }]);
    assert.equal(report.counts.assertions.tightened, 1);
    assert.equal(report.counts.assertions.loosened, 0);
    assert.equal(report.blocking, 0);
    assert.equal(report.findings[0]?.kind, "expectation-changed");
    assert.equal(report.findings[0]?.review?.confidence, "direct");
  });

  test(`replacing a constrained call with ${count} drops the argument check`, () => {
    const report = checkEvidence([{ path, before: withArgument, after: check(count) }]);
    assert.equal(report.counts.assertions.loosened, 1);
    assert.equal(report.blocking, 1);
    assert.equal(report.findings[0]?.kind, "matcher-widened");
    assert.equal(report.findings[0]?.review?.confidence, "direct");
  });
}

test("changing the required call count while adding an argument constraint needs review", () => {
  const report = checkEvidence([{ path, before: check("toHaveBeenCalledTimes(2)"), after: withArgument }]);
  assert.equal(report.counts.assertions.uncertain, 1);
  assert.equal(report.blocking, 0);
  assert.equal(report.findings[0]?.kind, "expectation-changed");
  assert.equal(report.findings[0]?.review?.confidence, "contextual");
});
test("one-call spellings match during a retitle without claiming extra coverage", () => {
  for (const next of [
    "toHaveBeenCalledOnce()",
    "toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 7 }))",
  ]) {
    const before = check("toHaveBeenCalledTimes(1)");
    const after = check(next).replace("delivery", "delivery details");
    const { blocking, counts, findings } = checkEvidence([{ path, before, after }]);
    assert.equal(blocking, 0);
    assert.equal(counts.assertions[next.includes("With") ? "tightened" : "preserved"], 1);
    assert.ok(findings.some((f) => f.kind === "test-renamed"));
  }
});

test("count and argument constraints can narrow only when they agree on every position", () => {
  for (const [strong, weak] of [
    ["toHaveBeenCalledExactlyOnceWith(7)", "toHaveBeenCalledWith(7)"],
    ["toHaveBeenCalledExactlyOnceWith()", "toHaveBeenCalledTimes(1)"],
    ["toHaveBeenCalledWith('tax',7)", "toHaveBeenCalledWith('tax',expect.any(Number))"],
    [
      "toHaveBeenCalledWith(expect.objectContaining({ mode: 'fast', id: 7 }))",
      "toHaveBeenCalledWith(expect.objectContaining({ id: 7 }))",
    ],
  ] as const) {
    assert.equal(compare(weak, strong).counts.assertions.tightened, 1, strong);
    assert.equal(compare(strong, weak).counts.assertions.loosened, 1, weak);
  }
});

test("negated, dynamic and incomparable spy checks stay contextual", () => {
  for (const [from, to] of [
    ["not.toHaveBeenCalledOnce()", "not.toHaveBeenCalledExactlyOnceWith(expect.anything())"],
    ["toHaveBeenCalledTimes(n)", "toHaveBeenCalledExactlyOnceWith(expect.anything())"],
    ["toHaveBeenCalledTimes(0)", "toHaveBeenCalled()"],
    ["toHaveBeenCalledOnce()", "toHaveBeenCalledWith(expect.anything())"],
    ["toHaveBeenCalledWith('tax',7)", "toHaveBeenCalledWith('total',expect.any(Number))"],
    ["toHaveBeenCalledWith({ id: 7 })", "toHaveBeenCalledWith(expect.objectContaining({ id: 8 }))"],
    [
      "toHaveBeenCalledWith({ id: 7, ...extra })",
      "toHaveBeenCalledWith(expect.objectContaining({ id: 7 }))",
    ],
    ["toHaveBeenCalledWith(7)", "toHaveBeenCalledWith(expect.any(String))"],
    ["toHaveBeenCalledWith(7)", "toHaveBeenCalledWith(other.anything())"],
  ] as const) {
    const report = compare(from, to);
    assert.equal(report.blocking, 0, from);
    assert.equal(report.counts.assertions.uncertain, 1, from);
    assert.equal(report.findings[0]?.review?.confidence, "contextual", from);
  }
});
