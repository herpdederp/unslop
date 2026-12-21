import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { audit } from "../src/audit/report.js";
import { revisionWindow } from "../src/audit/history.js";
import { checkEvidence } from "../src/evidence/check.js";
import { effectiveProfile, loadProfile } from "../src/evidence/profile.js";
import { scan } from "../src/evidence/scan.js";
import { temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const path = "load.ts";
const caught = (body: string) => "function load(){try {read()} catch(e) {" + body + "}}";
function silent(after: string, reporters: string[] = [], before = "") {
  const report = checkEvidence([{ path, before, after }], [], false, [], { reporters });
  assert.equal(report.blocking, 0);
  return report.findings.filter((f) => f.kind === "silent-catch");
}

test("empty and commented catches and no-op promise rejections are advisory per occurrence", () => {
  for (const code of [
    "try{work()}catch{}",
    caught("/* deliberate */"),
    caught("void e;"),
    "load().catch(() => {});",
    "load().catch(() => undefined);",
    "load().catch(async (reason) => { void reason; return; });",
    "load().catch(function (err) { return undefined; });",
    "load()['catch'](() => void 0);",
  ]) {
    const result = silent(code);
    assert.equal(result.length, 1, code);
    assert.equal(result[0]?.severity, "info");
    assert.equal(result[0]?.line, 1);
    assert.equal(silent(code + "\n" + code, [], code).length, 1);
    assert.equal(silent(code + "\n", [], code).length, 0);
  }
});

test("rejection handler identity and location are independent of a multiline promise chain", () => {
  const prior = "load()\n  .then(parse)\n  .catch(() => undefined);";
  assert.equal(silent(prior)[0]?.line, 3);
  assert.equal(silent(prior.replace("load()", "read()"), [], prior).length, 0);
});

test("promise recovery, actual side effects and bound undefined are not no-ops", () => {
  for (const code of [
    "work().catch(() => fallback());",
    "work().catch(e => {console.error(e);return undefined})",
    "work().catch(e => void report(e))",
    "work().catch(e => {throw e})",
    "work().catch(() => false)",
    "work().catch((undefined) => undefined)",
    "work().catch(function() {const undefined = 2; return undefined})",
    "work().catch(recover)",
    "work().finally(() => {})",
  ])
    assert.equal(silent(code).length, 0, code);
});

test("explicit failure states and failure results handle catches without a report call", () => {
  for (const body of [
    "setError(e)",
    "setFailed(true)",
    "ui.showError(e)",
    "this.error = e",
    "setState({status:'failed', message: String(e)})",
    "setState({error:e})",
    "return {error:e}",
    "view.state = 'error'",
    "return unavailable('offline')",
    "return Result.err(e)",
    "return {ok:false, error:e} as const",
    "return {kind:'failure'}",
    "return e",
    "throw e",
    "logger.warn(e)",
  ])
    assert.equal(silent(caught(body)).length, 0, body);
  for (const body of [
    "setError(null)",
    "setError(0)",
    "setState({error: undefined})",
    "return {error:e,ok:true}",
    "setFailed(false)",
    "setState({status:'ready'})",
    "return {ok:true}",
    "return cached()",
    "return 'unknown'",
    "return 0",
    "const callback = () => logger.warn(e)",
    "function retry(){throw new Error()}",
    "clearError(e)",
    "reportFault(e)",
  ])
    assert.equal(silent(caught(body)).length, 1, body);
});

test("reporter names are exact, opt-in and shared by local scans and historical replay", (t) => {
  const reporters = ["reportFault"];
  for (const code of ["reportFault(e)", "monitor.reportFault(e)"]) {
    assert.equal(silent(caught(code)).length, 1);
    assert.equal(silent(caught(code), reporters).length, 0);
  }
  for (const code of ["reportFaultLater(e)", "const f = () => reportFault(e)", "ReportFault(e)"])
    assert.equal(silent(caught(code), reporters).length, 1);
  const { repo, base } = reviewRepository(t, [
    ["start", { [path]: "" }],
    ["drop", { [path]: caught("") }],
    ["report", { [path]: caught("reportFault(e)") }],
  ]);
  const tmp = temporary("reporter-profile");
  t.after(() => tmp.close());
  const profile = join(tmp.path, "profile.json");
  writeFileSync(profile, JSON.stringify({ version: 1, protect: [], reporters }));
  const rules = loadProfile(repo, profile);
  assert.notEqual(rules.profileDigest, effectiveProfile().profileDigest);
  assert.deepEqual(rules, effectiveProfile([], [], { reporters: reporters.concat(reporters) }));
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const history = audit(repo, tip, window, [], undefined, rules);
  const plain = audit(repo, tip, window);
  assert.notEqual(history.ruleset, plain.ruleset);
  assert.equal(history.summary.byKind["silent-catch"]?.resolved, 1);
  assert.equal(history.summary.byKind["silent-catch"]?.introduced, 1);
  assert.equal(plain.summary.byKind["silent-catch"]?.outstanding, 1);
  writeFileSync(join(repo, path), caught("reportFault(e)"));
  const working = scan({ repo, base, profile, file: [path] }).report;
  assert.equal(working.findings.length, 0);
  assert.equal(working.profileDigest, history.profileDigest);
  assert.equal(scan({ repo, base, file: [path] }).report.findings.length, 1);
  for (const invalid of [
    { reporters: [".*"] },
    { reporters: [""] },
    { policyCleanup: { subjects: ["*"] } },
    { policyCleanup: { lables: ["typo"] } },
  ]) {
    writeFileSync(profile, JSON.stringify({ version: 1, protect: [], ...invalid }));
    assert.throws(() => loadProfile(repo, profile), /invalid-profile/);
  }
});
