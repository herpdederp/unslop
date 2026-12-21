import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/analysis/diff.js";
import { checkEvidence, explain } from "../src/evidence/check.js";
import { invoice, policy } from "./fixtures.js";

const path = "test/charges.test.ts";
const rows = "const rows = [{id:1},{id:2},{id:3}];\n";
const old = "const exempt=[1] as const;\n";
const check = "expect(price(r.id)).toBe(r.id);";
const body = (code: string) => "it('charges',()=>{" + code + "})";
const loop = body("for(const r of rows){if(exempt.includes(r.id)) continue;" + check + "}");
const changed = (text: string, list = "[1,2]") => text.replace("[1] as const", list + " as const");
function compare(before: string, after = changed(before)) {
  return checkEvidence([{ path, before, after }]);
}

// Overlock PREDICATE_NARROWED. The loop, predicate and asserted expression
// are byte-identical. Only data consumed by the exemption changed.
test("growing a proven exclusion set reports exact surviving cases without exposing inputs", () => {
  for (const text of [
    loop,
    body("rows.forEach(r=>{if(exempt.includes(r.id)){return;}" + check + "})"),
    body("for(const r of rows.filter(r=>!exempt.includes(r.id))){" + check + "}"),
    body("rows.filter(r=>{return !exempt.includes(r.id)}).forEach(r=>{" + check + "})"),
    "test.each(rows.filter(r=>!exempt.includes(r.id)))('case',r=>{" + check + "});",
    body("const remaining=rows.filter(x=>!exempt.includes(x.id));remaining.forEach(r=>{" + check + "})"),
  ]) {
    const before = rows + old + text;
    const report = compare(before);
    const hit = report.findings.find((f) => f.kind === "parameter-rows-removed");
    assert.equal(hit?.line, 2, text + " " + explain(report));
    assert.equal(hit?.severity, "blocking");
    assert.match(hit!.review!.reason, /exclusions.*2 to 1/i);
    assert.equal(report.counts.net.assertions, 0);
    assert.doesNotMatch(explain(report), /\[1,2\]/);
    const result = analyze({ [path]: before }, { [path]: changed(before) }, invoice, policy());
    assert.ok(result.edits.some((e) => e.kind === "parameter-rows-removed"));
  }
});
test("Set.has and local primitive rows count repeated values but not duplicate exemptions", () => {
  const text = body(
    "const rows=['a','b','c','b']; const skip=new Set(['a']);" +
      "for(const r of rows){if(skip.has(r))continue;expect(price(r)).toBeDefined()}",
  );
  const report = compare(text, text.replace("['a']", "['a','b','b']"));
  assert.match(report.findings.find((f) => f.kind === "parameter-rows-removed")!.review!.reason, /3 to 1/);
});
test("noise controls include unused lists, additions, order, shadowing, aliases and unknown data", () => {
  const original = rows + old + loop;
  for (const list of ["[1,1]", "[1,7]", "[]"]) {
    const result = compare(original, changed(original, list));
    assert.equal(result.blocking, 0, list);
  }
  for (const before of [
    original.replace("if(exempt.includes(r.id)) continue;", ""),
    original.replace("if(exempt", "const exempt=[3];if(exempt"),
    original.replace("if(exempt.includes(r.id)) continue;", "if(exempt.includes(r.id)) log();"),
    original.replace("r.id)) continue", "other.id)) continue"),
    original.replace("it(", "mutate(exempt);it("),
    original.replace("it(", "exempt.push(2);it("),
    original.replace(check, "expect(total()).toBe(1)"),
    original.replace("const rows", "let rows"),
    original.replace("r of rows", "r of rows.filter(async r=>!exempt.includes(r.id))"),
  ])
    assert.equal(compare(before).blocking, 0, before);
  const unknown = compare(old + loop);
  assert.equal(unknown.blocking, 0);
  assert.match(
    unknown.findings.find((f) => f.kind === "parameter-rows")!.review!.reason,
    /depends on the input/,
  );
  const a = changed(original);
  assert.equal(compare(a, a.replace("[1,2]", "[2,1]")).blocking, 0);
});
