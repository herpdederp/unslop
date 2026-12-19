import assert from "node:assert/strict";
import { test } from "node:test";
import { detectDrift, type Sample } from "../src/audit/drift.js";

function sequence(n: number, signals: (i: number) => string[]): Sample[] {
  return Array.from({ length: n }, (_, time) => ({ time, stratum: "small", signals: signals(time) }));
}
const stamp = (time: number) => new Date(time * 1000).toISOString();
const close = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-12, x + " vs " + y);

test("one binary observation per landing and one strongest cut per metric in either direction", () => {
  const rows = sequence(200, (i) => (i < 100 ? ["removed"] : ["growth", "growth"])).reverse();
  const result = detectDrift(rows, ["removed", "growth", "growth"], 3);
  assert.equal(result.status, "shift");
  assert.equal(result.candidates, 9);
  assert.equal(result.shifts.length, 2);
  assert.equal(rows[0]!.time, 199);
  for (const s of result.shifts) {
    assert.equal(s.at, stamp(100));
    assert.equal(s.before, 100);
    assert.equal(s.after, 100);
    assert.equal(s.overlap, 1);
    close(s.bound, Math.sqrt(Math.log((2 * 9 * 2 * 3) / 0.05) / 100));
  }
  assert.deepEqual(
    result.shifts.map((s) => [s.metric, s.direction, s.baselineRate, s.recentRate, s.delta]),
    [
      ["removed", "lower", 1, 0, -1],
      ["growth", "higher", 0, 1, 1],
    ],
  );
});

test("small samples and simultaneous landings cannot supply a time comparison", () => {
  const rows = sequence(100, (i) => (i < 50 ? [] : ["x"]));
  for (const input of [
    [],
    rows.slice(0, 59),
    rows.map((r) => ({ ...r, time: 1 })),
    rows.map((r) => ({ ...r, time: r.time < 50 ? 1 : 2 })),
  ]) {
    assert.deepEqual(detectDrift(input, ["x"], 1), { status: "insufficient", candidates: 0, shifts: [] });
  }
});

test("weights hold the work mix fixed and account for unequal group sizes in the bound", () => {
  const rows = sequence(200, (i) => {
    if (i < 100) return i < 10 ? ["x"] : [];
    return i % 50 < 35 ? ["x"] : [];
  });
  for (const row of rows) {
    const i = row.time;
    row.stratum = (i < 100 ? i >= 40 : i % 50 < 20) ? "a" : "b";
    row.time = i < 100 ? 0 : i < 150 ? 1 : 2;
  }
  const result = detectDrift(rows, ["x"], 1);
  assert.equal(result.status, "shift");
  assert.equal(result.candidates, 1);
  assert.deepEqual(result, detectDrift(rows.reverse(), ["x"], 1));
  const shift = result.shifts[0]!;
  assert.equal(shift.at, stamp(1));
  assert.equal(shift.baselineRate, 0.125);
  assert.equal(shift.recentRate, 0.75);
  assert.equal(shift.delta, 0.625);
  close(shift.bound, Math.sqrt((Math.log(40) * (1 / 40 + 1 / 60)) / 4));
});

test("a large change of mix alone cannot generate a shift", () => {
  const rows = sequence(240, (i) => (i % 6 < (i < 120 ? 1 : 5) ? ["x"] : []));
  for (const row of rows) row.stratum = row.signals.length ? "large" : "small";
  assert.equal(detectDrift(rows, ["x"], 1).status, "no-shift");
});

test("require coverage in both recent halves and count only comparable work", () => {
  function coverage(before: number, early: number, late: number) {
    const rows = sequence(100, (i) => (i < 50 ? [] : ["x"]));
    for (const row of rows) {
      const i = row.time;
      row.time = i < 50 ? 0 : i < 75 ? 1 : 2;
      const common = i < 50 ? i < before : i % 25 < (i < 75 ? early : late);
      if (!common) row.stratum = i < 50 ? "old" : "new";
    }
    return detectDrift(rows, ["x"], 1);
  }
  const result = coverage(35, 18, 18);
  assert.equal(result.status, "shift");
  assert.equal(result.shifts[0]!.before, 35);
  assert.equal(result.shifts[0]!.after, 36);
  assert.equal(result.shifts[0]!.overlap, 0.7);
  assert.equal(coverage(34, 25, 25).status, "incomparable");
  assert.equal(coverage(50, 25, 17).status, "incomparable");
  assert.equal(coverage(50, 0, 0).status, "incomparable");
});

test("account for the number of factories, metrics and candidate cuts in one audit", () => {
  const rows = sequence(60, (i) => (i >= 30 && i % 5 < 2 ? ["x"] : []));
  const single = detectDrift(rows, ["x"], 1);
  assert.equal(single.status, "shift");
  assert.equal(single.candidates, 1);
  close(single.shifts[0]!.bound, Math.sqrt(Math.log(40) / 30));
  assert.equal(detectDrift(rows, ["x"], 4).status, "no-shift");
  assert.equal(detectDrift(rows, ["x", "y", "z", "w"], 1).status, "no-shift");
  assert.throws(() => detectDrift(rows, ["x"], 0), /invalid-factory-count/);
});

test("stable histories, isolated signals and temporary spikes do not indicate a sustained change", () => {
  for (const signal of [
    (i: number) => i % 2 === 0,
    (i: number) => i === 199,
    (i: number) => i >= 120 && i < 160,
    (i: number) => i >= 185,
  ]) {
    const rows = sequence(200, (i) => (signal(i) ? ["x"] : []));
    assert.equal(detectDrift(rows, ["x"], 1).status, "no-shift");
  }
});

test("a statistically detectable four-point difference stays below the practical threshold", () => {
  const rows = sequence(20000, (i) => (i >= 10000 && i % 25 === 0 ? ["x"] : []));
  assert.equal(detectDrift(rows, ["x"], 1).status, "no-shift");
});

test("exact ties meet the inclusive size and persistence thresholds despite rounding", () => {
  // 3 of 30 earlier. A first later part of 5 of 15 holds exactly half the overall rise.
  const parts = (early: number, late: number) =>
    sequence(60, (i) => (i < 3 || (i >= 30 && i < 30 + early) || i >= 60 - late ? ["x"] : []));
  assert.equal(detectDrift(parts(5, 12), ["x"], 1).status, "shift");
  assert.equal(detectDrift(parts(4, 13), ["x"], 1).status, "no-shift");
  // Five points exactly, from 10% to 15% and from 5% to 10%.
  for (const hits of [2, 1]) {
    const rows = sequence(20000, (i) => (i % 20 < (i < 10000 ? hits : hits + 1) ? ["x"] : []));
    const result = detectDrift(rows, ["x"], 1);
    assert.equal(result.status, "shift");
    assert.equal(result.shifts[0]?.at, stamp(10000));
  }
});

test("an equally strong later cut cannot replace the first one through rounding", () => {
  // The cuts at 40 and 60 show a change of exactly one third under the same bound.
  // Only the first one persists in both halves of the later work.
  const hit = (i: number) => (i >= 20 && i < 24) || (i >= 40 && i < 46) || (i >= 60 && i < 80);
  for (const signals of [(i: number) => (hit(i) ? ["x"] : []), (i: number) => (hit(i) ? [] : ["x"])]) {
    const result = detectDrift(sequence(100, signals), ["x"], 1);
    assert.equal(result.status, "shift");
    assert.equal(result.shifts[0]?.at, stamp(40));
  }
});
