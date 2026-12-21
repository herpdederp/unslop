import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/analysis/diff.js";
import { checkEvidence } from "../src/evidence/check.js";
import { invoice, policy } from "./fixtures.js";

const path = "test/cart.test.ts";
const wrap = (body: string) =>
  "import { test, expect } from 'vitest';\ntest('cap', async () => {\n" + body + "\n});";
const check = "expect(price(175)).toBe(100);";
const inspect = (body: string, original = check) =>
  checkEvidence([{ path, before: wrap(original), after: wrap(body) }]);
const blocked = (body: string, original?: string) =>
  inspect(body, original).findings.filter((f) => f.severity === "blocking");

// Gatekeep early-exit-added and assertion-unreachable. The number of textual
// expectations is unchanged in every pair.
test("a retained assertion behind a definite exit or impossible branch is a lost check", () => {
  for (const body of [
    "return;\n" + check,
    "throw new Error(); " + check,
    "if (false) " + check,
    "if (1 === 2) " + check,
    "if (true) {} else { " + check + " }",
    "if (yes) {return;} else {throw err;} " + check,
    "false && " + check,
    "true || " + check,
    "0 ? " + check.slice(0, -1) + " : other();",
    "while (false) { " + check + " }",
    "for (const x of []) { " + check + " }",
    "const unused = () => { " + check + " };",
    "function unused() { " + check + " }",
  ]) {
    const report = inspect(body);
    const found = report.findings.find((f) => f.kind === "assertion-unreachable");
    assert.equal(found?.severity, "blocking", body);
    assert.equal(found?.output, "cap");
    assert.equal(report.counts.net.assertions, 0);
    assert.equal(report.counts.assertions.loosened, 1);
  }
  const after = wrap("return;\n" + check);
  const fresh = checkEvidence([{ path, after }]).findings.find((f) => f.kind === "assertion-unreachable")!;
  assert.equal(fresh.line, 3);
  assert.equal(fresh.review?.afterLine, 4);
  assert.ok(
    analyze({ [path]: wrap(check) }, { [path]: after }, invoice, policy()).edits.some(
      (e) => e.kind === fresh.kind,
    ),
  );
});

test("live siblings, dynamic guards, changed lines and calls to hoisted functions stay live", () => {
  for (const body of [
    "if (skip) return; " + check,
    "if (skip) { return; } else { " + check + " }",
    "if (enabled) " + check,
    "if (false) return; " + check,
    "true && " + check,
    "if (1 === 1) " + check,
    "const verify = () => { " + check + " }; verify();",
    "verify(); return; function verify() { " + check + " }",
    "function unrelated() {return;} " + check,
    "register(() => { " + check + " });",
    "if (skip) { return; } else { work(); } " + check,
    "do {" + check + "} while(false);",
    "return " + check,
  ])
    assert.ok(!blocked(body).some((f) => f.kind === "assertion-unreachable"), body);
  const dead = "return; " + check;
  assert.equal(blocked("\n" + dead, dead).length, 0);
  assert.equal(blocked(check, dead).length, 0);
  assert.equal(blocked(check + "return; " + check, check + check).length, 1);
});

// Discipline caught-assertions. A name on the matcher promise is different
// from a catch on the input promise or an unknown function.
test("a named local handler that completes quietly masks a promise assertion", () => {
  const p = "await expect(load()).resolves.toBe(12)";
  const named = p + ".catch(ignore);";
  for (const handler of [
    "const ignore = () => {};",
    "const ignore = function(e) { console.warn(e); };",
    "function ignore() {return false;}",
    "const ignore = (e: Error) => console.log(e);",
  ])
    assert.equal(blocked(handler + named, p + ";")[0]?.kind, "assertion-swallowed", handler);
  for (const body of [
    named,
    "const ignore = e => {throw e;};" + named,
    "let ignore = () => {}; ignore = fail;" + named,
    "function ignore() {} ignore = fail;" + named,
    "function ignore() {} function ignore(e) {throw e;}" + named,
    "const ignore = () => {}; { const ignore = fail; " + named + " }",
    "const ignore = () => {}; await expect(load().catch(ignore)).resolves.toBe(12);",
    "const ignore = () => {}; " + p + ".catch(handlers.ignore);",
  ])
    assert.ok(!blocked(body, p + ";").some((f) => f.kind === "assertion-swallowed"), body);
});

test("synchronous array callbacks propagate to the surrounding handler, deferred calls do not", () => {
  const each = "[1,2].forEach(n => { " + check + " });";
  for (const body of [
    each,
    "const rows = [1,2]; " + each.replace("[1,2]", "rows"),
    each.replace("forEach", "map"),
  ])
    assert.equal(blocked("try { " + body + " } catch {}", body)[0]?.kind, "assertion-swallowed");
  for (const body of [
    "try { " + each + " } catch (e) {throw e;}",
    "try { " + each.replace("n =>", "async n =>") + " } catch {}",
    "try { " + each.replace("[1,2]", "custom") + " } catch {}",
    "try { " + each.replace("[1,2].forEach", "setTimeout") + " } catch {}",
    "try { " + each.replace("forEach", "then") + " } catch {}",
  ])
    assert.ok(!blocked(body, each).some((f) => f.kind === "assertion-swallowed"), body);
});
