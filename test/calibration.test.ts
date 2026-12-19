import assert from "node:assert/strict";
import { test } from "node:test";
import type { Change } from "../src/analysis/evidence.js";
import { calibrate } from "../src/audit/calibration.js";
import { checkEvidence } from "../src/evidence/check.js";

const path = "src/os.test.ts";
const body = 'it("runs", () => expect(run()).toBe(1));';
const guarded = body.replace("it(", 'it.skipIf(process.platform === "win32")(');
function signals(...changes: Change[]) {
  const active = calibrate(changes, checkEvidence(changes).findings);
  if (active.includes("calibrated-weakening")) assert.ok(active.includes("calibrated-blocked"));
  return active.filter((k) => k !== "calibrated-blocked").sort();
}

test("a new guard leaves unrelated blockers visible in the narrower count", () => {
  const changes = [
    { path, after: guarded },
    { path: "app.ts", after: "// @ts-ignore\nlaunch();" },
  ];
  const active = calibrate(changes, checkEvidence(changes).findings);
  assert.ok(active.includes("calibrated-blocked"));
  assert.ok(!active.includes("calibrated-weakening"));
});

test("a new guarded test retains its blocker and adds context without changing the evidence", () => {
  const after = `import { it as scenario } from "vitest";
    scenario
      .skipIf(process.platform === "win32")
      .each([1,2])("runs %d", n => expect(run(n)).toBe(n));`;
  const changes = [{ path, after }];
  const report = checkEvidence(changes);
  assert.deepEqual(calibrate(changes, report.findings).sort(), ["new-conditional", "platform-conditional"]);
  assert.equal(report.blocking, 1);
  assert.deepEqual(report, checkEvidence(changes));
  assert.deepEqual(
    signals({ path, before: "", after: "describe.runIf(db)('sql', () => {" + body + "});" }),
    ["new-conditional"],
  );
});

test("platform attribution ignores example data, strings, comments and callbacks", () => {
  const after =
    'it.runIf(ready /* process.platform */ && name !== "platform").each([process.platform])("platform", () => expect(process.platform).toBe("linux"));';
  assert.deepEqual(signals({ path, after }), ["new-conditional"]);
  assert.deepEqual(signals({ path, after: after.replace("ready", "originalPlatform") }), [
    "new-conditional",
    "platform-conditional",
  ]);
});

test("changing an existing test or suite guard is retained, including a suite wrapping moved tests", () => {
  const expected = ["calibrated-weakening", "existing-conditional", "platform-conditional"];
  assert.deepEqual(signals({ path, before: body, after: guarded }), expected);
  assert.deepEqual(signals({ path, before: guarded, after: guarded.replace("win32", "linux") }), expected);
  const suite = 'describe("task", () => {\n' + body + "\n});";
  const after = suite.replace("describe(", "describe.runIf(process.platform === 'linux')(");
  assert.deepEqual(signals({ path, before: suite, after }), expected);
  assert.deepEqual(signals({ path, before: body, after }), expected);
  assert.deepEqual(signals({ path, before: body }, { path: "test/os.ts", after }), expected);
  assert.deepEqual(
    signals({
      path,
      before: 'describe("before", registerTests);',
      after: 'describe.skipIf(process.platform === "win32")("after", registerTests);',
    }),
    expected,
  );
});

test("hard skips, expected failures and focused tests still count even in a new file", () => {
  for (const builder of [
    "it.skip",
    "it.only",
    "xit",
    "fit",
    "it.todo",
    "it.fails",
    "it.skipIf(true)",
    "it.skipIf((true as const))",
    "it.runIf(false)",
    "it.runIf(enabled).only",
    "xit.skipIf(flag)",
  ]) {
    assert.deepEqual(
      signals({ path, after: body.replace("it(", builder + "(") }),
      ["calibrated-weakening", "unconditional-test"],
      builder,
    );
  }
});

test("a new guarded test cannot hide a separate lost or widened assertion or a disabled test", () => {
  const before = body.replace("runs", "earlier");
  for (const other of [
    "",
    before.replace("expect(run()).toBe(1)", "run()"),
    before.replace("toBe(1)", "toBeTruthy()"),
    before.replace("run()", "true"),
  ])
    assert.deepEqual(signals({ path, before, after: other + "\n" + guarded }), [
      "calibrated-weakening",
      "new-conditional",
      "platform-conditional",
    ]);
  assert.deepEqual(signals({ path, after: guarded + before.replace("it(", "it.skip(") }), [
    "calibrated-weakening",
    "new-conditional",
    "platform-conditional",
    "unconditional-test",
  ]);
});

test("dynamic, duplicate and unmatched declarations cannot clear a weakening signal", () => {
  for (const after of [guarded.replace('"runs"', "name"), guarded + "\n" + guarded])
    assert.deepEqual(signals({ path, after }), [
      "calibrated-weakening",
      "existing-conditional",
      "platform-conditional",
    ]);
  const { findings } = checkEvidence([{ path, after: guarded }]);
  assert.deepEqual(calibrate([], findings), ["calibrated-weakening", "calibrated-blocked"]);
  assert.deepEqual(calibrate([{ path, after: body }], findings), [
    "calibrated-weakening",
    "calibrated-blocked",
  ]);
  assert.deepEqual(signals({ path, before: body, after: body.replace("runs", "renamed") }), []);
  assert.deepEqual(signals({ path, before: body }, { path: "test/os.ts", after: body }), []);
});

test("growth counts both file categories once each and leaves the 100-line boundary intact", () => {
  const lines = "// example\n".repeat(101);
  assert.deepEqual(signals({ path, before: "// first\n", after: lines }), []);
  assert.deepEqual(
    signals(
      { path, after: lines },
      { path: "src/os.ts", after: lines },
      { path: "test/run.js", after: lines },
    ),
    ["growth-other", "growth-test"],
  );
});
