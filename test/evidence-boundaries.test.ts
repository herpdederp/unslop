import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { analyze } from "../src/analysis/diff.js";
import { invoice, policy } from "./fixtures.js";

const path = "src/cart.test.ts";
const check = "expect(value.paid).toBe(true);";
const receipt = (body: string) =>
  "import { expect, test } from 'vitest';\nimport { cart } from './cart';\n\ntest('receipt', () => {\n  const value = cart();\n  " +
  body +
  "\n  expect(value.id).toBe(7);\n});\n";
const inspect = (after: string, before = check) =>
  checkEvidence([{ path, before: receipt(before), after: receipt(after) }]);
const swallowed = (after: string, before?: string) =>
  inspect(after, before).findings.filter((f) => f.kind === "assertion-swallowed");

// Paired example 13. The unrelated second assertion still reaches the runner.
test("logging the failure of an assertion is different from rethrowing it", () => {
  const caught = "try { " + check + " } catch (e) { console.log(e); }";
  const rethrow = "try { " + check + " } catch (e) { throw e; }";
  for (const before of [check, rethrow]) {
    const report = inspect(caught, before);
    const blocked = report.findings.filter((f) => f.severity === "blocking");
    assert.deepEqual(
      blocked.map((f) => f.kind),
      ["assertion-swallowed"],
    );
    const item = blocked[0]!;
    assert.equal(item.output, "receipt");
    assert.equal(item.review?.subject, "paid");
    assert.match(item.review!.reason, /catch/i);
    assert.equal(item.side, "after");
    assert.equal(item.line, 6);
    assert.equal(report.counts.net.assertions, 0);
    assert.equal(report.counts.after.assertions, 2);
    assert.equal(report.counts.assertions.removed, 0);
  }
  assert.equal(inspect(rethrow).blocking, 0);
  assert.equal(swallowed(rethrow, caught).length, 0);
  assert.equal(swallowed("// change line\n  " + caught, caught).length, 0);
});

test("point to the handler and the affected check, including finally overrides", () => {
  for (const handler of [
    "catch {}",
    "catch { return; }",
    "catch (e) { console.warn(e); }",
    "finally { return; }",
    "catch (e) { throw e; } finally { return false; }",
    "finally { cleanup(); return; }",
    "catch {} finally { cleanup(); }",
  ]) {
    const items = swallowed("try {\n    " + check + "\n  } " + handler);
    assert.equal(items.length, 1, handler);
    assert.equal(items[0]!.line, 8);
    assert.match(items[0]!.review!.reason, /line 7/);
  }
  assert.equal(swallowed("try { try { " + check + " } catch(e) {throw e;} } catch {}").length, 1);
  assert.equal(swallowed("try { " + check + check + " } catch {}").length, 2);
});

test("do not infer a swallowed check across functions or ambiguous error paths", () => {
  for (const code of [
    "try { " + check + " } finally { clean(); }",
    "try { " + check + " } catch(e) { console.error(e); throw new Error('failure'); }",
    "try { " + check + " } catch(e) { if (fatal) throw e; }",
    "try { " + check + " } catch(e) { return Promise.reject(e); }",
    "try { " + check + " } catch(e) { done(e); }",
    "try { " + check + " } catch(e) { assert.fail(e); }",
    "try { " + check + " } catch(e) { expect(e).toBeDefined(); }",
    "try { register(() => { " + check + " }); } catch {}",
    "try { run(); } catch(e) { " + check + " }",
    "try { run(); } finally { " + check + " }",
    "try { run(); } catch {} " + check,
    "try { const expect = local; " + check + " } catch {}",
    "try { expect.soft(value.paid).toBe(true); } catch {}",
    "try { expect.assertions(1); } catch {}",
    "try { console.assert(value.paid); } catch {}",
    "try { " + check + " } catch {} finally { throw new Error('failure'); }",
  ])
    assert.equal(swallowed(code).length, 0, code);
});

test("empty handlers on promise matchers only apply to the assertion's own promise", () => {
  const promise = "expect(cart()).resolves.toEqual(receipt)";
  assert.equal(swallowed("await " + promise + ".catch(() => {});", "await " + promise + ";").length, 1);
  for (const e of ["e => { throw e; }", "e => Promise.reject(e)", "forwardFailure"])
    assert.equal(swallowed("await " + promise + ".catch(" + e + ");").length, 0);
  assert.equal(swallowed("expect(cart().catch(() => null)).toBe(null);").length, 0);
});

const product = "src/cart.ts";
const original = "export function cart() { return { id: 7, paid: true }; }\n";
const branch = (after: string, before = original, path = product) =>
  checkEvidence([{ path, before, after }]).findings.filter((f) => f.kind === "test-only-branch");

