import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { testsIn } from "../src/analysis/syntax.js";

const path = "cart.spec.ts";
const browser = 'import {test,expect} from "@playwright/test";';
const row = (title: string) =>
  "test(" + JSON.stringify(title) + ',async({page})=>{await expect(page).toHaveTitle("Cart")});';
const suite = (call: string, title = '"cart",') =>
  browser + call + "(" + title + "()=>{" + row("adds") + row("removes") + "});";
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);
const summary = (report: ReturnType<typeof compare>) =>
  report.findings.map((f) => [f.kind, f.output, f.severity]);

test("switching off or focusing a Playwright suite blocks once and counts its tests", () => {
  for (const base of ["test.describe", "test.describe.serial", "test.describe.parallel"])
    for (const [modifier, count] of [
      [".skip", "disabled"],
      [".fixme", "disabled"],
      [".only", "focused"],
    ] as const) {
      if (modifier !== ".only" && base !== "test.describe") continue;
      const report = compare(suite(base), suite(base + modifier));
      assert.deepEqual(summary(report), [["disabled-test", "cart", "blocking"]], base + modifier);
      assert.equal(report.counts.after.tests, 2);
      assert.equal(report.counts.after[count], 2);
      assert.equal(compare(suite(base + modifier), suite(base)).blocking, 0);
    }
});

test("an untitled Playwright suite has a stable scope", () => {
  const before = suite("test.describe", "");
  assert.equal(testsIn(path, before).uncertain, false);
  const report = compare(before, suite("test.describe.skip", ""));
  assert.deepEqual(summary(report), [["disabled-test", "<untitled suite>", "blocking"]]);
  assert.equal(report.counts.after.dynamicTitles, 0);
});

test("ordinary suites and configuration keep their tests active", () => {
  const before = suite("test.describe");
  assert.deepEqual(testsIn(path, before).tests, [path + " > cart > adds", path + " > cart > removes"]);
  assert.deepEqual(testsIn(path, before).inactive, []);
  assert.equal(compare(before, before + 'test.describe("more",()=>{' + row("clears") + "});").blocking, 0);
  const configured = compare(
    before,
    before.replace(browser, browser + 'test.describe.configure({mode:"serial"});'),
  );
  assert.equal(configured.counts.after.tests, 2);
  assert.ok(!configured.findings.some((f) => f.kind === "disabled-test"));
  const renamed = compare(before, before.replace('"adds"', '"adds an item"'));
  assert.deepEqual(
    summary(renamed).map(([kind]) => kind),
    ["test-renamed"],
  );
  const lost = compare(before, before.replace(row("removes"), ""));
  assert.ok(lost.findings.some((f) => f.kind === "test-deletion" && f.severity === "blocking"));
});

test("fixme declarations and unconditional annotations block, and conditions stay informational", () => {
  const before = browser + row("adds");
  assert.deepEqual(summary(compare(before, before.replace("test(", "test.fixme("))), [
    ["disabled-test", "adds", "blocking"],
  ]);
  const inside = (call: string) => compare(before, before.replace("{await", "{" + call + ";await"));
  assert.ok(summary(inside("test.fixme()")).some(([k, , s]) => k === "runtime-skip" && s === "blocking"));
  const conditional = inside('test.fixme(isMobile(),"layout")');
  assert.equal(conditional.blocking, 0);
  assert.equal(conditional.counts.after.runtimeSkips, 1);
});
