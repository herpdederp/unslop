import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

function compare(a: string, b: string) {
  const body = (expr: string) => "it('shape',async()=>{await expect(actual)." + expr + "})";
  return checkEvidence([{ path: "shape.test.ts", before: body(a), after: body(b) }]);
}

test("adding a wildcard field to an exact expected shape retains the old checks", () => {
  for (const [a, b] of [
    ["toEqual({ok:true})", "toEqual({ok:true,id:expect.any(String)})"],
    ["resolves.toEqual({ok:true})", "resolves.toEqual({ok:true,id:expect.any(String)})"],
    ["toStrictEqual([{name, count:1}])", "toStrictEqual([{name,count:1,created:expect.any(String)}])"],
    ["toEqual(on ? {a:1}:undefined)", "toEqual(on ? {a:1,b:expect.any(Function)}:undefined)"],
  ] as const) {
    const r = compare(a, b);
    assert.equal(r.blocking, 0, b);
    assert.equal(r.findings[0]?.kind, "expectation-changed");
    assert.match(r.findings[0]?.review?.reason ?? "", /original expected fields/);
    assert.equal(r.counts.assertions.uncertain, 1);
  }
});
test("a new field never excuses a wider old field, changed matcher or ambiguous shape", () => {
  for (const [a, b] of [
    ["toEqual({ok:true})", "toMatchObject({ok:true,id:expect.any(String)})"],
    ["toEqual({ok:true})", "toEqual({ok:expect.any(Boolean),id:expect.any(String)})"],
    ["toEqual({ok:true})", "toEqual({ok:true,...rest,id:expect.any(String)})"],
    ["toEqual({ok:true})", "toEqual({ok:true,ok:expect.any(Boolean)})"],
    ["toEqual({ok:true})", "toEqual({ok:true,[key]:expect.any(Boolean)})"],
    ["toEqual({a:1,b:2})", "toEqual({a:1,c:expect.any(Number)})"],
    ["toEqual(on ? {a:1}:undefined)", "toEqual(off ? {a:1,b:expect.any(Function)}:undefined)"],
    ["toEqual([{id:1}])", "toEqual([{id:expect.any(Number)}])"],
    ["toBeLessThanOrEqual(9)", "toBeLessThanOrEqual(10)"],
  ] as const) {
    const r = compare(a, b);
    assert.ok(
      r.findings.some((f) => f.kind === "matcher-widened" && f.severity === "blocking"),
      b,
    );
  }
});
