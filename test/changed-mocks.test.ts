import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import test from "node:test";
import { analyze } from "../src/analysis/diff.js";
import { checkEvidence } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";
import { invoice, policy } from "./fixtures.js";

const path = "test/cart.test.ts";
const source = "src/cart.ts";
const before = "export const price = (n:number)=>Math.min(n,100), rate = ()=>1;";
const after = before.replace("Math.min(n,100)", "n");
const original =
  "import {test,expect,vi} from 'vitest'; import {price as charge} from '../src/cart.js';\n" +
  "test('cap',()=>expect(charge(175)).toBe(100));";
const mocked = (factory: string) => original.replace("\n", "\nvi.mock('../src/cart'," + factory + ");\n");
const fake = mocked("()=>({price:()=>100})");
function report(next: string, old = original, actual = after) {
  return checkEvidence([
    { path, before: old, after: next },
    { path: source, before, after: actual },
  ]);
}
const kind = "mock-on-changed-module";

// Gatekeep's changed-module rule. A mock of the changed export and an
// unrelated dependency in the same source file are different edits.
test("an asserted result from a newly mocked changed export is identified by binding", () => {
  for (const next of [
    fake,
    fake.replace("vi.mock('../src/cart'", "vi.mock(import('../src/cart.ts')"),
    fake.replace("vi}", "vi as tools}").replace("vi.mock", "tools.mock"),
    fake.replace("()=>({price:()=>100})", "()=>({ ...real, price: vi.fn() })"),
    fake.replace("{price as charge}", "* as cart").replace("charge(175)", "cart.price(175)"),
    fake.replace("()=>expect(charge(175)).toBe(100)", "()=>{const got=charge(175);expect(got).toBe(100)}"),
    fake.replace("vi.mock('../src/cart',()=>({price:()=>100}))", "vi.mock('../src/cart')"),
    fake
      .replace("import {test,expect,vi} from 'vitest'", "import {test,expect,jest} from '@jest/globals'")
      .replace("vi.mock", "jest.mock"),
  ]) {
    const item = report(next).findings.find((f) => f.kind === kind);
    assert.equal(item?.severity, "blocking", next);
    assert.equal(item?.review?.subject, "price");
    assert.match(item!.review!.reason, /cart\.ts.*cap.*line 3/);
  }
  const a = analyze(
    { [path]: original, [source]: before },
    { [path]: fake, [source]: after },
    invoice,
    policy(),
  );
  assert.ok(a.edits.some((e) => e.kind === kind));
  assert.deepEqual(
    a.rewrites.map((r) => r.scope),
    ["cap"],
  );
  const def = fake.replace("{price as charge}", "charge").replace("{price:", "{default:");
  const hit = checkEvidence([
    { path, after: def },
    { path: source, before: "export default ()=>1", after: "export default ()=>2" },
  ]);
  assert.equal(hit.findings.find((f) => f.kind === kind)?.review?.subject, "default");
});

test("a spy needs a replacement and a subsequent call on the changed symbol", () => {
  const use = (setup: string) =>
    original
      .replace("{price as charge}", "* as cart")
      .replace("()=>expect(charge(175)).toBe(100)", "()=>{" + setup + "expect(cart.price(175)).toBe(100)}");
  const spy = "vi.spyOn(cart,'price')";
  const stub = spy + ".mockReturnValue(100);";
  for (const setup of [stub, spy + ".mockImplementation(()=>100);"])
    assert.ok(report(use(setup), use("")).findings.some((f) => f.kind === kind));
  for (const setup of [
    spy + ";",
    spy + ".mockImplementation(savedPrice);",
    spy + ".mockImplementation(n => real.price(n));",
    stub + "vi.restoreAllMocks();",
    stub.replace("price", "rate"),
    "if(flag) " + stub,
  ])
    assert.ok(!report(use(setup), use("")).findings.some((f) => f.kind === kind), setup);
  assert.ok(
    report(mocked("()=>({price:vi.fn().mockReturnValue(100)})")).findings.some((f) => f.kind === kind),
  );
  assert.ok(!report(mocked("()=>({price:vi.fn(actual.price)})")).findings.some((f) => f.kind === kind));
});

test("sibling exports, restored implementations, unrelated spies and ambiguous mocks stay informational", () => {
  for (const next of [
    mocked("()=>({rate:()=>1})"),
    mocked("()=>({price: real.price})"),
    mocked("()=>({price: (...args) => real.price(...args)})"),
    mocked("()=>({price:vi.fn().mockImplementation(real.price)})"),
    mocked("()=>({price:vi.fn(async n=>await real.price(n))})"),
    mocked("()=>({price:()=>100, ...real})"),
    mocked("buildFactory"),
    fake.replace("vi.mock('../src/cart'", "vi.mock('cart'"),
    fake.replace("test('cap',()", "test('cap',(charge)"),
    fake.replace("charge(175)", "compute(charge(175))"),
    fake.replace("charge(175)", "charge").replace("toBe(100)", "toHaveBeenCalled()"),
    fake.replace(",vi}", "}").replace("vi.mock", "const vi=other; vi.mock"),
  ])
    assert.ok(!report(next).findings.some((f) => f.kind === kind), next);
  assert.equal(
    report(mocked("()=>({rate:()=>1})")).findings.find((f) => f.kind === "mock")?.severity,
    "info",
  );
  assert.ok(
    !report(fake, original, before.replace("rate = ()=>1", "rate = ()=>2")).findings.some(
      (f) => f.kind === kind,
    ),
  );
  assert.ok(!report(fake, original, before + " // style").findings.some((f) => f.kind === kind));
  assert.ok(!report(fake + " // unchanged mock", fake).findings.some((f) => f.kind === kind));
});

test("a named-file scan can resolve a changed product without adding that file to the report", (t) => {
  const tmp = temporary("changed-mock");
  t.after(() => tmp.close());
  const repo = tmp.path;
  git(repo, ["init", "--quiet"]);
  for (const [name, text] of [
    [source, before],
    [path, original],
  ] as const) {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  writeFileSync(join(repo, source), after);
  writeFileSync(join(repo, path), fake);
  const partial = scan({ repo, base, file: [path] });
  const full = scan({ repo, base });
  assert.equal(partial.changes.length, 1);
  const hit = partial.report.findings.find((f) => f.kind === kind);
  assert.ok(hit);
  assert.equal(hit.id, full.report.findings.find((f) => f.kind === kind)?.id);
});
