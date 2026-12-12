import { DAY, digest } from "../src/core.js";
import { advance, authorizeAccess, recordThreshold, type Pilot } from "../src/line/phases.js";
import type { State } from "../src/line/state.js";
import type { Policy } from "../src/policy.js";

export const profile = digest("isolated builder fixture");
export function buildThreshold(p: Policy) {
  return {
    metric: "humanMinutesPerSpec" as const,
    threshold: 20,
    modules: ["guide"],
    tasks: ["examples"],
    budgetMinutes: p.ciBudgetMinutes,
    l0Justification: "Measure the effect at L0 even if nobody graduates.",
  };
}
export function baseline(p: Policy) {
  const report = digest("simulated Phase 0 observations");
  return {
    policy: digest(p),
    cases: {},
    baseline: {
      inventory: digest(p.risk.inventory),
      policy: digest(p),
      humanMinutesPerSpec: 25,
      reworkRate: null,
      surfaceGrowth: 2,
      benchmarks: report,
      observations: report,
      dataGaps: ["30 day rework pending"],
      build: true,
      builderAccess: report,
      privateProduct: true,
      network: "none",
      ciIdentities: digest(p.observers),
      enrollment: report,
      recovery: p.authority.recovery ? "preauthorized" : "disabled",
      checks: {
        frameworks: report,
        plugins: report,
        runner: report,
        attribution: report,
        mutations: report,
        dependencies: report,
        disposableCheckout: report,
        strictProtection: report,
        appSource: report,
        squashTitle: report,
      },
    },
  };
}
export function cases(...numbers: number[]) {
  return Object.fromEntries(numbers.map((n) => ["T" + n, digest(["fixture", n])]));
}
export function gate(s: State, gateStart: number, liveAccess: string) {
  return {
    policy: s.approved,
    cases: cases(1, 2, 7, 8, 9, 11),
    gate: {
      reviewed: 21,
      corrected: 1,
      seeded: 7,
      missed: 0,
      liveAccess,
      fixtureArtifact: digest("pass"),
      gateStart,
    },
  };
}
export function firstPhases(s: State, now: number) {
  const pilot: Pilot = { exits: [] };
  recordThreshold(s, pilot, buildThreshold(s.policy), "10", now - 30 * DAY);
  advance(s, pilot, baseline(s.policy), "10", now - 16 * DAY);
  authorizeAccess(s, pilot, "20", profile, digest("t11"), now - 16 * DAY);
  advance(s, pilot, gate(s, now - 16 * DAY, pilot.access!.report), "10", now - DAY);
  return pilot;
}
