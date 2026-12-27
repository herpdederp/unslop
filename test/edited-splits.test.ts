import assert from "node:assert/strict";
import test from "node:test";
import type { Change } from "../src/analysis/evidence.js";
import { checkEvidence } from "../src/evidence/check.js";
import { replay } from "./split-hooks.js";

const runner = 'import { it, expect, beforeEach, afterEach, rstest } from "@rstest/core";\n';
const direct = 'import { add } from "./calculator";\n';
const helper = "src/math.testing.ts";
const named = 'import { add } from "./math.testing";\n';
const provided = "export function add(a:number,b:number){return a+b;}\nexport function reset(){}\n";
const setup = 'import { add, reset } from "./math.testing";beforeEach(()=>reset());\n';
const reordered = setup.replace("add, reset", "reset, add");

const inputs = [
  [14, 28, 42],
  [56, 70],
] as const;
const caseCount = inputs.flat().length;

function split(before = direct, after = before, extra = "", shared?: string): Change[] {
  const rows = inputs.map((group) =>
    group
      .map(
        (i) =>
          'it("plus ' + i + '",()=>{const value=add(' + i + ",1);expect(value).toBe(" + (i + 1) + ");});\n",
      )
      .join(""),
  );
  return [
    { path: "src/math.test.ts", before: runner + before + rows.join("") },
    ...rows.map((body, i) => ({
      path: "src/part" + i + ".test.ts",
      after: runner + after + body.replaceAll("expect(value)", extra + "expect(value)"),
    })),
    ...(shared === undefined ? [] : [{ path: helper, after: shared }]),
  ];
}
function preserved(changes: Change[], added = 0) {
  const report = checkEvidence(changes);
  assert.equal(report.blocking, 0, JSON.stringify(report.findings));
  assert.equal(report.counts.assertions.preserved, caseCount);
  assert.equal(report.counts.assertions.added, added);
  assert.equal(report.findings.filter((f) => f.kind === "test-moved").length, caseCount);
  return report;
}
function lost(changes: Change[], label: string) {
  const report = checkEvidence(changes);
  assert.ok(
    report.findings.some((f) => f.kind === "test-deletion" && f.severity === "blocking"),
    label,
  );
  assert.ok(
    report.findings.some((f) => f.kind === "assertion-removed" && f.severity === "blocking"),
    label,
  );
  return report;
}

test("split tests retain each old check once and report all added observations", () => {
  const extra = "expect(value).toBeDefined();";
  preserved(split(direct, direct, extra), caseCount);
  preserved(split(direct, direct, extra + extra), caseCount * 2);
  const after = split();
  for (const part of after.slice(1)) part.after = part.after!.replaceAll("});", extra + "});");
  preserved(after, caseCount);
  for (const [check, kind] of [
    ["expect(1).toBe(1);", "literal-assertion"],
    ["expect(value).toBe(value);", "self-comparison"],
  ]) {
    const r = checkEvidence(split(direct, direct, check));
    assert.equal(r.counts.assertions.added, caseCount);
    assert.equal(r.counts.assertions.preserved, caseCount);
    assert.equal(r.findings.filter((f) => f.kind === kind).length, caseCount);
  }
});

test("moved expectations can gain fields and standalone observations without hiding other changes", () => {
  const before = split().map((c) => ({
    ...c,
    before: c.before?.replaceAll(/toBe\((\d+)\)/g, "toEqual({n:$1})"),
    after: c.after?.replaceAll(/toBe\((\d+)\)/g, "toEqual({n:$1,units:expect.any(Number)})"),
  }));
  for (const insert of ["", "expect(value).toBeDefined();"]) {
    const changes = before.map((c) => ({
      ...c,
      after: c.after?.replaceAll("expect(value)", insert + "expect(value)"),
    }));
    const r = checkEvidence(changes);
    assert.equal(r.blocking, 0);
    assert.equal(r.counts.assertions.preserved, 0);
    assert.equal(r.counts.assertions.uncertain, caseCount);
    assert.equal(r.counts.assertions.added, insert ? caseCount : 0);
    assert.equal(r.findings.filter((f) => f.kind === "test-moved").length, caseCount);
    assert.equal(r.findings.filter((f) => f.kind === "expectation-changed").length, caseCount);
    for (const change of ["n:expect.any(Number),units:1", "n:-1,units:1", "n:$1,units:expect.any(call())"])
      lost(
        changes.map((c) => ({
          ...c,
          after: c.after?.replaceAll(/n:(\d+),units:expect\.any\(Number\)/g, change),
        })),
        change,
      );
  }
});

test("moving a test must retain the local function it calls and its captures", () => {
  const setup = "const delta=1;function add(n){return n+delta;}";
  for (const insert of ["", "expect(value).toBeDefined();"]) {
    const unchanged = preserved(split(setup, setup, insert), insert ? caseCount : 0);
    assert.equal(unchanged.counts.assertions.uncertain, 0);
    lost(split(setup, setup.replace("+delta", "-delta"), insert), "different local function");
    lost(split(setup, setup.replace("delta=1", "delta=2"), insert), "different capture");
  }
});

test("edits cannot match ambiguous, guarded, inactive or changed test behavior", () => {
  const extra = "expect(value).toBeDefined();";
  for (const edit of [
    "if (off) return;",
    "return;",
    "expect(reset()).toBeDefined();",
    "expect(++state.id).toBe(1);",
    "rstest.useFakeTimers();",
  ]) {
    lost(split(direct, direct, extra + edit), edit);
  }
  for (const [before, after] of [
    [direct, direct.replace("calculator", "other")],
    [direct + "afterEach(cleanup);", direct],
    [direct + "rstest.mock('./client');", direct + "rstest.mock('./stub');"],
  ] as const)
    lost(split(before, after, extra), before);
  for (const [a, b] of [
    ["it(", "it.skip("],
    ["it(", "it.only("],
    ["toBe(", "toBeGreaterThan("],
    ["value=add(", "value=sub("],
  ] as const) {
    const c = split(direct, direct, extra);
    for (const part of c.slice(1)) part.after = part.after!.replaceAll(a, b);
    lost(c, b);
  }
  const multiple = split(direct, direct, extra);
  multiple.push({ path: "src/duplicate.test.ts", after: multiple[1]!.after });
  const duplicate = lost(multiple, "duplicate title");
  assert.equal(duplicate.counts.assertions.preserved, inputs[1].length);
});

