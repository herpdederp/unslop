import { z } from "zod";
import { digest, distinct, gitSha, hash, id, requireThat } from "../core.js";

const period = z.object({
  commits: z.int().nonnegative(),
  cohortDigest: hash,
  partial: z.boolean(),
  gaps: z.boolean(),
  tests: z.int(),
  suppressions: z.record(z.string(), z.int().nonnegative()),
  units: z.object({
    tests: z.literal("net-static-declarations"),
    suppressions: z.literal("introduced-directives"),
  }),
});
const report = z.object({
  firstParent: z.literal(true),
  ruleset: hash,
  profileDigest: hash,
  review: z.object({ previous: period, current: period }),
});
const observation = z.strictObject({
  unit: id,
  definition: id,
  basis: z.enum(["snapshot", "total", "per-landing"]),
  value: z.number().finite(),
});
const cohort = z.array(gitSha).refine(distinct);
const metrics = z.strictObject({
  version: z.literal(1),
  previous: cohort,
  current: cohort,
  series: z
    .array(z.strictObject({ id, previous: observation.nullable(), current: observation.nullable() }))
    .min(1),
});

// Compare sets of landing IDs, not just a date range or denominator. This
// also works with a compact audit, which retains only the cohort digests.
export function compareTrends(rawAudit: unknown, rawMetrics: unknown) {
  const { review, ruleset, profileDigest } = report.parse(rawAudit);
  const data = metrics.parse(rawMetrics);
  requireThat(distinct(data.series.map((s) => s.id)), "duplicate-metric");
  const breaks: string[] = [];
  for (const key of ["previous", "current"] as const) {
    const p = review[key];
    if (p.commits !== data[key].length || p.cohortDigest !== digest(data[key].slice().sort()))
      breaks.push(key + "-cohort-mismatch");
    if (p.partial || p.gaps) breaks.push(key + "-incomplete");
  }
  const series = data.series.map(({ id, previous: a, current: b }) => {
    const reasons = [...breaks];
    if (!a || !b) reasons.push("missing-observation");
    else {
      for (const field of ["unit", "definition", "basis"] as const)
        if (a[field] !== b[field]) reasons.push(field + "-changed");
      if (a.basis === "per-landing" && (!review.previous.commits || !review.current.commits))
        reasons.push("empty-cohort");
    }
    if (!a || !b || reasons.length)
      return { id, previous: a, current: b, reasons, delta: null, direction: null };
    const previous = a.basis === "per-landing" ? a.value / review.previous.commits : a.value;
    const current = b.basis === "per-landing" ? b.value / review.current.commits : b.value;
    const delta = current - previous;
    requireThat(Number.isFinite(delta), "invalid-trend-delta");
    return {
      id,
      previous: a,
      current: b,
      reasons,
      compared: { previous, current },
      delta,
      direction: delta > 0 ? "rising" : delta < 0 ? "falling" : "flat",
    };
  });
  return {
    ruleset,
    profileDigest,
    cohortsMatch: !breaks.some((b) => b.endsWith("mismatch")),
    series,
    auditPeriods: [review.previous, review.current].map((p) => ({
      cohortDigest: p.cohortDigest,
      commits: p.commits,
      netStaticDeclarations: p.tests,
      introducedDirectives: p.suppressions,
    })),
  };
}
