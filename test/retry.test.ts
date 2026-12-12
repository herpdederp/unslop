import test from "node:test";
import assert from "node:assert/strict";
import { DAY, digest } from "../src/core.js";
import {
  approveRelease,
  attachExecution,
  bounce,
  cost,
  freeze,
  landed,
  recordApproval,
  released,
} from "../src/line/lifecycle.js";
import { recordDefect } from "../src/line/incidents.js";
import { reviewView } from "../src/line/controls.js";
import { absence, suspend } from "../src/line/schedule.js";
import { decide, releasePacket } from "../src/line/verdict.js";
import { approve, candidate, enrolled, t0 } from "./decisions.js";
import { complete, key } from "./fixtures.js";
import { active, ready } from "./oversight.js";

test("T7/T12.audit-retry · keep a drawn audit across stricter L1 review, withhold landing without coverage", async () => {
  const s = active(2);
  s.tracks.docs!.position = 7;
  s.tracks.docs!.window!.reserved = t0 + DAY;
  const { c, b, ctx, f } = await ready(s, t0 + 10, 0.02);
  assert.equal(f.sample, "audit");
  s.tracks.docs!.earned = 1;
  const { e, records } = await complete(s.policy, t0 + 100, b, []);
  attachExecution(s, e, 91, t0 + 100);
  const next = { ...ctx, execution: e, records, now: t0 + 4000 };
  const current = freeze(s, next, key);
  assert.equal(c.draw, 0.02);
  assert.equal(current.sample, "pre-merge");
  next.stage = "merge";
  assert.ok(decide(s, next, key).actual.includes("routine-human-approval"));
  absence(s, "20", t0 + 4500, t0 + DAY, next.now);
  next.now += 1000;
  const uncovered = structuredClone(s);
  absence(uncovered, "23", t0 + 4500, t0 + DAY, t0 + 4000);
  assert.ok(decide(uncovered, next, key).actual.includes("audit-reviewer-unavailable"));
  decide(s, next, key);
  next.reviews = [approve(s, b, "23", "merge", next.now)];
  recordApproval(s, b, next.reviews, next.now);
  const d = decide(s, next, key);
  assert.equal(d.success, true, d.actual.join(","));
  assert.deepEqual(d.audits, [{ class: "docs", reviewer: "23" }]);
  landed(s, d, "c".repeat(40), key, next.now);
  assert.equal(s.audits.length, 1);
  assert.equal(s.audits[0]!.execution, e.id);
  assert.equal(s.audits[0]!.reviewer, "23");
  assert.equal(s.audits[0]!.due, next.now + 7 * DAY);
  assert.equal(reviewView(s, c.id, "23").mode, "audit");
});

