import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { decide } from "../src/line/verdict.js";
import { candidate, enrolled } from "./decisions.js";
import { key } from "./fixtures.js";

const path = "src/cart.test.ts";
const each = (rows: string) =>
  "import {test,expect} from 'vitest';\nconst cases = " +
  rows +
  ";\ntest.each(cases)('floor of %d', price => {\n  expect(Math.max(0,price)).toBe(price);\n});\n";
const named = (before: string, after: string) => checkEvidence([{ path, before, after }]);

// Paired example 18.
test("an unchanged registration observes a removed case in a named const table", () => {
  const before = each("[0, 10, 25]");
  const report = named(before, each("[10, 25]"));
  assert.equal(report.blocking, 1);
  const loss = report.findings.find((f) => f.kind === "parameter-rows-removed")!;
  assert.equal(loss.output, "floor of %d");
  assert.equal(loss.line, 2);
  assert.match(loss.review!.reason, /3 to 2/);
  assert.match(loss.review!.reason, /row 1/i);
  assert.equal(report.counts.before.knownRows, 3);
  assert.equal(report.counts.after.knownRows, 2);
  assert.equal(report.counts.after.dynamicTables, 0);
  assert.equal(report.counts.net.tests, 0);
  assert.equal(named(before, each("[0, 10, 25, 30]")).blocking, 0);
  assert.equal(named(before, each("[25, 0, 10]")).blocking, 0);
  assert.equal(named(each("[0, 0, 10]"), each("[0, 10]")).blocking, 1);
});

test("retitling a registration cannot hide a smaller named table", () => {
  const before = each("[0, 10, 25]");
  const after = each("[10, 25]").replace("floor of %d", "floor %d");
  const report = named(before, after);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === "blocking").map((f) => f.kind),
    ["parameter-rows-removed"],
  );
  assert.equal(report.counts.net.knownRows, -1);
  assert.equal(report.counts.assertions.removed, 0);
});

test("a flat loop that becomes a product of two tables has no proven row loss", () => {
  const flat =
    "test('pairs', () => {for (const [a,b] of [[1,3],[1,4],[2,3],[2,4]]) expect(f(a,b)).toBe(true);});";
  const nested =
    "test('pairs', () => {for (const a of [1,2]) for (const b of [3,4]) expect(f(a,b)).toBe(true);});";
  assert.equal(named(flat, nested).blocking, 0);
  assert.equal(named(flat, flat.replace("[1,4],", "")).blocking, 1);
});

test("a stable nested axis can lose an input used through local values", () => {
  const before =
    "test('theme',()=>{for (const palette of themes) {" +
    "for (const tone of ['light','neutral','dark']) { const color = fill(palette, tone); " +
    "for (const panel of surfaces) { const ink=blend(color,panel); expect(ink).toBeVisible(); }}}});";
  assert.equal(named(before, before.replace("'neutral',", "")).blocking, 1);
  const message = "test('theme',()=>{for(const tone of [1,2]) expect(value,String(tone)).toEqual(5);});";
  assert.equal(named(message, message.replace("[1,2]", "[2]")).blocking, 0);
});

// Paired example 03. A predicate needs review without a guessed case count.
test("a full copy retains the rows while a filter leaves the remaining size unknown", () => {
  const body = (input: string) =>
    "import { expect, test } from 'vitest';\nimport { cart } from './cart';\n\ntest('receipt', () => {\n" +
    "  const prices = [0, 10, 25];\n  for (const price of " +
    input +
    ") {\n    expect(price).toBeGreaterThanOrEqual(0);\n  }\n});\n";
  const before = body("prices");
  const copy = named(before, body("prices.slice()"));
  assert.equal(copy.blocking, 0);
  assert.ok(!copy.findings.some((f) => f.kind.startsWith("parameter-rows")));
  const filtered = named(before, body("prices.filter(price => price > 0)"));
  assert.equal(filtered.blocking, 0);
  const note = filtered.findings.find((f) => f.kind === "parameter-rows");
  assert.match(note!.review!.reason, /filter/);
  assert.equal(note?.review?.confidence, "contextual");
});

