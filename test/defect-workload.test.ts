import { test } from "node:test";
import assert from "node:assert/strict";
import { exposure, workload } from "../src/defect-model/workload/effort.js";
import type { Prediction } from "../src/defect-model/evaluate.js";

function change(commit: string, lines: number, positive: boolean, score: number, repo = "a/r"): Prediction {
  return {
    repo,
    commit,
    time: 1,
    positive,
    product: positive,
    clipped: false,
    code: true,
    cohort: "overflow",
    incomplete: false,
    scores: { lines, intent: score, intentChars: lines },
  };
}
const methods = ["intent", "intentChars"];
test("work through a case includes that whole PR and compares the same case in both queues", () => {
  const rows = [change("a", 80, false, 1), change("b", 10, true, 2), change("c", 10, true, 2)];
  const a = exposure(rows, "intent", "lines"),
    b = exposure(rows, "intentChars", "lines");
  assert.deepEqual(
    [...a.values],
    [
      ["b", 0.1],
      ["c", 0.2],
    ],
  );
  assert.deepEqual(
    [...b.values],
    [
      ["b", 0.9],
      ["c", 1],
    ],
  );
  assert.equal(exposure(rows, "intent", "visits").values.get("b"), 1 / 3);
  assert.equal(exposure(rows, "intent", "half").values.get("b"), (1 / 3 + 0.1) / 2);
  const result = workload(rows, "lines", false, methods);
  assert.equal(result.methods.intentChars!.saved!.difference, 0.8);
  assert.equal(result.methods.intentChars!.saved!.low, null);
  assert.equal(result.methods.intentChars!.leaveOut, null);
});
test("case-weighted effort handles empty text, zero-case groups and project boundaries", () => {
  const rows = [
    change("a", 80, false, 1),
    change("b", 20, true, 3),
    change("c", 0, true, 3, "b/r"),
    change("d", 10, false, 0, "c/r"),
  ];
  const report = workload(rows, "lines", false, methods);
  assert.equal(report.cases, 2);
  assert.equal(report.methods.intentChars!.saved!.difference, 0.4);
  assert.deepEqual(report.methods.intentChars!.leaveOut, [0, 0.8]);
  assert.equal(report.methods.intentChars!.byProject!.blocks, 2);
  assert.equal(report.methods.intent!.mean, 0.1);
  rows[1]!.time = 86400000 * 8;
  assert.equal(workload(rows, "lines", true, methods).methods.intentChars!.saved!.difference, 0);
  assert.throws(() => workload([...rows, rows[0]!], "lines", false, methods), /Repeated commit/);
  assert.throws(() => exposure(rows, "invalid", "lines"), /Invalid ranking/);
  assert.throws(() => exposure([change("f", -1, false, 0)], "intent", "lines"), /invalid line count/);
});
test("the cost cap is the project's nearest-rank 95th percentile", () => {
  const rows = Array.from({ length: 20 }, (_, i) => change(String(i), i === 19 ? 2000 : 1, i === 0, -i));
  assert.equal(exposure(rows, "intent", "winsorized").values.get("0"), 1 / 20);
  assert.equal(exposure(rows, "intent", "lines").values.get("0"), 1 / 2019);
});
