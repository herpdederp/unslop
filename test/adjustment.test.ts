import assert from "node:assert/strict";
import { test } from "node:test";
import { adjustRates } from "../src/audit/adjustment.js";
import type { Sample } from "../src/audit/drift.js";

function sample(time: number, stratum: string, n: number, hits = 0): Sample[] {
  return Array.from({ length: n }, (_, i) => ({ time, stratum, signals: i < hits ? ["x", "x"] : [] }));
}

test("a fixed split counts each signal once and includes all simultaneous landings on the split", () => {
  const rows = [...sample(1, "src", 30, 24), ...sample(2, "src", 30, 6)].reverse();
  const result = adjustRates(rows, ["x", "x", "y"], 2);
  assert.equal(result.status, "adjusted");
  assert.equal(result.strata, 1);
  assert.deepEqual(result.baseline, { total: 30, comparable: 30, coverage: 1 });
  assert.deepEqual(result.recent, result.baseline);
  const delta = 0.2 - 0.8;
  assert.deepEqual(result.rates.x, {
    rawBaseline: 0.8,
    rawRecent: 0.2,
    rawDelta: delta,
    baseline: 0.8,
    recent: 0.2,
    delta,
  });
  assert.deepEqual(Object.values(result.rates.y!), [0, 0, 0, 0, 0, 0]);
  assert.equal(rows[0]!.time, 2);
});

test("a change of work mix can raise raw rates while matched rates stay flat", () => {
  const rows = [
    ...sample(1, "small", 80, 20),
    ...sample(1, "large", 40, 32),
    ...sample(1, "old", 20, 20),
    ...sample(2, "small", 20, 5),
    ...sample(2, "large", 100, 80),
    ...sample(2, "new", 20),
  ];
  const result = adjustRates(rows, ["x"], 2);
  assert.equal(result.status, "adjusted");
  assert.equal(result.strata, 2);
  assert.deepEqual(result.baseline, { total: 140, comparable: 120, coverage: 120 / 140 });
  assert.deepEqual(result.recent, result.baseline);
  // The smaller counts in the two matched groups give weights of 20 and 40.
  assert.deepEqual(result.rates.x, {
    rawBaseline: 72 / 140,
    rawRecent: 85 / 140,
    rawDelta: 85 / 140 - 72 / 140,
    baseline: 37 / 60,
    recent: 37 / 60,
    delta: 0,
  });
});

test("an apparent improvement can conceal increases within both types of work", () => {
  const rows = [
    ...sample(1, "large", 64, 48),
    ...sample(1, "small", 16),
    ...sample(2, "large", 16, 16),
    ...sample(2, "small", 64, 16),
  ];
  const { rates } = adjustRates(rows, ["x"], 2);
  assert.deepEqual(rates.x, {
    rawBaseline: 0.6,
    rawRecent: 0.4,
    rawDelta: 0.4 - 0.6,
    baseline: 0.375,
    recent: 0.625,
    delta: 0.25,
  });
});

test("insufficient data preserves observed rates and distinguishes no data from zero", () => {
  const rows = sample(1, "src", 31);
  const result = adjustRates(rows, ["x"], 2);
  assert.equal(result.status, "insufficient");
  assert.deepEqual(result.baseline, { total: 31, comparable: 0, coverage: 0 });
  assert.deepEqual(result.recent, { total: 0, comparable: 0, coverage: null });
  assert.deepEqual(result.rates.x, {
    rawBaseline: 0,
    rawRecent: null,
    rawDelta: null,
    baseline: null,
    recent: null,
    delta: null,
  });
  assert.equal(adjustRates([...rows, ...sample(2, "src", 29)], ["x"], 2).status, "insufficient");
  assert.equal(adjustRates([], ["x"], 2).rates.x!.rawBaseline, null);
});

test("require five per stratum, thirty comparable landings and 70% coverage on each side", () => {
  function compare(first: number, last: number, unmatched: number) {
    return adjustRates(
      [
        ...sample(1, "shared", first),
        ...sample(1, "old", unmatched, unmatched),
        ...sample(2, "shared", last, last),
        ...sample(2, "new", unmatched),
      ],
      ["x"],
      2,
    );
  }
  const exact = compare(35, 40, 15);
  assert.equal(exact.status, "adjusted");
  assert.equal(exact.baseline.coverage, 0.7);
  assert.equal(exact.recent.coverage, 40 / 55);
  assert.equal(exact.rates.x!.delta, 1);
  for (const result of [compare(34, 40, 15), compare(40, 34, 15), compare(29, 40, 5)]) {
    assert.equal(result.status, "incomparable");
    assert.equal(result.rates.x!.delta, null);
    assert.equal(result.rates.x!.rawRecent, result.recent.coverage);
  }

  const shared = [...sample(1, "a", 25), ...sample(2, "a", 25), ...sample(1, "b", 5)];
  const short = adjustRates([...shared, ...sample(2, "b", 4), ...sample(2, "other", 1)], ["x"], 2);
  assert.equal(short.status, "incomparable");
  assert.equal(short.strata, 1);
  assert.equal(short.baseline.comparable, 25);
  assert.equal(adjustRates([...shared, ...sample(2, "b", 5)], ["x"], 2).status, "adjusted");
});
