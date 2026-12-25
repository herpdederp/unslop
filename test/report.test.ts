import test from "node:test";
import assert from "node:assert/strict";
import { DAY, digest } from "../src/core.js";
import { observation, summarizeBaseline, validateObservation } from "../src/line/baseline.js";
import { active } from "./oversight.js";
import { effectiveLevels, levelExposure } from "../src/line/exposure.js";
import { report, percentile, probeTrend, type Outcomes, type Probe } from "../src/line/metrics.js";
import { cost } from "../src/line/lifecycle.js";
import { candidate, enrolled, t0 } from "./decisions.js";
import { drift, inventoryReport } from "../src/inspection/drift.js";
import { policy } from "./fixtures.js";

test("T10.baseline · count a retry once and preserve cost and missing 30-day follow-up", () => {
  const attempt = { id: "first", model: "m", prompt: "p", tokens: 8, human: 5, ci: 2, bounced: true };
  const change = observation.parse({
    id: "c1",
    spec: "S1",
    created: t0,
    classes: ["fix"],
    modules: ["payments"],
    evidence: digest("observation"),
    attempts: [attempt, { ...attempt, id: "second", bounced: false }],
    reviewed: true,
    intervention: false,
    escaped: false,
    resolution: { kind: "released", at: t0 + DAY, sha: "a".repeat(40) },
    rework: null,
  });
  const now = t0 + 40 * DAY;
  validateObservation(change, now);
  const missing = summarizeBaseline([change], t0, now);
  assert.equal(missing.reworkRate, null);
  assert.equal(missing.missingHistory, 1);
  assert.equal(missing.humanMinutesPerSpec, 10);
  assert.equal(missing.attempts, 2);
  assert.equal(missing.changes, 1);
  const updated = { ...change, rework: [{ at: t0 + 5 * DAY, kind: "fix" as const, minutes: 15 }] };
  const second = {
    ...change,
    id: "c2",
    rework: [{ at: t0 + 5 * DAY, kind: "planned-trim" as const, minutes: 15 }],
  };
  validateObservation(updated, now, change);
  assert.throws(() => validateObservation({ ...updated, attempts: [attempt] }, now, change), /history/);
  const summary = summarizeBaseline([updated, second], t0, now);
  assert.equal(summary.reworkRate, 0.5);
  assert.equal(summary.humanMinutesPerSpec, 35);
  assert.equal(summary.tokens, 32);
  assert.equal(summary.shippedSpecs, 1);
  assert.equal(summarizeBaseline([updated], t0, t0 + 29 * DAY).reworkRate, null);
  assert.equal(
    percentile(
      Array.from({ length: 20 }, (_, i) => i + 1),
      0.95,
    ),
    19,
  );
});
test("T10.metrics · clean interruptions, all retries, abandoned effort, audit controls and late exposure", async () => {
  const s = enrolled();
  // No enrollment or control is required to measure costs in the controller ledger.
  const { c, ctx } = await candidate(s),
    failed = await candidate(s);
  const charge = {
    at: t0,
    step: "builder",
    model: "m",
    prompt: "v",
    tokens: 50,
    human: 5,
    minutes: 1,
    bounced: true,
  };
  cost(c, charge);
  cost(c, charge);
  cost(failed.c, { ...charge, bounced: false });
  c.released = t0 + DAY;
  failed.c.abandoned = t0 + DAY;
  const events: Outcomes = {
    assessed: [
      { change: c.id, clean: true },
      { change: failed.c.id, clean: true },
    ],
    advisors: [{ ref: "a", model: "m", prompt: "v", step: "debug", tokens: 100 }],
    confirmed: [{ report: "a", confirmed: ["noise"] }],
    corrections: [],
    seeded: [],
    shadow: [],
  };
  const result = report(
    s,
    t0 + 32 * DAY,
    [{ change: c.id, execution: ctx.execution.id, analysis: ctx.analysis, ci: 12 }],
    [],
    [{ change: c.id, at: t0 + 3 * DAY, kind: "fix", minutes: 10 }],
    0,
    events,
  );
  assert.equal(result.cleanInterruptions.share, 0.5);
  assert.equal(result.bounced.share, 0.5);
  assert.equal(result.rework.share, 1);
  assert.equal(result.tokens, 150);
  assert.equal(result.abandoned, 1);
  assert.equal(result.humanPerShippedSpec, 25);
  assert.equal(result.advisoryAgents["m/v/debug"]?.confirmed, 1);
  assert.equal(result.p95CI, 12);
});
test("T10.exposure · intersect observed level intervals with the reporting period and compare like-for-like probes", () => {
  const s = active(2);
  const measure = (at: number, enabled = true) => ({ at, data: effectiveLevels(s, at, enabled) });
  const rows = [measure(t0, false), measure(t0 + DAY)];
  s.absences.push({ reviewer: "20", from: t0 + 2 * DAY, until: t0 + 6 * DAY });
  rows.push(measure(t0 + 2 * DAY), measure(t0 + 4 * DAY));
  s.tracks.docs!.earned = 1;
  rows.push(measure(t0 + 6 * DAY));
  const observed = levelExposure(rows, t0 + DAY / 2, t0 + 7 * DAY);
  assert.deepEqual(observed.docs, { daysL0: 4.5, daysL1: 1, daysL2: 1 });
  assert.equal(observed.money.daysL0, 6.5);
  const earlier: Probe = {
    at: t0,
    week: 0,
    task: "examples",
    module: "guide",
    history: "snapshot",
    session: "p",
    policy: s.approved,
    model: "model",
    prompt: "v1",
    tokens: 100,
    ms: 200,
    passed: true,
    copied: "none",
  };
  const result = probeTrend({ ...earlier, week: 1, tokens: 130 }, [
    earlier,
    { ...earlier, history: "full", tokens: 200 },
  ]);
  assert.deepEqual(result, [{ key: "tokens", now: 130, prior: 100 }]);
});
test("T6.drift · expiry, risk inventory, stale provider, completed flags and ticket-only duplicates", () => {
  const p = policy();
  p.risk.inventory.flagReaders = ["flag"];
  p.risk.inventory.flagEnvironments = ["dev", "prod"];
  p.exceptions = [{ id: "exception", reason: "temporary workaround", expires: t0 - 1 }];
  const flag = {
    reader: "flag",
    environments: { dev: true, prod: true },
    exceptions: [],
    provider: "fixture",
    reference: digest("state"),
    observed: t0 - 1000,
    validUntil: t0 + DAY,
  };
  const previous = inventoryReport.parse({
    policy: digest(p),
    base: "a".repeat(40),
    tree: digest({}),
    at: t0,
    version: digest(p.risk.inventory),
    analysis: digest("old"),
    files: 1,
    suppressions: 0,
    snapshots: [],
    duplicatePairs: 0,
    baseline: [],
    unresolved: [],
    missing: [],
    surface: { exports: 0, endpoints: 0, schema_fields: 0, dependencies: 0 },
    unusedFiles: [],
    unusedExports: [],
    unusedDependencies: [],
    productionCandidates: [],
    flags: {},
    expired: [],
  });
  const current = {
    ...previous,
    flags: { old: flag, uncertain: { ...flag, validUntil: t0 } },
    suppressions: 1,
    duplicatePairs: 1,
    missing: ["src/entry.ts"],
    unlistedDependencies: ["src/x.ts#missing"],
    surface: { ...previous.surface, exports: 1 },
  };
  const result = drift(p, t0, current, previous);
  for (const rule of [
    "flag-state-unknown/uncertain",
    "review-complete-rollout/old",
    "expired-exception/exception",
    "ticket-only/D5",
    "unlisted-dependencies",
    "inventory-incomplete",
    "rising/suppressions",
    "rising/exports",
  ])
    assert.ok(result.review.includes(rule), rule);
});
