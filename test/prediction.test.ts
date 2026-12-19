import assert from "node:assert/strict";
import { test } from "node:test";
import { predict } from "../src/audit/prediction.js";

function sample(stratum: string, marked: boolean, total: number, positives: number) {
  return Array.from({ length: total }, (_, i) => ({
    stratum,
    signals: marked ? ["x", "x", "y"] : ["y"],
    positive: i < positives,
  }));
}

test("predict compares landing counts, not occurrences, and returns one row per metric", () => {
  const rows = [...sample("src", true, 100, 20), ...sample("src", false, 200, 10)];
  const results = predict(rows, ["x", "y", "x"], true);
  assert.deepEqual(
    results.map((r) => r.metric),
    ["x", "y"],
  );
  const x = results[0]!;
  assert.deepEqual(x.flagged, { total: 100, positive: 20, rate: 0.2 });
  assert.deepEqual(x.unflagged, { total: 200, positive: 10, rate: 0.05 });
  assert.equal(x.delta, 0.2 - 0.05);
  assert.equal(x.relativeRisk, 4);
  assert.equal(x.precision, 0.2);
  assert.equal(x.recall, 2 / 3);
  assert.ok(x.interval95);
  assert.ok(Math.abs(x.interval95.low - 1.9467170248) < 1e-9);
  assert.ok(Math.abs(x.interval95.high - 8.2189654666) < 1e-9);
  assert.equal(results[1]!.flagged.positive, 30);
  assert.equal(results[1]!.unflagged.rate, null);
  assert.equal(results[1]!.relativeRisk, null);
  assert.equal(results[1]!.recall, 1);
  assert.deepEqual(predict(rows.reverse(), ["x", "y"], true), results);
});

test("partial observation reports linked events without precision or recall", () => {
  const rows = [...sample("src", false, 100, 20), ...sample("src", true, 50, 5)];
  const x = predict(rows, ["x"], false)[0]!;
  assert.equal(x.complete, false);
  assert.equal(x.flagged.rate, 0.1);
  assert.equal(x.relativeRisk, 0.5);
  assert.ok(x.interval95);
  assert.equal(x.adjusted.relativeRisk, 0.5);
  assert.equal(x.precision, null);
  assert.equal(x.recall, null);
});

test("zero risk, no observations and sparse cells do not produce spurious ratios or intervals", () => {
  const compare = (a: number, b: number) =>
    predict([...sample("test", true, 50, a), ...sample("test", false, 50, b)], ["x"], true)[0]!;
  const empty = predict([], ["x"], true)[0]!;
  assert.equal(empty.flagged.rate, null);
  assert.equal(empty.precision, null);
  assert.equal(empty.recall, null);
  assert.equal(empty.delta, null);
  assert.equal(empty.adjusted.status, "insufficient");
  assert.equal(empty.adjusted.flagged.coverage, null);
  assert.equal(compare(0, 0).recall, null);
  assert.equal(compare(0, 10).precision, 0);
  assert.equal(compare(0, 10).relativeRisk, 0);
  assert.equal(compare(10, 0).relativeRisk, null);
  assert.equal(compare(10, 0).adjusted.relativeRisk, null);
  for (const x of [compare(0, 5), compare(1, 10), compare(10, 4), compare(5, 46), compare(50, 50)])
    assert.equal(x.interval95, null);
});

test("matching shared work can remove a raw association with the signal", () => {
  const rows = [
    ...sample("large", true, 80, 40),
    ...sample("small", true, 20, 2),
    ...sample("large", false, 20, 10),
    ...sample("small", false, 60, 6),
    ...sample("unmatched", false, 20, 1),
  ];
  const result = predict(rows, ["x"], true)[0]!;
  assert.equal(result.relativeRisk, 0.42 / 0.17);
  const adj = result.adjusted;
  assert.equal(adj.status, "adjusted");
  assert.equal(adj.strata, 2);
  assert.deepEqual(adj.flagged, { total: 100, comparable: 100, coverage: 1, rate: 0.3 });
  assert.deepEqual(adj.unflagged, { total: 100, comparable: 80, coverage: 0.8, rate: 0.3 });
  assert.equal(adj.relativeRisk, 1);
  assert.equal(adj.delta, 0);
});

test("changing work with no overlap leaves only the descriptive raw comparison", () => {
  const rows = [...sample("tests", true, 50, 10), ...sample("docs", false, 50, 5)];
  const result = predict(rows, ["x"], false)[0]!;
  assert.equal(result.relativeRisk, 2);
  assert.equal(result.adjusted.status, "incomparable");
  assert.equal(result.adjusted.flagged.rate, null);
  assert.equal(result.adjusted.relativeRisk, null);
  assert.equal(result.adjusted.delta, null);
});
