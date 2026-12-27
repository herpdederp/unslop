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
    ["toEqual({ok:true})", "toEqual({ok:true,meta:{ids:[expect.any(Number)]}})"],
    ["toEqual([[1,2]])", "toEqual([[1,3,expect.any(Number),2]])"],
    ["toEqual({...{id:1},ok:true})", "toEqual({...{id:1},ok:true,tag:expect.any(String)})"],
    ['toEqual({calls:[["x",2]]})', 'toEqual({calls:[["x",2,expect.any(Number)]]})'],
    [
      'toStrictEqual([["x",2],["y",3]])',
      'toStrictEqual([["x",expect.any(String),2],["y",3,expect.any(Number)]])',
    ],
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
    ["toEqual({...{id:1},ok:true})", "toEqual({...{id:1},ok:true,id:expect.any(Number)})"],
    [
      "toEqual({calls:[[1,2],[3,4]]})",
      "toEqual({calls:[[1,2,expect.any(Number)],[3,expect.any(Number)]]})",
    ],
    ["toEqual([1,2,2])", "toEqual([1,expect.any(Number),2])"],
    ["toEqual({ok:true})", "toEqual({ok:true,ok:expect.any(Boolean)})"],
    ["toEqual({ok:true})", "toEqual({ok:true,[key]:expect.any(Boolean)})"],
    ["toEqual({a:1,b:2})", "toEqual({a:1,c:expect.any(Number)})"],
    ["toEqual(on ? {a:1}:undefined)", "toEqual(off ? {a:1,b:expect.any(Function)}:undefined)"],
    ["toEqual([{id:1}])", "toEqual([{id:expect.any(Number)}])"],
    ["toEqual({a:2,b:expect.any(Number)})", "toEqual({a:expect.any(Number),b:2})"],
    ["toEqual({calls:[[2,expect.any(Number)]]})", "toEqual({calls:[[expect.any(Number),2]]})"],
    ["toBeLessThanOrEqual(9)", "toBeLessThanOrEqual(10)"],
  ] as const) {
    const r = compare(a, b);
    assert.ok(
      r.findings.some((f) => f.kind === "matcher-widened" && f.severity === "blocking"),
      b,
    );
  }
});
test("only a private, unmodified spread can establish that a key was absent", () => {
  for (const [setup, expected] of [
    ["const props = { id: 1 };", 0],
    ["const props = { tag: 1 };", 1],
    ["const props = { id: 1 }; props.tag = 1;", 1],
    ["const props = { id: 1 }; send(props);", 1],
    ["const props = { id: 1 }; const ref = props;", 1],
    ["let props = { id: 1 };", 1],
    ["import { props } from './unknown';", 1],
  ] as const) {
    const before = setup + "it('shape',()=>{expect(actual).toEqual({...props,ok:true})})";
    const after = before.replace("ok:true", "ok:true,tag:expect.any(Number)");
    assert.equal(checkEvidence([{ path: "shape.test.ts", before, after }]).blocking, expected, setup);
  }
});