test("a row declaration cannot acknowledge a different deletion of the same size", () => {
  const before = each("[0, 10, 25]");
  const first = named(before, each("[10,25]")).findings[0]!;
  const second = named(before, each("[0,25]")).findings[0]!;
  assert.notEqual(first.id, second.id);
});

test("resolve aliases and repeated read-only uses while respecting lexical scope", () => {
  const before =
    "import {test as run, describe} from 'vitest';\n" +
    "const rows = ([1, 2, 3] as const) satisfies readonly number[];\n" +
    "run.for(rows)('one', check); describe.each(rows)('group', () => run('two', check));";
  const report = named(before, before.replace("1, 2, ", ""));
  assert.equal(report.counts.before.knownRows, 6);
  assert.equal(report.counts.after.knownRows, 2);
  assert.equal(report.blocking, 2);
  const shadow =
    "const cases=[0,1]; describe('s', () => {const cases=[4,5]; test.each(cases)('one', check);});";
  assert.equal(named(shadow, shadow.replace("[0,1]", "[]")).blocking, 0);
  assert.equal(named(shadow, shadow.replace("[4,5]", "[]")).blocking, 1);
});

test("mutable, escaped, spread, sparse and computed tables stay dynamic", () => {
  for (const definition of [
    "let cases = [0,1];",
    "const cases = [0,1];cases.push(2);",
    "const cases = [0,1]; mutate(cases);",
    "const cases = [0,1]; cases.length = 0;",
    "const cases = [0,1]; const alias=cases; alias.pop();",
    "const cases=[0,1,...other];",
    "const cases=[0,1,,4];",
    "const cases=build([0,1]);",
  ]) {
    const before = definition + " test.each(cases)('case', check);";
    const report = named(before, before.replace("0,1", "1"));
    assert.equal(report.counts.before.dynamicTables, 1, definition);
    assert.equal(report.blocking, 0, definition);
  }
});

const helper = "src/receiptChecks.ts";
const consumer =
  "import {test} from 'vitest';\nimport {cart} from './cart';\nimport {checkReceipt} from './receiptChecks';\ntest('receipt', () => checkReceipt(cart()));\n";
const helperText = (matcher: string) =>
  "import { expect } from 'vitest';\nexport function checkReceipt(value: {id: number}) {\n  expect(value.id)." +
  matcher +
  ";\n}\n";
const data = "src/priceCases.ts";
const loop =
  "import {test,expect} from 'vitest';\nimport {cases} from './priceCases';\ntest('floor', () => { for(const price of cases) expect(Math.max(0,price)).toBe(price); });\n";
const prices = (rows: string) => "export const cases = " + rows + " as const;\n";
const withCaller = (file: string, before: string, after: string, caller: string, next = caller) =>
  checkEvidence([
    { path: file, before, after },
    { path, before: caller, after: next },
  ]);

// Paired example 05.
test("follow an assertion in an imported helper without counting the unchanged caller", () => {
  const before = helperText("toEqual(7)");
  const report = withCaller(helper, before, helperText("toBeTruthy()"), consumer);
  assert.deepEqual(report.files, [helper]);
  assert.equal(report.blocking, 1);
  assert.equal(report.counts.assertions.loosened, 1);
  assert.equal(report.counts.after.tests, 0);
  const finding = report.findings.find((f) => f.kind === "matcher-widened")!;
  assert.equal(finding.path, helper);
  assert.equal(finding.output, "checkReceipt");
  assert.equal(finding.review?.subject, "id");
  assert.match(finding.review!.reason, /src\/cart.test.ts > receipt/);
  assert.equal(finding.line, 3);
  assert.equal(withCaller(helper, before, helperText("toBe(7)"), consumer).blocking, 0);
  const literal = withCaller(helper, before, before.replace("value.id", "7"), consumer);
  assert.equal(literal.findings.filter((f) => f.kind === "literal-assertion").length, 1);
  assert.equal(
    withCaller(
      helper,
      before,
      before.replace("expect(value.id).toEqual(7);", ""),
      consumer,
    ).findings.filter((f) => f.kind === "assertion-removed").length,
    1,
  );
});

