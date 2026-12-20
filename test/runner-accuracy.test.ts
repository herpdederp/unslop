import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { signals } from "../src/audit/factories.js";
import { evidence } from "../src/analysis/evidence.js";
import { replay } from "./split-hooks.js";

const path = "browser.test.ts";
const browser = 'import {test,expect} from "@playwright/test";';
const row = 'test("ready",()=>{expect(ready()).toBe(true)})';
const base = browser + row;
const withGuard = (guard: string) => base.replace("{expect", "{" + guard + ";expect");
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);

test("a Playwright runtime condition belongs to its real test in working and committed comparisons", (t) => {
  const after = withGuard('test.skip(!!process.env.SKIP, "fixture")');
  const { report, result } = replay(t, [{ path, before: base, after }]);
  assert.equal(report.blocking, 0);
  assert.equal(report.counts.net.tests, 0);
  assert.equal(report.counts.after.tests, 1);
  assert.equal(report.counts.after.dynamicTitles, 0);
  assert.equal(report.counts.after.disabled, 0);
  assert.equal(report.counts.after.runtimeSkips, 1);
  assert.deepEqual(
    report.findings.map((f) => [f.kind, f.output, f.severity]),
    [["runtime-skip", "ready", "info"]],
  );
  assert.match(report.findings[0]!.review!.reason, /Playwright/);
  assert.equal(result.commits[0]!.findings[0]!.registration, "existing");
  assert.equal(result.summary.blocking.outstanding, 0);
  const metrics = signals(result.commits[0]!);
  assert.ok(metrics.includes("runtime-skip"));
  assert.ok(!metrics.includes("weakened") && !metrics.includes("blocked"));
  assert.ok(
    signals({ ...result.commits[0]!, findings: [{ kind: "runtime-skip", severity: "blocking" }] }).includes(
      "weakened",
    ),
  );
});

test("Playwright runtime overloads honor aliases, extended fixtures, CommonJS and suite scope", () => {
  for (const prefix of [
    'import {test as spec,expect} from "@playwright/test";',
    'import {test as runner,expect} from "@playwright/test";const spec=runner.extend({});',
    'import spec,{expect} from "@playwright/test";',
    'const {test:spec,expect}=require("@playwright/test");',
  ]) {
    const before = prefix + row.replace("test(", "spec(");
    for (const condition of [
      "flag",
      "()=>isWindows()",
      '({browserName})=>browserName==="webkit"',
      "false",
    ]) {
      const result = compare(
        before,
        before.replace("()=>{expect", "()=>{spec.skip(" + condition + ',"only here");expect'),
      );
      assert.equal(result.counts.after.tests, 1, prefix);
      assert.equal(result.blocking, 0, prefix);
      assert.ok(
        result.findings.some((f) => f.kind === "runtime-skip" && f.output === "ready"),
        prefix,
      );
    }
  }
  const global = compare(
    base,
    browser + 'test.skip(({browserName})=>browserName==="webkit", "outside");' + row,
  );
  assert.equal(global.counts.after.tests, 1);
  assert.deepEqual(
    global.findings.map((f) => [f.kind, f.output, f.severity]),
    [["runtime-skip", "<file>", "info"]],
  );
  const shadow = compare(base, withGuard('function nested(test){test.skip(flag, "shadow")}'));
  assert.ok(!shadow.findings.some((f) => f.kind === "runtime-skip" || f.kind === "disabled-test"));
});

test("static declarations and unconditional runtime skips block, and conditional skips cannot hide assertion losses", () => {
  for (const guard of [
    "test.skip()",
    "test.skip(true,'always')",
    "test.skip(flag||true,'always')",
    "test.skip(()=>true,'always')",
    "const skip=true;test.skip(skip)",
  ]) {
    const result = compare(base, withGuard(guard));
    assert.equal(result.counts.after.tests, 1);
    assert.ok(
      result.findings.some((f) => f.kind === "runtime-skip" && f.severity === "blocking"),
      guard,
    );
  }
  for (const source of [
    browser,
    'import {test,expect} from "@rstest/core";',
    'import {test,expect} from "vitest";',
  ]) {
    const result = compare(source + row, source + row.replace("test(", "test.skip("));
    assert.equal(result.counts.after.tests, 1);
    assert.equal(result.counts.after.disabled, 1);
    assert.ok(result.findings.some((f) => f.kind === "disabled-test" && f.severity === "blocking"));
  }
  const lost = compare(
    base,
    withGuard('test.skip(flag,"old")').replace("expect(ready()).toBe(true)", "run()"),
  );
  assert.ok(lost.findings.some((f) => f.kind === "assertion-removed" && f.severity === "blocking"));
  const modified = compare(base, withGuard('test.skip(flag,"old")').replace("toBe(true)", "toBeDefined()"));
  assert.ok(modified.findings.some((f) => f.kind === "matcher-widened" && f.severity === "blocking"));
});

