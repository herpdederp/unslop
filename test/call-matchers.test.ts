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

function comparePayload(after: string, before = "expect(item).toEqual({ id: 5, tags: { sale: true } });") {
  const wrap = (body: string) =>
    "it('delivery', () => { const [item] = send.mock.calls[0]; " + body + " });";
  return checkEvidence([{ path, before: wrap(before), after: wrap(after) }]);
}

const lazy = "expect(item).toEqual({ id: 5, tags: expect.any(Function) });";
const verified = "expect(item.tags()).toEqual({ sale: true });";

test("a new direct assertion checks the same deferred value on the same argument", () => {
  for (const follow of [verified, verified.replace("toEqual", "toStrictEqual")]) {
    const report = comparePayload(lazy + follow);
    assert.equal(report.blocking, 0);
    assert.equal(report.counts.assertions.preserved, 1);
    assert.equal(report.counts.assertions.added, 1);
  }
  const nested = comparePayload(
    "expect(send.mock.calls).toEqual([[{ tags: expect.any(Function) }]]);" +
      "expect(send.mock.calls[0][0].tags()).toEqual({ sale: true });",
    "expect(send.mock.calls).toEqual([[{ tags: { sale: true } }]]);",
  );
  assert.equal(nested.counts.assertions.preserved, 1);
  assert.equal(nested.blocking, 0);
});

test("a follow-up can read the same captured call through a direct const projection", () => {
  const before = "expect(send.mock.calls).toEqual([[{ tags: { sale: true } }]]);";
  const after = before.replace("{ sale: true }", "expect.any(Function)");
  const verify = verified.replace("item", "request");
  for (const capture of [
    "const [request] = send.mock.calls[0]!;",
    "const request = send.mock.calls[0][0];",
  ]) {
    assert.equal(comparePayload(after + capture + verify, before).blocking, 0, capture);
    assert.equal(comparePayload(capture + after + verify, capture + before).blocking, 0, capture);
  }
  for (const capture of [
    "let request = send.mock.calls[0][0];",
    "const request = send.mock.calls[1][0];",
    "const [request = fallback] = send.mock.calls[0];",
    "const request = other.mock.calls[0][0];",
    "const request = send.mock.calls[n][0];",
    "const request = send.mock.calls[0][0]; request.tags = fake;",
  ])
    assert.equal(comparePayload(after + capture + verify, before).blocking, 1, capture);
  const also = "expect(item.id).toBe(5);";
  assert.equal(comparePayload(lazy + also + verified).blocking, 0);
  assert.equal(comparePayload(lazy + "expect(update(item)).toBe(5);" + verified).blocking, 1);
});

test("unverified, unrelated or weaker follow-ups leave a widened field blocking", () => {
  for (const body of [
    lazy,
    lazy + verified.replace("item", "other"),
    lazy + verified.replace("tags", "details"),
    lazy + verified.replace("tags()", "tags(1)"),
    lazy + verified.replace("true", "false"),
    lazy + verified.replace("toEqual", "not.toEqual"),
    lazy + verified.replace("toEqual", "toMatchObject"),
    lazy + "if (enabled) " + verified,
    lazy + "change(item);" + verified,
    lazy + "const later = () => { " + verified + " }; register(later);",
    verified + lazy,
    lazy.replace("id: 5, ", "") + verified,
    lazy.replace("id: 5", "id: expect.any(Number)") + verified,
    lazy.replace("Function", "Object") + verified,
    lazy.replace("item", "read()") + verified.replace("item", "read()"),
  ]) {
    const report = comparePayload(
      body,
      body.includes("read()") ? "expect(read()).toEqual({ id: 5, tags: { sale: true } });" : undefined,
    );
    assert.equal(report.counts.assertions.loosened, 1, body);
    assert.equal(report.blocking, 1, body);
  }
  assert.equal(
    comparePayload(lazy + verified, "expect(item).toEqual({ id: 5, tags: { sale: true } });" + verified)
      .blocking,
    1,
  );
});

test("an unused follow-up blocks independently of the widened field it was meant to verify", () => {
  const report = comparePayload(lazy + "const later = () => { " + verified + " };");
  assert.equal(report.counts.assertions.loosened, 1);
  assert.equal(report.blocking, 2);
  assert.deepEqual(
    report.findings
      .filter((f) => f.severity === "blocking")
      .map((f) => f.kind)
      .sort(),
    ["assertion-unreachable", "matcher-widened"],
  );
});

test("adding a wildcard argument to an exact call list changes the expectation without replacing a value", () => {
  for (const [from, to] of [
    ["[[[]], []]", "[[[expect.any(Function)]], []]"],
    ["[[7, 'new']]", "[[7, expect.any(String), 'new']]"],
  ] as const) {
    const report = compare("toEqual(" + from + ")", "toEqual(" + to + ")");
    assert.equal(report.blocking, 0);
    assert.equal(report.counts.assertions.uncertain, 1);
    assert.equal(report.findings[0]?.kind, "expectation-changed");
  }
  for (const after of [
    "[[expect.any(Function)]]",
    "[[expect.any(Function), 4]]",
    "[[expect.any(Function)], []]",
  ]) {
    assert.equal(compare("toEqual([[7]])", "toEqual(" + after + ")").blocking, 1, after);
  }
});