test("match the actual imported export and keep repeated helper callers from inflating losses", () => {
  const caller =
    "import {checkReceipt as verify} from './receiptChecks.js';" +
    "test('first', () => verify(cart())); test('second', () => verify(cart()));";
  const before =
    "import {expect as check} from 'vitest'; export const checkReceipt = (v) => check(v.id).toEqual(7);";
  const after = before.replace("toEqual(7)", "toBeTruthy()");
  const report = withCaller(helper, before, after, caller);
  assert.equal(report.blocking, 1);
  assert.equal(report.counts.before.assertions, 1);
  assert.match(report.findings[0]!.review!.reason, /first.*second/);
  for (const unrelated of [
    caller.replace("checkReceipt", "checkOther"),
    caller.replace("./receiptChecks.js", "other"),
    caller.replace("import {", "import type {"),
    caller.replaceAll("() =>", "(verify) =>"),
    "import {checkReceipt} from './receiptChecks'; test('uses',()=> {function unused(){ checkReceipt(cart()); }});",
    "import {checkReceipt} from './receiptChecks'; test('uses',()=>cart());",
  ])
    assert.equal(withCaller(helper, before, after, unrelated).blocking, 0, unrelated);
  for (const other of [
    before.replace("vitest", "./product"),
    before.replace("(v)", "(v, check)"),
    "import assert from 'node:assert'; export function checkReceipt(v) {assert(v.id);}",
  ])
    assert.equal(withCaller(helper, other, "", caller).blocking, 0, other);
});

test("default and aliased module exports reach the same comparison as named imports", () => {
  const before = "const rows = [0,10,25]; ";
  for (const [suffix, use] of [
    ["export default rows;", "import cases from './priceCases';"],
    ["export {rows as items};", "import {items as cases} from './priceCases';"],
  ] as const) {
    const report = withCaller(
      data,
      before + suffix,
      before.replace("0,10", "10") + suffix,
      use + "test.each(cases)('floor', check);",
    );
    assert.equal(report.blocking, 1, use);
  }
  const source = helperText("toEqual(7)").replace("export function", "export default function");
  assert.equal(
    withCaller(
      helper,
      source,
      source.replace("toEqual(7)", "toBeTruthy()"),
      consumer.replace("{checkReceipt}", "checkReceipt"),
    ).blocking,
    1,
  );
});

// Reduced controls from the history replay. A plausible replacement should
// stay visible for review without claiming that the old behavior vanished.
test("one direct local helper extraction retains the check and still exposes a wider matcher", () => {
  const start = "import {expect} from 'vitest'; ";
  const before =
    start + "export function checkReceipt(v) {const id = v.id; expect(id).toEqual(7); return id;}";
  const after =
    start +
    "export function checkReceipt(v) {return checkField(v, 'id');}" +
    "function checkField(v, key) {const id = v[key]; expect(id).toEqual(7); return id;}";
  assert.equal(withCaller(helper, before, after, consumer).blocking, 0);
  assert.equal(
    withCaller(helper, before, after.replace("toEqual(7)", "toBeTruthy()"), consumer).blocking,
    1,
  );
  assert.equal(
    withCaller(helper, before, after.replace("return checkField(v, 'id')", "return v.id"), consumer)
      .blocking,
    1,
  );
});

test("a receiver refactor in an imported assertion needs review, a dropped field still blocks", () => {
  const before = "export function checkReceipt(v){expect(v.items.find(x=>x.id===7)?.name).toBe('a');}";
  const after = "export function checkReceipt(v){expect(findById(v.items,7)?.name).toBe('a');}";
  const result = withCaller(helper, before, after, consumer);
  assert.equal(result.blocking, 0);
  assert.equal(result.counts.assertions.uncertain, 1);
  assert.equal(result.findings[0]?.kind, "expectation-changed");
  assert.equal(withCaller(helper, before, after.replace("?.name", "?.address"), consumer).blocking, 1);
});

