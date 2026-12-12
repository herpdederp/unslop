import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, digest } from "../src/core.js";
import { catchDecision, flag, judge, progress, registerCalibration } from "../src/line/graduation.js";
import { recordDefect } from "../src/line/incidents.js";
import { begin, closeAttempt } from "../src/line/lifecycle.js";
import { materialChange } from "../src/line/state.js";
import {
  alpha,
  binomial,
  catchPlan,
  forecast,
  lowerBound,
  meetsFloor,
  tables,
  target,
} from "../src/line/statistics.js";
import { candidate, enrolled, t0 } from "./decisions.js";
import { key, policy } from "./fixtures.js";
import { clean, cohort, feedback, qualified, ready } from "./oversight.js";

const percent = (x: number) => (100 * x).toFixed(2);
test("T10.thresholds · strict binomial cutoffs and reproducible forecasts", () => {
  for (const [level, sizes] of [
    [0, [36, 46, 53]],
    [1, [72, 94, 107]],
    ["advisory", [54, 66, 73]],
  ] as const) {
    for (let k = 1; k < 4; k++) {
      const t = target(level, k);
      assert.equal(t.n, sizes[k - 1]);
      assert.ok(binomial(t.n, t.limit, t.maxFailures) < alpha(k));
      assert.ok(binomial(t.n - 1, t.limit, t.maxFailures) >= alpha(k));
    }
  }
  assert.deepEqual(
    [0.01, 0.0].map((q) => percent(forecast(q, 0.9).l0.both)),
    ["45.69", "65.61"],
  );
  assert.equal(percent(forecast(0.01, 0.9).l1.both), "1.38");
  assert.equal(forecast(0.01, 1).l1.both, forecast(0.01, 1).l1.real);
  assert.equal(forecast(0.01, 1).l0.both, forecast(0.01, 1).l0.real);
  assert.equal(percent(forecast(0, 0.5).l0.both), "6.25");
  assert.equal(percent(forecast(0, 0.5).l1.both), "0.78");
  assert.deepEqual(
    tables().cohort.map((t) => t.n),
    [5, 8, 7, 12, 14, 22, 30],
  );
  assert.deepEqual(
    catchPlan(0.8, 0).pass.map((r) => percent(r.chance)),
    ["0.68", "22.88", "65.28"],
  );
  assert.equal(percent(tables().joint), "10.45");
  assert.equal(percent(tables().noAudit), "35.85");
  assert.ok(
    meetsFloor(0.8, 0.8) && !meetsFloor(lowerBound(13, 13), 0.8) && meetsFloor(lowerBound(14, 14), 0.8),
  );
  assert.ok(lowerBound(21, 22) > 0.8 && lowerBound(20, 22) < 0.8);
});
test("T10.cohort · private placement, 13/13 insufficient, 14/14 qualifies, attempt controls separate", async () => {
  const s = enrolled(),
    calibration = cohort(s, 14);
  for (let i = 0; i < 13; i++) await clean(s, t0 + 2000 * i);
  assert.equal(catchDecision(s, calibration, t0 + 30000).passed, false);
  assert.throws(() => begin(s, "docs", "20", key, t0 + 30000), /catch-rate/);
  await clean(s, t0 + 31000);
  assert.equal(catchDecision(s, calibration, t0 + 35000).passed, true);
  const a = begin(s, "docs", "20", key, t0 + 35000);
  assert.equal(a.size.controls, 4);
  assert.throws(() => cohort(s), /retest/);
  for (let i = 1; i <= a.positions[0]!; i++) await clean(s, t0 + 35000 + 2000 * i);
  assert.equal(catchDecision(s, calibration, t0 + DAY).n, 14);
  assert.equal(progress(s, a, t0 + DAY).caught, 1);
  const full = enrolled(4, policy("full"));
  assert.throws(() => begin(full, "docs", "20", key, t0), /closed/);
});
test("T10.L0 · no early pass, 36 real mature releases, four controls and sign-off", async () => {
  const s = await qualified(),
    a = begin(s, "docs", "20", key, t0 + DAY);
  for (let i = 0; i < 30; i++) await clean(s, t0 + DAY + 2000 * i);
  assert.equal(progress(s, a, t0 + 16 * DAY).ready, false);
  for (let i = 30; i < 36; i++) await clean(s, t0 + DAY + 2000 * i);
  assert.equal(progress(s, a, t0 + 2 * DAY).ready, false);
  const result = progress(s, a, t0 + 16 * DAY);
  assert.equal(result.caught, 4);
  assert.equal(result.mature, 36);
  assert.ok(result.ready);
  assert.throws(() => closeAttempt(s, a.id, "20", "current", key, t0 + 16 * DAY), /signoff/);
  closeAttempt(s, a.id, "10", "reviewed", key, t0 + 16 * DAY);
  assert.equal(a.status, "passed");
  assert.equal(s.tracks.docs!.earned, 1);
  assert.equal(s.attempts.length, 1);
});
test("T10.L1 · only six random holds out of thirty, seventy-two fresh holds and seven catches", async () => {
  const s = await qualified();
  const first = begin(s, "docs", "20", key, t0 + DAY);
  for (let i = 0; i < 36; i++) await clean(s, t0 + DAY + 2000 * i);
  closeAttempt(s, first.id, "10", "OK", key, t0 + 16 * DAY);
  const a = begin(s, "docs", "20", key, t0 + 17 * DAY);
  for (let i = 0; i < 30; i++) await clean(s, t0 + 17 * DAY + 2000 * i, i % 5 === 0 ? 0.1 : 0.95);
  const result = progress(s, a, t0 + 18 * DAY);
  assert.equal(result.reviews, 6);
  assert.equal(result.eligible, 30);
  assert.equal(result.n, 72);
  for (let i = 30; i < 96; i++) await clean(s, t0 + 17 * DAY + 2000 * i, 0.1);
  assert.equal(progress(s, a, t0 + 32 * DAY).caught, 7);
  closeAttempt(s, a.id, "10", "OK", key, t0 + 32 * DAY);
  assert.equal(s.tracks.docs!.earned, 2);
  const unsampled = Object.values(s.changes).find((c) => c.frozen[0]?.level === 1 && c.draw > 0.2)!;
  recordDefect(
    s,
    unsampled,
    { kind: "defect", by: "20", source: "report", reason: "lost feature" },
    t0 + 40 * DAY,
  );
  assert.equal(s.tracks.docs!.earned, 0);
});
test("T7/T10.charges · intervention on 30, no rescue or replacement, then 46 and 53", async () => {
  const s = await qualified(),
    a = begin(s, "docs", "20", key, t0 + DAY);
  for (let i = 0; i < 29; i++) await clean(s, t0 + DAY + 2000 * i);
  const { c, control } = await ready(s, t0 + 16 * DAY);
  if (control()) feedback(s, control()!.id, t0 + 16 * DAY);
  assert.equal(progress(s, a, t0 + 16 * DAY).mature, 29);
  const event = { kind: "defect" as const, by: "20", source: "known", reason: "incorrect result" };
  recordDefect(s, c, event, t0 + 16 * DAY);
  recordDefect(s, c, event, t0 + 16 * DAY);
  assert.equal(c.defects.length, 1);
  assert.equal(c.defects[0]?.kind, "intervention");
  assert.equal(a.status, "failed");
  // A later clean release cannot repair the original observation.
  c.released = t0 + 17 * DAY;
  assert.equal(progress(s, a, t0 + 34 * DAY).mature, 29);
  const b = begin(s, "docs", "20", key, t0 + 18 * DAY);
  assert.equal(b.size.n, 46);
  assert.equal(b.members.length, 0);
  await clean(s, t0 + 19 * DAY);
  materialChange(s, "model changed", t0 + 20 * DAY);
  assert.equal(b.status, "incomplete");
  const next = begin(s, "docs", "20", key, t0 + 21 * DAY);
  assert.equal(next.size.n, 53);
  const item = await clean(s, t0 + 21 * DAY + 10000);
  recordDefect(
    s,
    item.c,
    { kind: "revert", by: "20", source: "revert", reason: "release revert" },
    t0 + 22 * DAY,
  );
  assert.equal(next.status, "failed");
});
test("T10.advisory · group by stable ID, any wrong finding counts once, no optional sampling", async () => {
  for (const allowed of [1, 2]) {
    const s = enrolled(),
      a = registerCalibration(s, "duplicate", "High", t0);
    for (let i = 0; i < 54; i++) {
      const { c, b, ctx } = await candidate(s);
      flag(s, c, ctx.execution.id, "duplicate", "High", ["1", "2"], t0);
      flag(s, c, ctx.execution.id, "duplicate", "High", ["1"], t0);
      judge(s, a.id, c.id, "1", "20", i === 0, t0);
      judge(s, a.id, c.id, "2", "20", i === 0 || (i === 53 && allowed === 2), t0);
      if (i === 39) assert.equal(progress(s, a, t0).ready, false);
      assert.equal(digest(c.spec), b.spec);
    }
    if (allowed === 1) {
      assert.equal(progress(s, a, t0).wrong, 1);
      closeAttempt(s, a.id, "10", "recorded", key, t0);
      assert.equal(a.status, "passed");
      assert.deepEqual(s.calibrated, []);
    } else {
      assert.equal(a.status, "failed");
      assert.equal(registerCalibration(s, "duplicate", "High", t0).size.n, 66);
    }
  }
});