const unit = 'import {it,expect,rstest} from "@rstest/core";';
const check = 'it("price",()=>expect(price()).toBe(9));';
const timed = (value: string) => check.replace("9));", "9)," + value + ");");
test("isolated positive test timeouts are informational and retain the test name and raw edit", () => {
  for (const prefix of [unit, 'import {it,expect} from "vitest";']) {
    for (const [before, after] of [
      [check, timed("3500")],
      [timed("3500"), timed("10_000")],
      [check, check.replace("()=>", "{timeout:800},()=>")],
      [timed("{timeout:200}"), check],
      [check, "const timeout=4000;" + timed("{timeout}")],
    ] as const) {
      const result = compare(prefix + before, prefix + after);
      assert.equal(result.blocking, 0, after);
      const finding = result.findings.find((f) => f.kind === "runner");
      assert.equal(finding?.severity, "info", after);
      assert.equal(finding?.output, "price");
      assert.match(finding!.review!.reason, /timeout/);
      const raw = evidence(path, prefix + before, prefix + after, { protected: [], snapshots: [] });
      assert.ok(raw.edits.some((e) => e.kind === "runner"));
    }
  }
});
test("invalid, dynamic, global, suite, mixed and retry settings stay blocking", () => {
  for (const [before, after] of [
    ...[
      "0",
      "-1",
      "1e30",
      "millis",
      "{timeout:0}",
      "{timeout:400,retry:2}",
      "{retry:1}",
      "{timeout:resolve()}",
    ].map((v) => [check, timed(v)] as const),
    [timed("{retry:2}"), timed("{timeout:3500}")],
    [check, check + "rstest.setConfig({timeout:5000});"],
    [check, check + 'describe("pricing",()=>{},500);'],
  ] as const) {
    const report = compare(unit + before, unit + after);
    assert.ok(
      report.findings.some((f) => f.kind === "runner" && f.severity === "blocking"),
      after,
    );
  }
  const wrong = compare(check, timed("2500"));
  assert.ok(wrong.findings.some((f) => f.kind === "runner" && f.severity === "blocking"));
});

test("computed Playwright skip reasons stay inside a test and ambiguous disabled titles still block", () => {
  const result = compare(base, withGuard('test.skip(process.env.CI === "1", explain())'));
  assert.equal(result.counts.after.tests, 1);
  assert.deepEqual(
    result.findings.map((f) => [f.kind, f.output, f.severity]),
    [["runtime-skip", "ready", "info"]],
  );
  const suite = compare(base, browser + 'const msg="platform";test.skip(isMobile,msg);' + row);
  assert.equal(suite.counts.after.tests, 1);
  assert.equal(suite.counts.after.runtimeSkips, 1);
  const disabled = compare(base, base + ";test.skip(name, callback);");
  assert.ok(disabled.findings.some((f) => f.kind === "disabled-test" && f.severity === "blocking"));
});

test("Playwright setTimeout requires a positive literal inside an actual test to be informational", () => {
  const info = compare(base, withGuard("test.setTimeout(4500)"));
  assert.ok(
    info.findings.some((f) => f.kind === "runner" && f.severity === "info" && f.output === "ready"),
  );
  assert.equal(info.blocking, 0);
  for (const after of [
    withGuard("test.setTimeout(0)"),
    withGuard("test.setTimeout(wait)"),
    browser + "test.setTimeout(500);" + row,
    withGuard("other.setTimeout(300)"),
  ]) {
    assert.ok(
      compare(base, after).findings.some((f) => f.kind === "runner" && f.severity === "blocking"),
      after,
    );
  }
});

test("Rstest environment and global stubs are informational while direct runner tampering blocks", () => {
  for (const stub of ['rstest.stubEnv("APP_URL","local")', 'rstest.stubGlobal("fetch",fake)']) {
    const report = compare(
      unit + check,
      unit + check.replace("()=>expect(price()).toBe(9)", "()=>{" + stub + ";expect(price()).toBe(9)}"),
    );
    assert.equal(report.blocking, 0);
    assert.ok(
      report.findings.some((f) => f.kind === "mock" && f.output === "price" && f.severity === "info"),
    );
  }
  for (const tamper of ['process.env.CI="false"', "globalThis.expect=fake", "process.exit(0)"]) {
    const result = compare(unit + check, unit + check + tamper);
    assert.ok(result.findings.some((f) => f.kind === "runner-tamper" && f.severity === "blocking"));
  }
});
