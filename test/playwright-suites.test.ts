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

test("an unchanged suite modifier cannot conceal newly affected tests", () => {
  for (const title of ["", '"same",']) {
    const group = (body: string, modifier = "") =>
      "test.describe" + modifier + "(" + title + "()=>{" + body + "});";
    for (const modifier of [".skip", ".fixme", ".only"]) {
      const old = group(row("a"), modifier);
      const live = group(row("b") + row("c"));
      const before = browser + old + live;
      for (const after of [
        group(row("a") + row("b") + row("c"), modifier),
        group(row("a")) + group(row("b") + row("c"), modifier),
        group(row("b"), modifier) + group(row("a") + row("c")),
      ]) {
        const changed = compare(before, browser + after);
        assert.deepEqual(
          changed.findings.filter((f) => f.severity === "blocking").map((f) => f.kind),
          ["disabled-test"],
          after,
        );
      }
      assert.equal(compare(before, browser + live + old).blocking, 0);
      assert.equal(compare(before, browser + group(row("a")) + live).blocking, 0);
    }
  }
});

test("focused tests moving to an existing skipped suite lose coverage even when both guards stay", () => {
  for (const title of ["", '"cart",']) {
    const group = (modifier: string, tests: string) =>
      "test.describe" + modifier + "(" + title + "()=>{" + tests + "});";
    for (const skip of [".skip", ".fixme"]) {
      const only = group(".only", row("a") + row("b"));
      const disabled = group(skip, row("c"));
      const before = browser + only + disabled;
      const after = browser + group(".only", row("a")) + group(skip, row("b") + row("c"));
      const result = compare(before, after);
      assert.deepEqual(
        result.findings.filter((f) => f.severity === "blocking").map((f) => f.kind),
        ["disabled-test"],
      );
      assert.equal(result.counts.after.disabled, 2);
      assert.equal(result.counts.after.focused, 1);
      assert.equal(compare(after, before).blocking, 0);
      assert.equal(compare(before, browser + disabled + only).blocking, 0);
    }
  }
});

test("leaving a still focused suite blocks once, removing focus from the suite is safe", () => {
  const group = (modifier: string, tests: string) => "test.describe" + modifier + "(()=>{" + tests + "});";
  const before = browser + group(".only", row("a") + row("b") + row("c")) + group("", row("d"));
  const after = browser + group(".only", row("a")) + group("", row("b") + row("c") + row("d"));
  assert.equal(compare(before, after).blocking, 1);
  assert.equal(compare(before, after.replace(".only", "")).blocking, 0);
});

test("renaming a live test in a serial or parallel suite preserves its assertions", () => {
  for (const mode of ["serial", "parallel"]) {
    const before = suite("test.describe." + mode);
    const renamed = compare(before, before.replace('"adds"', '"adds one"'));
    assert.deepEqual(
      renamed.findings.map((f) => f.kind),
      ["test-renamed"],
    );
    assert.equal(renamed.blocking, 0);
    assert.equal(compare(before, before.replace(row("adds"), "")).blocking > 0, true);
  }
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