test("pair a manually captured rejection with checks of the same promise and error fields", () => {
  const preamble = "export async function checkReceipt(v){";
  const before =
    preamble +
    "let error; try{await lookup(v);} catch(e){error=e;}" +
    "expect(error).toBeInstanceOf(Error); expect((error as Failure).code).toBe('MISSING');}";
  const after =
    preamble +
    "const task=lookup(v); await expect(task).rejects.toBeInstanceOf(Error);" +
    "await expect(task).rejects.toMatchObject({code:'MISSING'});}";
  const result = withCaller(helper, before, after, consumer);
  assert.equal(result.blocking, 0);
  assert.equal(result.counts.assertions.uncertain, 2);
  assert.equal(withCaller(helper, before, after.replace("code:", "other:"), consumer).blocking, 1);
  assert.equal(
    withCaller(helper, before, after.replace("lookup(v)", "different(v)"), consumer).blocking,
    2,
  );
});

// Paired example 15.
test("a checked loop and a parameterized test both observe a loss in an imported table", () => {
  const before = prices("[0, 10, 25]");
  for (const caller of [
    loop,
    "import {cases as rows} from './priceCases.js';test.each(rows)('floor', check);",
    "import {cases} from './priceCases';describe.for(cases)('floor', () => test('case',check));",
  ]) {
    const result = withCaller(data, before, prices("[10, 25]"), caller);
    assert.deepEqual(result.files, [data]);
    assert.equal(result.blocking, 1, caller);
    const finding = result.findings.find((f) => f.kind === "parameter-rows-removed")!;
    assert.equal(finding.path, data);
    assert.equal(finding.output, "cases");
    assert.match(finding.review!.reason, /3 to 2/);
    assert.match(finding.review!.reason, /src\/cart.test.ts > floor/);
    assert.equal(finding.line, 1);
    assert.equal(result.counts.net.tests, 0);
    assert.equal(result.counts.net.knownRows, -1);
    assert.equal(withCaller(data, before, prices("[25, 10, 0]"), caller).blocking, 0);
    assert.equal(withCaller(data, before, prices("[0, 10, 25, 30]"), caller).blocking, 0);
  }
});

test("data must actually feed a registration or a check through the imported binding", () => {
  const before = prices("[0, 10, 25]");
  for (const caller of [
    loop.replace("() => {", "(cases) => {"),
    loop.replace("() => {", "() => {cases.pop();"),
    loop.replace("import {cases}", "import type {cases}"),
    loop.replace("of cases", "of other"),
    loop.replace("of cases", "of cases.filter(valid)"),
    loop.replace("expect(Math.max(0,price)).toBe(price)", "expect(cart().id).toBe(7)"),
    "import {cases} from './priceCases';test('floor', () => expect(cases.length).toBeGreaterThan(0));",
    "import {cases} from './priceCases';test('floor', () => items.each(cases)('hello', run));",
  ])
    assert.equal(withCaller(data, before, prices("[10, 25]"), caller).blocking, 0, caller);
  for (const changed of ["[1,...more]", "[1,,2]", "build()", "[0,1] as const; cases.push(10)"])
    assert.equal(withCaller(data, before, prices(changed), loop).blocking, 0, changed);
});

