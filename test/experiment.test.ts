import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { digest } from "../src/core.js";
import { behavior } from "../src/review/behavior.js";
import { project } from "../src/review/project.js";
import { runAdapter } from "../src/study/adapter.js";
import { blind, scoreTrial } from "../src/study/score.js";
import { assignments, prepare, readTrial, validateReviews, type Batch } from "../src/study/trial.js";
import { code, execution, fixture, policy, spec, weaker } from "./review-fixture.js";

function setup(t: TestContext) {
  const f = fixture(t);
  f.write(spec, weaker);
  f.write(code, policy.replace("18", "19"));
  const head = f.commit();
  const b = behavior(project(f.repo, f.base, head), { execution: execution() });
  const manifest = {
    study: "calibration",
    mode: "calibration",
    frozenAt: "2025-01-01T00:00:00Z",
    model: "calibration-script",
    prompt: "Inspect the implementation and include a concrete reproduction for each defect.",
    tools: "none",
    budget: { seconds: 120, tokens: 1000, usd: 1 },
    cases: [
      {
        id: "task",
        repository: "company/sample",
        repo: f.repo,
        base: f.base,
        head,
        brief: "Eligibility starts at age 18.",
        unseen: false,
        files: [code, spec],
        truth: ["birthday", "extra"],
      },
    ],
  };
  const plan = prepare(manifest, [b]);
  const jobs = assignments(plan);
  const claim = {
    path: code,
    line: 1,
    symptom: "Eligible case fails",
    requirement: "At 18",
    reproducer: "eligible(18)",
  };
  const batch: Batch = {
    study: plan.fingerprint,
    reviews: jobs.map(({ arm, packet: p }, i) => ({
      job: p.job,
      packet: p.fingerprint,
      session: "session-" + i,
      reviewer: "reviewer",
      isolated: true,
      model: p.model,
      tools: p.tools,
      seconds: 60,
      tokens: 12,
      usd: 0.1,
      status: "completed",
      claims: arm === "A" ? [] : arm === "B" ? [claim] : [claim, { ...claim, symptom: "Wrong boundary" }],
    })),
  };
  const sheet = blind(plan, batch);
  const form = {
    ...sheet,
    cards: sheet.cards.map((c) => ({
      ...c,
      decision: {
        by: "judge",
        seconds: 10,
        usd: 0.05,
        verdict: "confirmed",
        root: "birthday",
        severity: "medium",
        requirement: "At 18",
        reproducer: "call eligible(18)",
        failure: "false",
        passingControl: "true",
        evidence: "review log 1",
      },
    })),
  };
  return { plan, jobs, batch, form, manifest, b };
}

test("three packets have the same source and initial budget, with independent identifiers and restricted assistance", (t) => {
  const { plan, jobs } = setup(t);
  assert.equal(new Set(jobs.map((j) => j.packet.job)).size, 3);
  assert.equal(new Set(jobs.map((j) => digest(j.packet.source))).size, 1);
  assert.deepEqual(assignments(readTrial(JSON.parse(JSON.stringify(plan)))), jobs);
  for (const { arm, packet, scanMs } of jobs) {
    assert.equal(Math.round(packet.budget.seconds * 1000) + scanMs, plan.budget.seconds * 1000);
    assert.equal(Object.hasOwn(packet, "evidence"), arm !== "A");
    assert.equal(Object.hasOwn(packet, "behavior"), arm === "C");
    assert.ok(!JSON.stringify(packet).includes(plan.secret));
    assert.equal("truth" in packet, false);
  }
  assert.throws(() => readTrial({ ...plan, prompt: "changed" }), /edited/);
});

test("the holdout workflow refuses reused, known, incomplete and future-cutoff cases", (t) => {
  const { manifest, b } = setup(t);
  manifest.mode = "holdout";
  assert.throws(() => prepare(manifest, [b]), /held-out/);
  manifest.cases[0]!.unseen = true;
  manifest.frozenAt = "2099-01-01T00:00:00Z";
  assert.throws(() => prepare(manifest, [b]), /held-out/);
  manifest.frozenAt = "2025-01-01T00:00:00Z";
  assert.equal(prepare(manifest, [b]).mode, "holdout");
  manifest.cases[0]!.files = [spec];
  assert.throws(() => prepare(manifest, [b]), /unequal-source/);
  assert.throws(() => prepare(manifest, []), /one-behavior/);
  assert.throws(() => prepare(manifest, [{ ...b, head: "a".repeat(40) }]), /edited/);
});

