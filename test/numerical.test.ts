import assert from "node:assert/strict";
import test from "node:test";
import { tables } from "../src/line/statistics.js";

// An independent check of strict cutoffs. Use integer probability weights,
// avoiding log-space evaluation and the production binary search.
function weights(n: number, p: number, x: number) {
  let row = [1n];
  for (let i = 0; i < n; i++) {
    const next = Array<bigint>(Math.min(i + 1, x) + 1).fill(0n);
    for (let j = 0; j < next.length; j++)
      next[j] = (row[j] ?? 0n) * BigInt(100 - p) + (row[j - 1] ?? 0n) * BigInt(p);
    row = next;
  }
  return { num: row.reduce((a, b) => a + b, 0n), den: 100n ** BigInt(n) };
}
function exact(n: number, percent: number, allowed: number, divisor: number) {
  const pass = (t: number) => {
    const { num, den } = weights(t, percent, allowed);
    return num * BigInt(divisor) < den;
  };
  assert.equal(pass(n - 1), false);
  assert.equal(pass(n), true);
}
test("T10.exact · independent integer checks for all attempt sizes and catch-rate rules in §§5.1–5.2", () => {
  const { thresholds, cohort } = tables();
  const expected = [
    [36, 46, 53],
    [72, 94, 107],
    [54, 66, 73],
  ];
  thresholds.forEach((row, i) =>
    row.forEach((cell, j) => {
      assert.equal(cell.n, expected[i]![j]!);
      exact(cell.n, i === 1 ? 5 : 10, i === 2 ? 1 : 0, 20 * (j + 1) * (j + 2));
    }),
  );
  const percentages = [
    ["16.81", "59.05", "85.87"],
    ["25.53", "81.31", "97.77"],
    ["8.24", "47.83", "80.80"],
    ["8.50", "65.90", "95.14"],
    ["0.68", "22.88", "65.28"],
    ["0.41", "33.92", "85.98"],
    ["0.21", "41.14", "93.99"],
  ];
  cohort.forEach((rule, i) => {
    exact(rule.n, 100 - Math.round(rule.floor * 100), rule.maxMisses, 20);
    assert.equal(rule.reviews, 10 * rule.n);
    rule.pass.forEach(({ rate, chance }, k) => {
      const { num, den } = weights(rule.n, 100 - Math.round(rate * 100), rule.maxMisses);
      const pct = Number((2n * num * 10000n + den) / (2n * den)) / 100;
      assert.equal(pct.toFixed(2), percentages[i]![k]);
      assert.equal((100 * chance).toFixed(2), percentages[i]![k]);
    });
  });
});
// Sum the distribution of the 72nd independent hold, including failures
// among unsampled work. The residual mass past 3,000 changes is negligible.
function waitingTime(q: number) {
  let total = 0,
    term = (0.2 * (1 - q)) ** 72;
  for (let t = 72; t <= 3000; t++) {
    total += term;
    term *= (t / (t + 1 - 72)) * 0.8 * (1 - q);
  }
  assert.ok(term < 1e-100);
  return total;
}
test("T10.forecast · independent waiting-time sum, real work, controls, bounds and the combined catch gate", () => {
  const { attempts, clean, noAudit, joint, oneCleanBlock, rateFor80, bounds } = tables();
  const expected = [
    ["100.00", "65.61", "100.00", "47.83"],
    ["96.46", "63.29", "69.81", "33.39"],
    ["83.49", "54.78", "16.75", "8.01"],
    ["69.64", "45.69", "2.88", "1.38"],
    ["48.32", "31.70", "0.092", "0.044"],
    ["15.78", "10.35", "<0.001", "<0.001"],
  ];
  const percent = (x: number) => (x < 0.00001 ? "<0.001" : (100 * x).toFixed(x < 0.001 ? 3 : 2));
  attempts.forEach(({ q, l0, l1 }, i) => {
    const first = Array.from({ length: 36 }, () => 1 - q).reduce((v, w) => v * w, 1);
    const second = waitingTime(q);
    assert.ok(Math.abs(second - l1.real) < 1e-12);
    assert.deepEqual([first, first * 0.9 ** 4, second, second * 0.9 ** 7].map(percent), expected[i]);
    assert.deepEqual([l0.real, l0.both, l1.real, l1.both].map(percent), expected[i]);
  });
  assert.deepEqual(
    clean.map((t) => [percent(t.l0.both), percent(t.l1.both)]),
    [
      ["88.53", "80.80"],
      ["65.61", "47.83"],
      ["24.01", "8.24"],
      ["6.25", "0.78"],
    ],
  );
  assert.deepEqual(bounds.map(percent), ["47.29", "65.18", "79.42", "80.74"]);
  assert.equal(percent(noAudit), "35.85");
  assert.equal(percent(joint), "10.45");
  assert.equal(Math.round(oneCleanBlock * 100), 58);
  assert.equal((rateFor80 * 100).toFixed(1), "98.4");
});