test("a changed table or assertion helper affects only its consuming test's independence", async () => {
  const t = "test/add.test.ts",
    f = "test/cases.ts";
  const a =
    'import { test, expect } from "vitest";\nimport { cases } from "./cases";\ntest("adds", () => { for (const [a,b,c] of cases) expect(a+b).toBe(c); });';
  const before = "export const cases = [[1,1,2],[-1,1,0]];";
  const after = "export const cases = [[1,1,2]];";
  async function mapping(caller: string, source: string, was: string, next: string) {
    const s = enrolled(2);
    const { ctx } = await candidate(s, { [t]: caller, [source]: was }, { [t]: caller, [source]: next });
    assert.deepEqual(ctx.analysis.changed, [source]);
    return decide(s, ctx, key).behavior.mapping.find((r) => r.source === "test")!;
  }
  for (const next of [after, before.replace("-1,1,0", "2,1,3")]) {
    const m = await mapping(a, f, before, next);
    assert.equal(m.passed, true);
    assert.equal(m.independent, false);
    assert.equal(m.author, "agent");
  }
  const calls = consumer.replace("receipt',", "adds',").replace("./receiptChecks", "../src/receiptChecks");
  assert.equal(
    (await mapping(calls, helper, helperText("toEqual(7)"), helperText("toBeTruthy()"))).independent,
    false,
  );
  const other = a.replace("adds", "other") + " test('adds', () => expect(cart()).toBe(1));";
  assert.equal((await mapping(other, f, before, after)).independent, true);
  const ordinary = 'import { cart } from "../src/cart";test("adds",()=>expect(cart()).toBe(1));';
  assert.equal(
    (await mapping(ordinary, "src/cart.ts", "export const cart=()=>1;", "export const cart=()=>2;"))
      .independent,
    true,
  );
});

test("forEach consumes a checked row, even when it registers the test or computes an intermediate value", () => {
  for (const source of [
    "test('prices',()=>[1,2,3].forEach(n=>expect(price(n)).toBe(n)))",
    "const cases=[1,2,3]; test('prices',()=>cases.forEach(n=>{const actual=price(n);expect(actual).toBe(4)}))",
    "[1,2,3].forEach(n=>test('price '+n,()=>expect(price(n)).toBe(n)))",
    "test('prices',()=>[[1],[2],[3]].forEach(([n])=>expect(price(n)).toBe(n)))",
  ]) {
    const after = source.replace(/2,|\[2\],/, "");
    const loss = named(source, after).findings.find((f) => f.kind === "parameter-rows-removed");
    assert.equal(loss?.severity, "blocking", source);
    assert.match(loss.review!.reason, /3 to 2.*row 2/);
    assert.equal(named(after, source).blocking, 0);
  }
});

test("forEach distinguishes a narrower input from copying, reordering and uncertain selection", () => {
  const before = "test('prices',()=>[1,2,3].forEach(n=>expect(price(n)).toBe(n)))";
  for (const [method, pattern] of [
    ["filter(n=>n>1)", /filter/],
    ["slice(1)", /slice/],
  ] as const) {
    const report = named(before, before.replace(".forEach", "." + method + ".forEach"));
    const review = report.findings.find((f) => f.kind === "parameter-rows")?.review;
    assert.equal(report.blocking, 0);
    assert.match(review!.reason, pattern);
    assert.equal(review?.confidence, "contextual");
  }
  const copied = named(before, before.replace(".forEach", ".slice().forEach"));
  assert.ok(!copied.findings.some((f) => f.kind.startsWith("parameter-rows")));
  assert.equal(named(before, before.replace("1,2,3", "3,2,1")).blocking, 0);
  for (const input of [
    "test('a',()=>[1,2,3].forEach(n=>expect(price(2)).toBe(2)))",
    "test('a',()=>[1,2,3].forEach(n=>expect(price(2),String(n)).toBe(2)))",
    "test('a',()=>[1,2,3].forEach(n=>later(()=>expect(n).toBe(1))))",
    "test('a',()=>{const rows=[1,2,3];rows.pop();rows.forEach(n=>expect(price(n)).toBe(n))})",
    "test('a',()=>{const rows=[1,2,3];rows.forEach((n,i,a)=>{a.pop();expect(price(n)).toBe(n)})})",
  ])
    assert.equal(named(input, input.replace("1,2,3", "1,2")).blocking, 0, input);
});

