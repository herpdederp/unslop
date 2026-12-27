import type { AuditReport } from "./report.js";
import { trendRows, type WeeklyReview } from "./review.js";

function compactPeriod(period: WeeklyReview["current"]) {
  return { ...period, parseErrors: period.parseErrors.length };
}

// Keep aggregate data and the bounded shortlist. In particular, a very
// large landing must not expand the summary by one row per occurrence.
export function summaryReport(report: AuditReport) {
  const { review, endpoints: e, factories: f, outcomes: o, flow, testClaims } = report;
  return {
    version: report.version,
    summaryOnly: true,
    head: report.head,
    after: report.after,
    from: report.from,
    to: report.to,
    firstParent: report.firstParent,
    shallowBoundary: report.shallowBoundary,
    ruleset: report.ruleset,
    profileDigest: report.profileDigest,
    hostname: report.hostname,
    summary: report.summary,
    ruleCalibration: report.ruleCalibration,
    endpoints: {
      base: e.base,
      head: e.head,
      gaps: e.gaps,
      skipped: e.skipped.length,
      incomplete: e.incomplete,
      before: e.before,
      after: e.after,
      net: e.net,
    },
    review: review && {
      threadCoverage: review.threadCoverage,
      top: review.top,
      eligible: review.eligible.length,
      safeguards: review.safeguards.length,
      contextual: review.contextual.length,
      ranked: review.ranked.map(({ commit, score, assertionLoss, widened, net }) => ({
        commit,
        score,
        assertionLoss,
        widened,
        net,
      })),
      netLossOnly: review.netLossOnly,
      filterNotice: review.filterNotice,
      exclusions: review.exclusions && {
        commits: review.exclusions.commits.length,
        paths: review.exclusions.paths.length,
        included: review.exclusions.included?.length,
        excludeMerges: review.exclusions.excludeMerges,
      },
      declarations: review.declarations && {
        digest: review.declarations.digest,
        applied: review.declarations.applied.length,
        unmatched: review.declarations.unmatched,
        notice: review.declarations.notice,
      },
      comparison: review.comparison,
      warning: review.warning,
      trends: trendRows(review),
      partial: review.current.partial,
      current: compactPeriod(review.current),
      previous: review.previous && compactPeriod(review.previous),
    },
    testClaims: testClaims && {
      supported: testClaims.supported,
      discrepancies: testClaims.discrepancies,
      unknown: testClaims.unknown,
    },
    flow: flow && {
      version: flow.version,
      survivalStatus: flow.survivalStatus,
      coverage: flow.coverage,
      overall: flow.overall,
      weekly: flow.weekly,
      rework: flow.rework,
    },
    factories: f && {
      coverage: f.coverage,
      byPeriod: f.byPeriod,
      split: f.split,
      metrics: f.metrics,
      groups: f.groups.map(({ id, scope, baseline, recent }) => ({ id, scope, baseline, recent })),
    },
    outcomes: o && {
      through: o.through,
      days: o.days,
      split: o.split,
      git: o.git,
      sameTestFixes: o.sameTestFixes?.length,
      external: o.external,
      github: o.github && { ...o.github, issueTrails: o.github.issueTrails.length },
      excluded: o.excluded,
      endpoints: o.endpoints,
      metrics: o.metrics,
      sizeBaseline: o.overall.sizeBaseline,
      overall: { ...o.overall, timeline: undefined },
      holdout: o.holdout,
    },
  };
}