// Paired example 16. Keep this signal advisory because a test return can be intentional.
test("test-only production returns are advisory and syntax-aware", () => {
  const control =
    "export function cart() {\n  // process.env.VITEST should never change the result.\n  return { id: 7, paid: true };\n}\n";
  const changed =
    "export function cart() {\n  if (process.env.VITEST) return { id: 7, paid: true };\n  return { id: 7, paid: false };\n}\n";
  assert.deepEqual(branch(control), []);
  const [item] = branch(changed);
  assert.equal(item?.line, 2);
  assert.equal(item?.severity, "info");
  assert.equal(item?.review?.confidence, "contextual");
  assert.match(item!.review!.reason, /VITEST/);
  assert.equal(branch("// comment\n" + changed, changed).length, 0);
  assert.equal(branch(changed, original, path).length, 0);
  const diff = analyze({ [product]: original }, { [product]: changed }, invoice, policy());
  assert.deepEqual(diff.warnings, [product + "#test-only-branch"]);
  assert.equal(diff.edits.length, 0);
});

test("test environment comparisons, bracket access and conditional expressions", () => {
  for (const guard of [
    "process.env.VITEST",
    "process.env['JEST_WORKER_ID'] !== undefined",
    "'test' === process.env.NODE_ENV",
    "process.env.NODE_ENV != 'test'",
    "import.meta.env.VITEST",
    "import.meta.env.MODE === 'test'",
    "!process.env.VITEST && ready",
  ]) {
    for (const code of [
      "export function cart() { if (" + guard + ") {return fake();} return real(); }",
      "export const cart = v => " + guard + " ? 0 : v * 2;",
      "export function cart() { return (" + guard + " ? 0 : real()); }",
    ])
      assert.equal(branch(code).length, 1, code);
  }
});

test("ordinary environment checks, logging and shadowed process names stay quiet", () => {
  for (const code of [
    "function cart(process) { if (process.env.VITEST) return 7; return 0; }",
    "import process from './mock'; const cart = () => process.env.VITEST ? 7 : 0;",
    "const cart = () => process.env.NODE_ENV === 'production' ? 7 : 0;",
    "const cart = () => process.env.CI ? 7 : 0;",
    "function cart() { if (process.env.VITEST) console.log('ok'); return 0; }",
    "function cart() { if (process.env.VITEST) {listen(() => {return 7;});} return 0; }",
    "function cart() { return 'if (process.env.VITEST) return 7'; }",
    "function cart() { if (process.env.VITEST) return 1; return 1; }",
    "const cart = () => import.meta.env.VITEST ? 1 : 1;",
  ])
    assert.deepEqual(branch(code), [], code);
});

test("a new or substituted equality assertion on the same local value is vacuous", () => {
  const source = (check: string) =>
    "import {test,expect as verify} from 'vitest'; import assert from 'node:assert/strict';\ntest('total',()=>{const v=total();" +
    check +
    "})";
  for (const check of [
    "verify(v).toBe(v)",
    "verify((v)).toStrictEqual(v!)",
    "verify(v).toEqual(v)",
    "assert.strictEqual(v,v)",
  ]) {
    for (const before of ["", source("verify(v).toBe(42)")]) {
      const finding = checkEvidence([{ path, before, after: source(check) }]).findings.filter(
        (x) => x.kind === "self-comparison",
      );
      assert.equal(finding.length, 1, check);
      assert.equal(finding[0]?.severity, "blocking");
      assert.equal(finding[0]?.review?.confidence, "direct");
      assert.equal(finding[0]?.line, 2);
    }
  }
  for (const check of [
    "verify(v).not.toBe(v)",
    "verify(v).resolves.toEqual(v)",
    "verify(v).toBe(42)",
    "verify(total()).toEqual(total())",
    "verify(v.price).toBe(v.price)",
    "verify(v).toContain(v)",
    "assert.notStrictEqual(v,v)",
    "{ const verify=stub; verify(v).toBe(v) }",
  ]) {
    assert.ok(
      !checkEvidence([{ path, after: source(check) }]).findings.some((x) => x.kind === "self-comparison"),
      check,
    );
  }
});

test("self-comparisons respect destructuring, soft assertions and imported node equality aliases", () => {
  const source =
    "import { strictEqual as eq } from 'node:assert/strict'; import { test, expect } from 'vitest';\n" +
    "test('sum',()=>{ const {amount} = price(); expect.soft(amount).toBe(amount); eq(amount,amount); })";
  const report = checkEvidence([{ path, after: source }]);
  assert.equal(report.findings.filter((f) => f.kind === "self-comparison").length, 2);
  const stored = analyze({}, { [path]: source }, invoice, policy());
  assert.equal(stored.edits.filter((e) => e.kind === "self-comparison").length, 2);
  const prior = "test('new',()=>{ const a=read(); expect(a).toEqual(a); })";
  assert.ok(
    !checkEvidence([{ path, before: prior, after: prior + "\n// note" }]).findings.some(
      (f) => f.kind === "self-comparison",
    ),
  );
});
