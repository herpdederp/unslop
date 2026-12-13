import { z } from "zod";
import { DAY, digest, hash, id, reason, requireThat, type Phase } from "../core.js";
import { gateFreeze, invalidation, type State } from "./state.js";

const positive = z.number().positive();
export const buildRule = z.strictObject({
  metric: z.enum(["humanMinutesPerSpec", "reworkRate", "surfaceGrowth"]),
  threshold: positive,
  modules: z.array(id).nonempty(),
  tasks: z.array(id).nonempty(),
  budgetMinutes: positive,
  l0Justification: reason,
});
export const baselineSchema = z.strictObject({
  humanMinutesPerSpec: z.number().nonnegative(),
  reworkRate: z.number().min(0).max(1).nullable(),
  surfaceGrowth: z.number().nullable(),
  inventory: hash,
  benchmarks: hash,
  observations: hash,
  dataGaps: z.array(reason),
  build: z.boolean(),
  builderAccess: hash,
  privateProduct: z.literal(true),
  network: z.enum(["none", "allowlist"]),
  ciIdentities: hash,
  policy: hash,
  enrollment: hash,
  recovery: z.enum(["disabled", "preauthorized"]),
  checks: z.strictObject({
    frameworks: hash,
    plugins: hash,
    runner: hash,
    attribution: hash,
    mutations: hash,
    dependencies: hash,
    disposableCheckout: hash,
    strictProtection: hash,
    appSource: hash,
    squashTitle: hash,
  }),
});
export const evidenceOfExit = z.strictObject({
  cases: z.record(z.string().regex(/^T([1-9]|1[0-2])$/), hash),
  policy: hash,
  baseline: baselineSchema.optional(),
  gate: z
    .strictObject({
      reviewed: z.int().positive(),
      corrected: z.int().nonnegative(),
      seeded: z.int().positive(),
      missed: z.int().nonnegative(),
      liveAccess: hash,
      fixtureArtifact: hash,
      gateStart: z.int().nonnegative(),
    })
    .optional(),
  verification: z
    .strictObject({
      realHoldout: hash,
      highRiskCalibration: hash,
      p95: positive,
      coverage: hash,
      uncertainty: hash,
      misses: hash,
      restoration: hash,
    })
    .optional(),
  cleanup: z.strictObject({ controls: hash, allPassed: z.literal(true), drift: hash }).optional(),
});
export type Pilot = {
  started?: number;
  lastScheduled?: number;
  rule?: z.infer<typeof buildRule>;
  exits: { phase: Phase; by: string; at: number; evidence: z.infer<typeof evidenceOfExit> }[];
  access?: { policy: string; profile: string; report: string; at: number };
  stopped?: boolean;
};
export function recordThreshold(
  s: State,
  pilot: Pilot,
  rule: z.infer<typeof buildRule>,
  by: string,
  now: number,
) {
  requireThat(
    s.phase === 0 &&
      !pilot.rule &&
      s.policy.authority.maintainer === by &&
      rule.budgetMinutes === s.policy.ciBudgetMinutes,
    "baseline-already-started",
  );
  startBaseline(pilot, rule, now);
}
export function startBaseline(pilot: Pilot, rule: z.infer<typeof buildRule>, now: number) {
  requireThat(
    !pilot.rule && pilot.started === undefined && !pilot.stopped && !pilot.exits.length,
    "baseline-already-started",
  );
  pilot.rule = buildRule.parse(rule);
  pilot.started = now;
}
export function authorizeAccess(
  s: State,
  pilot: Pilot,
  by: string,
  profile: string,
  report: string,
  now: number,
) {
  requireThat(s.enrolled && s.policy.authority.reviewers.includes(by), "independent-access-review");
  pilot.access = { policy: s.approved, profile: hash.parse(profile), report: hash.parse(report), at: now };
}
export function canEnforce(s: State, pilot: Pilot, profile: string) {
  return (
    !!s.enrolled &&
    s.phase > 0 &&
    !!pilot.access &&
    pilot.access.policy === s.approved &&
    pilot.access.profile === profile &&
    !pilot.stopped &&
    pilot.exits.some((e) => e.phase === 0 && e.evidence.baseline?.build)
  );
}
export function advance(s: State, pilot: Pilot, raw: unknown, by: string, at: number) {
  const proof = evidenceOfExit.parse(raw),
    phase = s.phase;
  requireThat(
    s.policy.authority.maintainer === by &&
      phase < 4 &&
      !pilot.stopped &&
      pilot.started !== undefined &&
      pilot.rule &&
      proof.policy === s.approved &&
      s.approved === digest(s.policy) &&
      !gateFreeze(s),
    "phase-locked",
  );
  const cases = [[], [1, 2, 7, 8, 9, 11], [1, 3, 4, 12], [5, 6, 7, 10]][phase]!;
  requireThat(
    cases.every((n) => proof.cases["T" + n]),
    "required-acceptance-cases",
  );
  const previous = pilot.exits.at(-1)?.at ?? pilot.started;
  requireThat(at >= previous, "phase-clock");
  if (phase === 0) {
    const b = proof.baseline;
    requireThat(
      at >= pilot.started + 14 * DAY &&
        b &&
        b.policy === s.approved &&
        (b.recovery === "preauthorized") === !!s.policy.authority.recovery &&
        b.inventory === digest(s.policy.risk.inventory) &&
        b.ciIdentities === digest(s.policy.observers),
      "baseline-incomplete",
    );
    const observed = b[pilot.rule.metric];
    requireThat(observed !== null, "await-mature-cohort");
    if (!b.build || observed < pilot.rule.threshold) {
      requireThat(!b.build, "below-registered-threshold");
      pilot.stopped = true;
    }
  } else if (phase === 1) {
    const g = proof.gate;
    requireThat(
      g &&
        g.gateStart >= previous &&
        at - g.gateStart >= 14 * DAY &&
        g.missed === 0 &&
        g.corrected / g.reviewed < 0.05 &&
        pilot.access?.report === g.liveAccess &&
        pilot.access.policy === s.approved,
      "gate-pilot-incomplete",
    );
  } else if (phase === 2) {
    requireThat(
      proof.verification &&
        proof.verification.p95 <= s.policy.ciBudgetMinutes &&
        s.cohorts.length &&
        s.controls.some((c) => c.at >= previous && (c.outcome === "catch" || c.outcome === "miss")),
      "verification-incomplete",
    );
  } else if (phase === 3) {
    const mature = Object.values(s.changes).filter(
      (c) =>
        c.created >= previous &&
        c.spec.standing?.kind === "D1" &&
        c.released !== undefined &&
        c.released + 14 * DAY <= at &&
        !c.defects.length &&
        !c.material &&
        c.frozen.some(
          (f) =>
            f.execution === c.merged?.execution &&
            f.proposed === "would-merge" &&
            !f.invalid &&
            f.level === 0 &&
            f.classes.includes("D1") &&
            f.review,
        ),
    );
    requireThat(
      proof.cleanup &&
        mature.length >= 20 &&
        !s.blockedInventory &&
        s.decoys.D1?.pass &&
        s.decoys.D1.version === digest([s.approved, s.policy.risk.inventory]) &&
        at - s.decoys.D1.at < 7 * DAY &&
        !s.controls.some((c) => !c.outcome || (c.at >= previous && c.outcome === "miss")) &&
        !s.obligations.some((o) => o.created >= previous && !o.assigned) &&
        !s.holds.some((h) => !h.clearance),
      "deletion-pilot-incomplete",
    );
  }
  pilot.exits.push({ phase, by, at, evidence: proof });
  if (!pilot.stopped) {
    s.phase = (phase + 1) as Phase;
    invalidation(s, Object.keys(s.tracks) as (keyof State["tracks"])[], "phase-" + s.phase, at);
  }
}