test("named imports from an unchanged helper resolve once without entering the diff", (t) => {
  const c = split(setup, reordered);
  const unknown = checkEvidence(c);
  assert.equal(unknown.blocking, 0);
  assert.equal(unknown.findings.filter((f) => f.kind === "test-moved-unverified").length, caseCount);
  assert.equal(unknown.counts.assertions.uncertain, caseCount);
  lost(split(setup, reordered.replace("reset, add", "other as reset, add")), "rebound export");
  const data = [...c, { path: helper, before: provided, after: provided }];
  preserved(data);
  const { report, result } = replay(t, data);
  assert.equal(result.summary.blocking.introduced, 0);
  assert.equal(report.counts.assertions.preserved, caseCount);
  assert.equal(report.findings.filter((f) => f.kind === "test-moved").length, caseCount);
  assert.ok(!report.counts.files.some((f) => f.path === helper));
  lost(
    [...data, { path: "src/math.testing.js", before: provided, after: provided }],
    "ambiguous resolution",
  );
  lost(
    [...c, { path: helper, before: provided, after: provided.replace("a+b", "a-b") }],
    "changed fixture",
  );
  lost(
    [...c, { path: helper, before: provided, after: provided.replace("reset(){}", "reset(){cancel()}") }],
    "the imported reset hook changed",
  );
  lost(
    [...c, { path: helper, before: provided + "afterEach(cleanup);", after: provided }],
    "lost teardown",
  );
});

test("a local export list must forward the same original binding", () => {
  const extracted = direct + "export {add};";
  const forwarded = preserved(split(direct, named, "", extracted));
  assert.equal(forwarded.counts.assertions.uncertain, 0);
  preserved(
    split(
      direct,
      named,
      "",
      extracted.replace("{ add }", "{ add as sum }").replace("{add}", "{sum as add}"),
    ),
  );
  for (const edit of [
    extracted.replace("calculator", "other"),
    extracted.replace("{ add }", "{ subtract as add }"),
    extracted.replace("{ add }", "{ type add }"),
    extracted + "export {add};",
    extracted + "beforeEach(reset);",
    extracted.replace("./calculator", "./math.testing"),
  ])
    lost(split(direct, named, "", edit), edit);
});

test("an immediate assignment on a plain fixture keeps its own property and captures", () => {
  const init = "const ops={add:(a:number,b:number)=>a+b};\nops.add=(a,b)=>a+b;\n";
  function changes(shared: string) {
    return split(init, named.replace("add", "ops"), "", "export " + shared).map((c) => ({
      path: c.path,
      before: c.before?.replaceAll("value=add(", "value=ops.add("),
      after: c.after?.replaceAll("value=add(", "value=ops.add("),
    }));
  }
  const moved = preserved(changes(init));
  assert.equal(moved.counts.assertions.uncertain, 0);
  for (const edit of [
    init.replace("=>a+b;\n", "=>a-b;\n"),
    init.split("\n")[0]!,
    init.replace("ops.add", "ops.other"),
    init.replace("ops.add", "ops[key]"),
    init.replace("ops.add", "publish(ops); ops.add"),
    init.replace("add:(a:number,b:number)=>a+b", "set add(fn){send(fn)}"),
  ])
    lost(changes(edit), edit);
});

test("a unique title can gain a read-only check under a renamed plain suite", () => {
  const parts = split(direct, direct, "expect(value).toBeDefined();");
  const suite = (body: string, title: string) =>
    body.replace('it("plus', 'describe("' + title + '",()=>{it("plus') + "});";
  parts[0]!.before = suite(parts[0]!.before!, "addition");
  for (const part of parts.slice(1)) part.after = suite(part.after!, "sums with positive inputs");
  preserved(parts, caseCount);
  const skip = parts.map((c) => ({ ...c, after: c.after?.replace("describe(", "describe.skip(") }));
  assert.ok(checkEvidence(skip).blocking > 0);
  lost(
    parts.map((c) => ({ ...c, after: c.after?.replace("()=>{it(", "()=>{afterEach(cleanup);it(") })),
    "new teardown",
  );
  lost(
    [
      ...parts,
      {
        path: "src/duplicate.test.ts",
        after: parts[1]!.after!.replace("sums with positive inputs", "other"),
      },
    ],
    "duplicate leaf titles",
  );
});

test("a named function assignment keeps the implementation and the original input", () => {
  const declaration = "const replacement=(a,b)=>a+b;const ops={add:(a,b)=>a+b};ops.add=replacement;";
  const changes = split(declaration, named.replace("add", "ops"), "", declaration + "export {ops};").map(
    (c) => ({
      ...c,
      before: c.before?.replaceAll("value=add(", "value=ops.add("),
      after: c.after?.replaceAll("value=add(", "value=ops.add("),
    }),
  );
  preserved(changes);
  changes.at(-1)!.after = changes
    .at(-1)!
    .after!.replace("replacement=(a,b)=>a+b", "replacement=(a,b)=>a-b");
  const altered = checkEvidence(changes);
  assert.ok(altered.blocking > 0);
  assert.equal(altered.counts.assertions.preserved, 0);
});
