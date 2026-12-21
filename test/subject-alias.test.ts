import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const wrap = (body: string) => "it('reads', () => {" + body + "})";
const inspect = (before: string, after: string) =>
  checkEvidence([{ path: "observations.test.ts", before, after }]);
function retained(before: string, after: string) {
  const result = inspect(wrap(before), wrap(after));
  assert.equal(result.blocking, 0, JSON.stringify(result.findings));
  assert.equal(result.counts.assertions.removed, 0);
  assert.equal(result.counts.assertions.added, 0);
  assert.ok(result.findings.some((f) => f.kind === "test-setup-changed" && f.severity === "info"));
}
function blocked(before: string, after: string) {
  const result = inspect(before, after);
  assert.ok(
    result.findings.some((f) => f.kind === "assertion-removed" && f.severity === "blocking"),
    after,
  );
}

test("an adjacent single-use const can retain a read, a call or a throwing callback", () => {
  for (const [value, matcher] of [
    ["response.code", "toBe(201)"],
    ["notified", "toHaveBeenCalledWith('new', 12)"],
    ["pick(rows.map(row => row.code))", "toStrictEqual([3,4])"],
    ["() => parse('invalid')", "toThrow('bad input')"],
  ]) {
    retained("expect(" + value + ")." + matcher, "const code = " + value + "; expect(code)." + matcher);
  }
  retained(
    "const build = (result) => ({ result }); expect(build(data)).toEqual(row)",
    "const build = (result) => ({ result }); const result = build(data); expect(result).toEqual(row)",
  );
  retained(
    "expect(load()).toBe(1); flush(); expect(load()).toBe(1)",
    "expect(load()).toBe(1); flush(); const count = load(); expect(count).toBe(1)",
  );
});

test("a primitive literal may be extracted from an argument without moving a getter or a call", () => {
  retained("expect(id).toBe('OK')", 'const expected = "OK"; expect(id).toBe(expected)');
  retained("expect(find({n: 3})).toBe(true)", "const n = 3; expect(find({n: n})).toBe(true)");
  for (const value of ["source.value", "next()"]) {
    blocked(
      wrap("expect(read(" + value + ")).toBe(1)"),
      wrap("const arg = " + value + "; expect(read(arg)).toBe(1)"),
    );
  }
});

test("local extraction cannot clear a changed subject, matcher, argument, negation or execution path", () => {
  const before = wrap("expect(read()).toBe(3)");
  for (const next of [
    "const n = read(); expect(n).toBeTruthy()",
    "const n = read(); expect(n).toBe(4)",
    "const n = read(); expect(n).not.toBe(3)",
    "const n = read(); expect(n).toBe?.(3)",
    "const n = read(); expect(n?.value).toBe(3)",
    "const n = readOrDefault(); expect(n).toBe(3)",
    "const n = read(); flush(); expect(n).toBe(3)",
    "const n = read(); expect(n).toBe(3); consume(n)",
    "const n = read(); if (n) expect(n).toBe(3)",
    "let n = read(); expect(n).toBe(3)",
    "const n = read(), next = advance(); expect(n).toBe(3)",
    "const [n] = read(); expect(n).toBe(3)",
    "const n = read(); try { expect(n).toBe(3) } catch {}",
  ])
    blocked(before, wrap(next));
  blocked(wrap("expect(counter++).toBe(3)"), wrap("const n = counter++; expect(n).toBe(3)"));
  blocked(
    wrap("expect(fn).toHaveBeenCalledWith(3)"),
    wrap("const f = fn; expect(f).toHaveBeenCalledOnce()"),
  );
});

test("shared setup, scope collisions and repeated registrations cannot establish an extraction", () => {
  const a = wrap("expect(read()).toBe(3)"),
    b = wrap("const n = read(); expect(n).toBe(3)");
  blocked("beforeEach(setup);" + a, "beforeEach(reset);" + b);
  blocked("const read = normal;" + a, "const read = stub;" + b);
  blocked(a + ";" + a, b + ";" + a);
  blocked(a.replace("'reads'", "title"), b.replace("'reads'", "title"));
  blocked(wrap("log(n); expect(read()).toBe(3)"), wrap("log(n); const n = read(); expect(n).toBe(3)"));
  blocked(wrap("expect(read(n)).toBe(3)"), wrap("const n = read(n); expect(n).toBe(3)"));
  blocked(
    wrap("eval(expr); expect(read()).toBe(3)"),
    wrap("eval(expr); const n = read(); expect(n).toBe(3)"),
  );
});
