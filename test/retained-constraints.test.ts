import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

function retained(before: string, after: string, setup = "") {
  const wrap = (checks: string) => `it('checks the result', () => { ${setup} ${checks} })`;
  const report = checkEvidence([{ path: "retained.test.js", before: wrap(before), after: wrap(after) }]);
  assert.equal(report.counts.incomplete, false);
  assert.equal(report.counts.before.assertions, 1);
  assert.ok(report.counts.after.assertions > 0);
  assert.equal(report.blocking, 0, JSON.stringify(report.findings));
}

test("separate property and value checks still reject the wrong id", () => {
  retained(
    "expect(result).toHaveProperty('id', 42)",
    "expect(result).toHaveProperty('id'); expect(result.id).toBe(42)",
  );
});

test("checking the only call's arguments also rules out extra calls", () => {
  retained(
    "expect(send).toHaveBeenCalledWith(42)",
    "expect(send).toHaveBeenCalledTimes(1); expect(send).toHaveBeenNthCalledWith(1, 42)",
  );
});

test("an aliased write can replace an object with a number before comparison", () => {
  retained(
    "expect(actual).toBe(ref)",
    "expect(actual).toEqual(ref)",
    "const r = { value: {} }; const other = r; other.value = 7; const ref = r.value;",
  );
});
