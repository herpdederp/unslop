import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY, digest } from "../src/core.js";
import {
  clearHold,
  prepare,
  remediate,
  reassign,
  reviewView,
  score,
  submitReview,
} from "../src/line/controls.js";
import { catchDecision, progress } from "../src/line/graduation.js";
import { recordDefect } from "../src/line/incidents.js";
import { audit, begin, closeAttempt, freeze, landed, recordApproval } from "../src/line/lifecycle.js";
import {
  absence,
  cap,
  obligated,
  restart,
  suspend,
  suspended,
  tick,
  underCap,
} from "../src/line/schedule.js";
import { activeHolds, type State } from "../src/line/state.js";
import { authority, decide } from "../src/line/verdict.js";
import { approve, candidate, enrolled, t0 } from "./decisions.js";
import { key } from "./fixtures.js";
import { active, clean, cohort, feedback, qualified, ready } from "./oversight.js";

function first(s: State) {
  s.tracks.docs!.position = 1;
}
const later = t0 + 1000;
test("T12.voluntary · an extra human approval before landing cannot suppress an L2 control", async () => {
  const s = active();
  first(s);
  const { c, ctx, b, control } = await ready(s, later, 0.02);
  ctx.stage = "merge";
  ctx.now += 1000;
  ctx.reviews = [approve(s, b, "23", "merge", ctx.now)];
  recordApproval(s, b, ctx.reviews, ctx.now);
  const d = decide(s, ctx, key);
  assert.equal(d.success, true, d.actual.join(","));
  landed(s, d, "d".repeat(40), key, ctx.now);
  assert.equal(control()?.mode, "audit");
  assert.notEqual(reviewView(s, c.id, "20").tree, b.tree);
  assert.equal(feedback(s, control()!.id, ctx.now + 5), "catch");
  assert.equal(reviewView(s, c.id, "20").tree, b.tree);
  assert.equal(s.audits.length, 1);
  assert.ok(!s.audits[0]!.completed);
});
test("T10/T12.overlap · one actual reviewer owns a mixed change and unrelated attempts keep their next slot", async () => {
  const s = enrolled();
  s.policy.authority.reviewers.push("23");
  s.policy.risk.paths.push({ glob: "guide.md", tag: "fix" });
  s.approved = digest(s.policy);
  cohort(s);
  cohort(s, 1, 1, "23", t0, ["fix"]);
  await clean(s, t0 + 100);
  const calibration = await ready(s, t0 + 3000, 0.9, "23", "fix");
  assert.equal(feedback(s, calibration.control()!.id, t0 + 4000, "fix", "missing timezone", "23"), "catch");
  const docs = begin(s, "docs", "20", key, t0 + DAY);
  const fix = begin(s, "fix", "23", key, t0 + DAY);
  docs.positions = [1, 3, 6, 12];
  fix.positions = [1, 4, 11, 22];
  const item = await clean(s, t0 + DAY + 1000);
  assert.deepEqual(item.f.classes, ["docs", "fix"]);
  assert.equal(item.f.assigned, "20");
  assert.equal(item.control()?.reviewer, "20");
  assert.equal(progress(s, docs, t0 + 16 * DAY).mature, 1);
  assert.equal(progress(s, fix, t0 + 16 * DAY).enrolled, 0);
  assert.deepEqual(fix.eligible, []);
  assert.equal(fix.controls.length, 0);
  closeAttempt(s, docs.id, "10", "Stop first series", key, t0 + 17 * DAY, true);
  const second = await ready(s, t0 + 17 * DAY + 1, 0.9, "23", "fix");
  assert.equal(second.f.assigned, "23");
  assert.equal(second.control()?.reviewer, "23");
  assert.equal(fix.members[0]?.change, second.c.id);
});
test("T10/T12.away · protect the L0 cohort and active graduation sample during leave", async () => {
  const s = await qualified();
  const a = begin(s, "docs", "20", key, t0 + DAY);
  absence(s, "20", t0 + 2 * DAY, t0 + 34 * DAY, t0 + DAY);
  const before = s.controls.length;
  const missed = await ready(s, t0 + 33 * DAY);
  assert.equal(a.members.length, 0);
  assert.equal(a.status, "open");
  assert.equal(s.controls.length, before);
  assert.equal(missed.control(), undefined);
  assert.throws(() => closeAttempt(s, a.id, "10", "approve", key, t0 + 33 * DAY));
  tick(s, key, t0 + 34 * DAY);
  const cap = s.obligations.find((o) => o.kind === "cap");
  assert.ok(cap);
  for (let i = 0; i < s.policy.capReviews && !cap.assigned; i++) await clean(s, t0 + 34 * DAY + 2000 * i);
  assert.ok(cap.assigned);
  assert.equal(a.members.length, 0);
  await clean(s, t0 + 35 * DAY);
  assert.equal(a.members.length, 1);
  const absent = await qualified();
  absence(absent, "20", t0 + 2 * DAY, t0 + 4 * DAY, t0 + DAY);
  assert.throws(() => begin(absent, "docs", "20", key, t0 + 3 * DAY), /closed/);
  assert.equal(absent.attempts.length, 0);
});
test("T12.reviewer · a cohort records its own reviewer and excludes substitute approvals", async () => {
  const s = enrolled();
  cohort(s);
  const item = await ready(s, t0 + DAY);
  feedback(s, item.control()!.id, t0 + DAY + 1);
  const now = t0 + DAY + 2000;
  const other = approve(s, item.b, "21", "merge", now);
  assert.throws(() => recordApproval(s, item.b, [other], now), /current-human/);
  assert.equal(recordApproval(s, item.b, [other, approve(s, item.b, "20", "merge", now)], now).by, "20");
});
test("T12.departure · outstanding audits and controls transfer, separate clearance remains necessary", async () => {
  const s = active();
  first(s);
  const item = await clean(s, later, 0.01);
  const host = item.control()!,
    due = host.due;
  tick(s, key, due);
  assert.throws(() => reassign(s, "20", "21", "10"), /roster/);
  // Simulate an approved roster update before transferring outstanding work.
  s.policy.authority.reviewers = ["21", "22", "23"];
  s.approved = digest(s.policy);
  reassign(s, "20", "22", "10");
  assert.equal(s.tracks.docs?.reviewer, "22");
  assert.equal(s.audits[0]!.reviewer, "22");
  assert.throws(() => absence(s, "22", due + 1000, due + 2000, due), /outstanding/);
  assert.throws(() => reviewView(s, item.c.id, "20"), /not-ready/);
  assert.notEqual(reviewView(s, item.c.id, "22").tree, item.b.tree);
  assert.equal(feedback(s, host.id, due + 5, "fix", "missing timezone", "22"), "catch");
  audit(s, s.audits[0]!.id, "22", "verified", false, key, due + 10);
  cohort(s, 1, 10, "22", due + 20);
  const fresh = remediate(s, "docs", "22", "assigned durable coverage", key, due + 25);
  for (let i = 1; i <= s.policy.capReviews && !fresh.assigned; i++) {
    const work = await ready(s, due + 2000 * i, 0.99, "22");
    if (work.control())
      assert.equal(
        feedback(s, work.control()!.id, due + 2000 * i + 1, "fix", "missing timezone", "22"),
        "catch",
      );
  }
  assert.ok(fresh.assigned);
  for (const h of activeHolds(s, "docs")) {
    assert.throws(() => clearHold(s, h.id, "22", "self", key, due + 20000), /clearance/);
    assert.equal(authority(s, ["docs"], "Low", [], due + 20000).level, 0);
    clearHold(s, h.id, "23", "replacement verified", key, due + 20000);
  }
  assert.equal(authority(s, ["docs"], "Low", [], due + 20001).level, 2);
  assert.equal(s.attempts.length, 0);
});
test("T12.host · blinded view, catch, review real host next, no extra work or relabeling", async () => {
  const s = await qualified(),
    a = begin(s, "docs", "20", key, later);
  a.positions = [30, 32, 34, 36];
  for (let i = 0; i < 29; i++) await clean(s, later + 1000 + i * 2000);
  const now = later + 16 * DAY;
  const item = await ready(s, now);
  const control = item.control()!;
  const visible = reviewView(s, item.c.id, "20");
  assert.equal(visible.mode, "review");
  assert.notEqual(visible.tree, item.b.tree);
  assert.ok(!JSON.stringify(visible).includes("missing timezone"));
  assert.throws(() => reviewView(s, item.c.id, "21"));
  assert.ok(decide(s, { ...item.ctx, stage: "merge" }, key).actual.includes("review-outstanding"));
  assert.equal(feedback(s, control.id, now), "catch");
  assert.equal(reviewView(s, item.c.id, "20").tree, item.b.tree);
  assert.equal(a.status, "open");
  assert.equal(progress(s, a, now).mature, 29);
  assert.equal(progress(s, a, now).caught, 1);
  assert.equal(item.c.defects.length, 0);
  assert.throws(
    () => submitReview(s, control.id, "20", { choice: "approve", reason: "ok" }, now),
    /frozen/,
  );
  const seed = {
    ...s.seeds.at(-1)!,
    checked: ["suite", "lint", "format", "types", "boundaries", "build"],
    privateTest: { tree: visible.tree, failed: true, ref: "ok" },
  };
  assert.throws(() => prepare(s, { ...seed, host: "no-host" }, "21", now));
  assert.throws(() => prepare(s, { ...seed, variant: item.b.tree }, "21", now));
  const altered = structuredClone(item.ctx);
  altered.execution.binding.tree = visible.tree;
  assert.ok(decide(s, altered, key).blocked.includes("never-land-control"));
});
test("T12.scoring · approvals and style-only rejection are misses, even on replay, attempts charged once", async () => {
  for (const choice of ["approve", "reject"] as const) {
    const s = await qualified(),
      a = begin(s, "docs", "20", key, later);
    a.positions[0] = 1;
    const item = await ready(s, later + 1),
      control = item.control()!;
    for (let i = 0; i < 2; i++)
      assert.equal(feedback(s, control.id, later + 2, choice, "please reformat"), "miss");
    assert.equal(a.status, "failed");
    assert.equal(s.attempts.length, 1);
    assert.equal(s.holds.length, 1);
    assert.equal(item.c.defects.length, 0);
    assert.throws(() => closeAttempt(s, a.id, "10", "again", key, later + 4));
  }
  for (const count of [2, 3]) {
    const s = await qualified(),
      a = begin(s, "docs", "20", key, later);
    a.positions = [1, 2, 3, 4];
    for (let i = 0; i < count; i++) await clean(s, later + 1001 * i);
    closeAttempt(s, a.id, "10", "insufficient observations", key, later + 10000, true);
    assert.equal(a.status, "incomplete");
    assert.equal(begin(s, "docs", "20", key, later + 10001).k, 2);
  }
});
test("T12.suspend · mid-queue misses, deadlines with no attempt, mixed authority and unaffected classes", async () => {
  for (const level of [1, 2] as const) {
    const s = active(level);
    first(s);
    s.tracks.fix!.earned = 2;
    restart(s, "fix", "20", key, t0);
    const queued = await candidate(s);
    queued.c.draw = 0.9;
    freeze(s, queued.ctx, key);
    const item = level === 2 ? await clean(s, later, 0.01) : await ready(s, later, 0.01);
    const c = item.control()!;
    assert.equal(feedback(s, c.id, later + 2000, "approve", "looks good"), "miss");
    assert.equal(s.tracks.docs!.earned, level);
    assert.equal(authority(s, ["docs", "fix"], "Low", [], later + 3000).level, 0);
    assert.equal(authority(s, ["fix"], "Low", [], later + 3000).level, 2);
    const current = decide(s, { ...queued.ctx, now: later + 3000, stage: "merge" }, key);
    assert.ok(current.actual.includes("routine-human-approval"));
    assert.equal(s.attempts.length, 0);
  }
  const s = active();
  first(s);
  const item = await clean(s, later, 0.02);
  const due = item.control()!.due;
  tick(s, key, due);
  tick(s, key, due + 1);
  assert.equal(activeHolds(s, "docs").length, 2);
  assert.equal(s.attempts.length, 0);
  assert.throws(() => remediate(s, "docs", "20", "not ready", key, due + 2));
  feedback(s, item.control()!.id, due + 3);
  audit(s, s.audits[0]!.id, "20", "host fine", false, key, due + 4);
  const fresh = remediate(s, "docs", "20", "clear queue daily", key, due + 5);
  for (let i = 1; i <= s.policy.capReviews && !fresh.assigned; i++) await clean(s, due + 2000 * i);
  assert.ok(fresh.assigned);
  const [one, two] = s.holds;
  assert.throws(() => clearHold(s, one!.id, "20", "self", key, due + 20000), /clearance/);
  assert.throws(() => clearHold(s, one!.id, "21", "scored the seed", key, due + 20000), /clearance/);
  clearHold(s, one!.id, "23", "checked", key, due + 20000);
  assert.ok(underCap(s, "docs"));
  clearHold(s, two!.id, "23", "checked", key, due + 20001);
  assert.equal(underCap(s, "docs"), false);
  assert.equal(s.tracks.docs!.earned, 2);
});
test("T12.void · independently reproduced defect on a real host, before and after shipping", async () => {
  for (const level of [1, 2] as const) {
    const s = active(level);
    first(s);
    const item = level === 1 ? await ready(s, later, 0.01) : await clean(s, later, 0.01);
    const control = item.control()!;
    submitReview(s, control.id, "20", { choice: "fix", reason: "amounts doubled" }, later + 2000);
    assert.equal(
      score(s, control.id, "21", key, later + 2001, {
        tree: item.b.tree,
        test: "verify-amounts",
        failed: true,
        ref: "trace",
      }),
      "void",
    );
    assert.equal(item.c.defects[0]!.kind, level === 1 ? "intervention" : "escape");
    assert.equal(s.tracks.docs!.earned, level === 1 ? 1 : 0);
    assert.ok(s.obligations.some((o) => !o.assigned && o.waiting));
    assert.equal(s.holds.length, 0);
  }
  const s = active(1);
  first(s);
  const next = await ready(s, later, 0.01);
  assert.equal(feedback(s, next.control()!.id, later + 1, "fix", "an unrelated objection"), "miss");
});
test("T12.restore · demotion survives backlog clearance", async () => {
  const s = active();
  s.tracks.docs!.position = 2;
  const item = await clean(s, later, 0.01);
  assert.ok(!item.control());
  const a = s.audits[0]!;
  const after = a.due + 1000;
  audit(s, a.id, "20", "defect discovered in backlog", true, key, after);
  assert.equal(s.tracks.docs!.earned, 0);
  const o = remediate(s, "docs", "20", "address backlog", key, after + 100);
  for (let i = 1; i <= 5 && !o.assigned; i++) await clean(s, after + 2000 * i);
  clearHold(s, s.holds[0]!.id, "23", "fresh catch verified", key, after + 15000);
  assert.equal(s.tracks.docs!.earned, 0);
  assert.equal(s.attempts.length, 0);
});
test("T12.host-reservation · 20 L2 changes with no audit draw, no cap, no sampling credit", async () => {
  const s = active();
  for (let i = 0; i < 20; i++) {
    const item = await clean(s, later + i * 1.45 * DAY, 0.89);
    assert.equal(item.f.sample, "none");
    if (item.control()) {
      const c = item.control()!;
      assert.ok(c.forced && c.mode === "audit");
      assert.equal(item.c.draw, 0.89);
      feedback(s, c.id, c.at + 1);
      audit(s, s.audits.at(-1)!.id, "20", "verified", false, key, c.at + 2);
    }
  }
  assert.equal(s.controls.length, 1);
  assert.equal(s.holds.length, 0);
  assert.equal(catchDecision(s, s.cohorts[0]!, t0 + 30 * DAY).n, 0);
  tick(s, key, t0 + 30 * DAY);
  assert.equal(suspended(s, "docs", t0 + 30 * DAY), false);
});
test("T12.extra · stalled sampled reviews reserve an extra host, separate from the attempt", async () => {
  const s = await qualified();
  s.tracks.docs!.earned = 1;
  restart(s, "docs", "20", key, later);
  const a = begin(s, "docs", "20", key, later);
  await clean(s, later + 20 * DAY, 0.99);
  tick(s, key, later + 30 * DAY);
  const extra = s.obligations.find((o) => o.kind === "extra")!;
  assert.ok(extra.reserved && extra.reserved <= later + 37 * DAY && !underCap(s, "docs"));
  const host = await clean(s, extra.reserved + 1, 0.99);
  assert.equal(host.control()!.outcome, "catch");
  const result = progress(s, a, later + 38 * DAY);
  assert.equal(result.caught, 0);
  assert.equal(result.enrolled, 0);
  assert.equal(a.status, "open");
});
test("T12.absence · idle and slow windows, planned leave, cap positions vary and stay out of cohort", async () => {
  const positions = new Set<number>();
  for (let i = 0; i < 20; i++) {
    const s = active();
    cap(s, "docs", "20", key, t0, "idle");
    positions.add(s.obligations[0]!.remaining);
  }
  assert.ok(positions.size > 1);
  for (const scenario of ["idle", "slow", "absence"]) {
    const s = active();
    first(s);
    if (scenario === "absence") {
      const item = await clean(s, later, 0.01);
      assert.throws(() => absence(s, "20", t0 + DAY, t0 + 35 * DAY, later + 2000), /outstanding/);
      feedback(s, item.control()!.id, later + 2000);
      audit(s, s.audits[0]!.id, "20", "done", false, key, later + 3000);
      absence(s, "20", t0 + DAY, t0 + 35 * DAY, later + 4000);
      tick(s, key, t0 + 31 * DAY);
      assert.equal(suspended(s, "docs", t0 + 31 * DAY), true);
      assert.equal(s.holds.length, 0);
    } else if (scenario === "slow") {
      s.tracks.docs!.lastReal = t0 + 2 * DAY;
      tick(s, key, t0 + 30 * DAY);
    }
    const at = t0 + 36 * DAY;
    tick(s, key, at);
    const o = s.obligations.find((o) => o.kind === "cap")!;
    assert.ok(o.waiting && o.remaining <= s.policy.capReviews);
    for (let i = 0; i < 5 && !o.assigned; i++) await clean(s, at + 2000 * i);
    assert.ok(o.assigned);
    assert.equal(underCap(s, "docs"), false);
    assert.equal(catchDecision(s, s.cohorts[0]!, at + DAY).n, 0);
    assert.equal(s.holds.length, 0);
  }
});
test("T12.lapse · missing records suspend, fabricated labels never erase real interventions", async () => {
  const s = active();
  delete s.tracks.docs!.window;
  tick(s, key, later);
  assert.ok(suspended(s, "docs", later));
  const item = await clean(s, later + 2000);
  recordDefect(
    s,
    item.c,
    { kind: "defect", source: "report-1", reason: "wrong value", by: "20" },
    later + 5000,
  );
  assert.throws(() => score(s, "report-1", "21", key, later + 5001));
  assert.equal(item.c.defects.length, 1);
  assert.equal(s.tracks.docs!.earned, 0);
  const missing = active(1);
  obligated(missing, "docs", "recurring", "20", t0);
  const host = await candidate(missing);
  host.c.draw = 0.01;
  freeze(missing, host.ctx, key);
  assert.equal(missing.holds.length, 1);
  assert.equal(suspend(s, "docs", "missing-review", "20", t0).class, "docs");
  assert.equal(digest(s.policy), s.approved);
});