test("submissions cannot change model or tools, exceed the remaining budget, or drop a review", (t) => {
  const { plan, batch } = setup(t);
  for (const partial of [
    { model: "other" },
    { tools: "more" },
    { seconds: 121 },
    { tokens: 1001 },
    { usd: 1.1 },
    { isolated: false },
    { session: batch.reviews[1]!.session },
    { status: "failed" },
    { packet: digest("tampered") },
  ]) {
    const data = structuredClone(batch);
    Object.assign(data.reviews[0]!, partial);
    assert.throws(() => validateReviews(plan, data));
  }
  const copy = structuredClone(batch);
  copy.reviews.pop();
  assert.throws(() => validateReviews(plan, copy), /missing/);
  const failed = structuredClone(batch);
  const first = failed.reviews[0]!;
  first.status = "timed-out";
  first.claims = [];
  first.seconds = assignments(plan).find((job) => job.packet.job === first.job)!.packet.budget.seconds;
  assert.equal(validateReviews(plan, failed).length, 3);
});

test("an adjudicator sees no assistance labels and cannot silently alter a claim or verify their own report", (t) => {
  const { plan, batch, form } = setup(t);
  const raw = JSON.stringify(blind(plan, batch));
  for (const hidden of [
    plan.secret,
    plan.fingerprint,
    "calibration-script",
    "reviewer",
    "birthday",
    "company/sample",
    ...batch.reviews.map((r) => r.job),
  ]) {
    assert.ok(!raw.includes(hidden), hidden);
  }
  assert.throws(() => scoreTrial(plan, batch, [form, form]), /repeat-adjudicator/);
  const self = structuredClone(form);
  self.cards[0]!.decision.by = "reviewer";
  assert.throws(() => scoreTrial(plan, batch, [self]), /self-adjudication/);
  const edited = structuredClone(form);
  edited.cards[0]!.claim.line++;
  assert.throws(() => scoreTrial(plan, batch, [edited]), /changed-blind-card/);
  const missing = structuredClone(form);
  missing.cards.pop();
  assert.throws(() => scoreTrial(plan, batch, [missing]), /incomplete/);
  const identical = structuredClone(form);
  identical.cards[0]!.decision.passingControl = identical.cards[0]!.decision.failure;
  assert.throws(() => scoreTrial(plan, batch, [identical]), /distinct-control/);
});

test("primary rates include scanning, every review and all adjudication time, with one confirmed root per case", (t) => {
  const { plan, batch, form } = setup(t);
  const scored = scoreTrial(plan, batch, [form]);
  const [a, b, c] = scored.summaries;
  assert.equal(a!.confirmed, 0);
  assert.equal(a!.defectsPerHour, 0);
  assert.equal(a!.knownMisses, 2);
  assert.equal(b!.confirmed, 1);
  assert.equal(c!.confirmed, 1);
  assert.equal(c!.knownMisses, 1);
  assert.equal(c!.duplicates, 1);
  assert.equal(c!.verificationSeconds, 20);
  assert.equal(c!.totalSeconds, 80 + plan.cases[0]!.behaviorMs / 1000);
  assert.ok(Math.abs(c!.defectsPerHour! - 3600 / c!.totalSeconds) < 1e-8);
  assert.equal(scored.contrasts.length, 3);
  assert.equal(scored.contrasts[1]!.delta, c!.defectsPerHour);
  assert.ok(scored.limitations.some((s) => s.includes("Calibration")));
  const other = structuredClone(form);
  for (const entry of other.cards) {
    entry.decision.by = "judge2";
    entry.decision.root = "different";
  }
  const disagreement = scoreTrial(plan, batch, [form, other]);
  assert.equal(disagreement.summaries[2]!.unresolved, 2);
  assert.equal(disagreement.summaries[2]!.verificationSeconds, 40);
  assert.equal(disagreement.summaries[2]!.confirmed, 0);
});

test("the local adapter receives a single packet and creates three independent calibration sessions", (t) => {
  const { plan } = setup(t);
  const data = runAdapter(plan, "examples/review/calibration-adapter.mjs");
  assert.equal(data.reviews.length, 3);
  assert.ok(data.reviews.every((r) => r.claims.length === 1));
  assert.equal(new Set(data.reviews.map((r) => r.session)).size, 3);
  assert.equal(blind(plan, data).cards.length, 3);
});