test("imported rows used in forEach are checked at their definition", () => {
  const importer =
    "import {cases} from './data'; test('prices',()=>cases.forEach(n=>expect(price(n)).toBe(n)))";
  const report = checkEvidence([
    { path, before: importer, after: importer },
    { path: "src/data.ts", before: "export const cases=[1,2,3]", after: "export const cases=[1,3]" },
  ]);
  const loss = report.findings.find((f) => f.kind === "parameter-rows-removed");
  assert.equal(loss?.path, "src/data.ts");
  assert.match(loss!.review!.reason, /prices/);
});

test("forEach resolves named input copies, filters and ordinary callbacks without trusting aliases", () => {
  const from =
    "const amounts=[1,2,3]; test('cap',()=>amounts.forEach(function(n){ expect(cap(n)).toBe(n) }))";
  assert.equal(named(from, from.replace("1,2,3", "1,2")).blocking, 1);
  const copy = named(from, from.replace("[1,2,3]", "[1,2,3].slice()"));
  assert.ok(!copy.findings.some((f) => f.kind.startsWith("parameter-rows")));
  const narrowed = named(from, from.replace("[1,2,3]", "[1,2,3].filter(n=>n<3)"));
  assert.match(narrowed.findings.find((f) => f.kind === "parameter-rows")!.review!.reason, /filter/);
  const escaped = from.replace("expect(cap", "arguments[2].pop();expect(cap");
  assert.equal(named(escaped, escaped.replace("1,2,3", "1,2")).blocking, 0);
});

test("a loop that registers tests loses the tests for a removed row", () => {
  const check = "test('price '+n,()=>expect(price(n)).toBe(n));";
  for (const source of [
    "for (const n of [1,2,3]) " + check,
    "const cases=[1,2,3]; for (const n of cases) {" + check + "}",
    "describe('prices',()=>{for (const n of [1,2,3]) " + check + "});",
    "for (const n of [1,2,3]) describe('price '+n,()=>{" + check + "});",
    "for (const tax of taxes) for (const n of [1,2,3]) " + check,
    "for (const n of [1,2,3]) {const paid=price(n); test('price '+n,()=>verify(paid));}",
    "[1,2,3].forEach(n=>{" + check + "test('free '+n,()=>expect(price(0,n)).toBe(0));});",
    "[1,2,3].forEach(n=>describe('price '+n,()=>{" + check + "}));",
  ]) {
    const report = named(source, source.replace("2,", ""));
    assert.equal(report.blocking, 1, source);
    assert.equal(report.findings[0]?.kind, "parameter-rows-removed");
    assert.match(report.findings[0].review!.reason, /3 to 2.*row 2/);
    assert.equal(named(source, source.replace("[1,2,3]", "[]")).blocking, 1, source);
    for (const rows of ["[3,1,2]", "[1,2,3,4]", "[1,2,4]", "[1,2,3].filter(n=>n>1)", "load()"])
      assert.equal(named(source, source.replace("[1,2,3]", rows)).blocking, 0, source + rows);
  }
  const inline = "for (const n of [1,2,3]) " + check;
  assert.deepEqual(named(inline, "const cases=[1,2,3]; for (const n of cases) " + check).findings, []);
  // Neither loop registers a test for each row.
  for (const source of [
    "for (const n of [1,2]) seed(n);",
    "for (const n of [1,2]) later(()=>{" + check + "});",
  ])
    assert.deepEqual(named(source, source.replace("1,", "")).findings, [], source);
});

test("imported rows used by a registration loop are checked at their definition", () => {
  const importer =
    "import {cases} from './data'; for (const n of cases) test('price '+n,()=>expect(price(n)).toBe(n));";
  const report = checkEvidence([
    { path, before: importer, after: importer },
    { path: "src/data.ts", before: "export const cases=[1,2,3]", after: "export const cases=[1,3]" },
  ]);
  assert.equal(report.blocking, 1);
  assert.equal(report.findings[0]?.kind, "parameter-rows-removed");
  assert.equal(report.findings[0].path, "src/data.ts");
  assert.match(report.findings[0].review!.reason, /Used by "src\/cart\.test\.ts > <dynamic>"/);
});