test("T7.reopen · sampled review persists on a replacement PR, old approval fails, exact new review succeeds", async () => {
  const s = active(1);
  s.tracks.docs!.position = 7;
  s.tracks.docs!.window!.reserved = t0 + DAY;
  const { c, b, ctx, f } = await ready(s, t0 + 10, 0.12);
  assert.equal(f.sample, "pre-merge");
  ctx.reviews = [approve(s, b, "20", "merge", ctx.now + 1000)];
  recordApproval(s, b, ctx.reviews, ctx.now + 1000);
  bounce(c, ctx.execution.id, "correct the example");
  cost(c, {
    step: "builder",
    model: "offline",
    prompt: "p1",
    minutes: 3,
    tokens: 20,
    bounced: true,
    human: 1,
    at: t0 + 1100,
  });
  c.abandoned = t0 + 1200;
  const { e, records } = await complete(s.policy, t0 + 1300, b, []);
  attachExecution(s, e, 77, t0 + 1300);
  const next = { ...ctx, execution: e, records, now: t0 + 4000 };
  const again = freeze(s, next, key);
  assert.equal(again.sample, "pre-merge");
  assert.equal(c.draw, 0.12);
  assert.equal(c.rounds, 1);
  assert.equal(c.costs.length, 1);
  assert.equal(c.pulls.length, 2);
  next.stage = "merge";
  assert.ok(decide(s, next, key).actual.includes("routine-human-approval"));
  assert.throws(() => recordApproval(s, b, ctx.reviews, next.now), /current-human/);
  next.reviews = [approve(s, b, "20", "merge", next.now)];
  recordApproval(s, b, next.reviews, next.now);
  const decision = decide(s, next, key);
  assert.equal(decision.success, true);
  landed(s, decision, "c".repeat(40), key, next.now);
  assert.equal(c.merged?.execution, e.id);
});
test("T7.intervention · ship a clean retry after a real intervention with no graduation credit", async () => {
  const s = enrolled();
  const { c, b, ctx } = await candidate(s);
  freeze(s, ctx, key);
  recordDefect(
    s,
    c,
    { kind: "defect", reason: "example fails for zero", source: "review", by: "20" },
    t0 + 20,
  );
  const corrected = await candidate(s, {}, { "guide.md": "Handles zero" });
  const correctedBinding = { ...corrected.b, change: c.id };
  const { e, records } = await complete(s.policy, t0 + 30, correctedBinding, []);
  c.sessions.push({
    ...c.sessions[0]!,
    id: "retry",
    tree: correctedBinding.tree,
    head: correctedBinding.head,
  });
  attachExecution(s, e, 72, t0 + 30);
  const fixed = { ...corrected.ctx, execution: e, records, now: t0 + 4000 };
  const f = freeze(s, fixed, key);
  assert.notEqual(f.binding.tree, b.tree);
  assert.equal(f.proposed, "would-merge");
  assert.equal(f.eligible, false);
  fixed.stage = "merge";
  fixed.reviews = [approve(s, correctedBinding, "20", "merge", fixed.now)];
  recordApproval(s, correctedBinding, fixed.reviews, fixed.now);
  landed(s, decide(s, fixed, key), "e".repeat(40), key, fixed.now);
  assert.equal(c.released, fixed.now);
  assert.equal(c.defects[0]?.kind, "intervention");
});
test("T7/T12.release · a separate sampled deployment keeps its hold through suspension", async () => {
  const s = active(1);
  s.policy.release = "separate";
  s.policy.sample = "pre-release";
  s.approved = digest(s.policy);
  s.tracks.docs!.position = 8;
  s.tracks.docs!.window!.reserved = t0 + DAY;
  const { c, b, ctx, f } = await ready(s, t0 + 10, 0.15);
  assert.equal(f.sample, "pre-release");
  ctx.stage = "merge";
  const merge = decide(s, ctx, key);
  assert.ok(merge.success);
  const sha = "d".repeat(40);
  landed(s, merge, sha, key, t0 + 50);
  assert.equal(c.released, undefined);
  ctx.stage = "release";
  ctx.now = t0 + 1000;
  assert.ok(decide(s, ctx, key).actual.includes("routine-human-approval"));
  const prior = releasePacket(s, b, ctx.execution.id);
  approveRelease(s, ctx.execution, "20", prior, ctx.now);
  assert.ok(decide(s, ctx, key).success);
  suspend(s, "docs", "audit-lapse", "20", ctx.now);
  assert.ok(!decide(s, ctx, key).success);
  assert.throws(() => approveRelease(s, ctx.execution, "20", prior, ctx.now), /approval/);
  approveRelease(s, ctx.execution, "20", releasePacket(s, b, ctx.execution.id), ctx.now + 1);
  const decision = decide(s, ctx, key);
  assert.equal(decision.auth.level, 0);
  assert.ok(decision.success);
  released(s, decision, sha, ctx.now + 3);
  assert.equal(c.released, t0 + 1003);
});
test("T7.flake · an identical rerun cannot clear failure and opens both investigations", async () => {
  const s = enrolled(1);
  const { c, b, ctx } = await candidate(s);
  const check = ctx.records.build!.checks.find((k) => k.check === "suite")!;
  check.status = "fail";
  check.suite!.failed = [check.suite!.planned[0]!];
  ctx.verification = { status: "failure", reason: "invalid-build" };
  freeze(s, ctx, key);
  const { e, records } = await complete(s.policy, t0 + 30, b, []);
  attachExecution(s, e, 72, t0 + 30);
  const repeated = {
    ...ctx,
    execution: e,
    records,
    now: t0 + 4000,
    verification: { status: "success" as const, reason: "fresh" },
  };
  assert.ok(decide(s, repeated, key).blocked.includes("prior-failure"));
  freeze(s, repeated, key);
  assert.equal(c.failures.length, 1);
  assert.equal(s.notices.length, 2);
  assert.deepEqual(
    s.notices.map((n) => n.reason),
    ["flaky-test-triage", "root-cause-investigation"],
  );
});
