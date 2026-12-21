import type { AuditReport } from "./report.js";

// Keep aggregate data and the bounded shortlist. In particular, a very
// large landing must not expand the summary by one row per occurrence.
export function summaryReport(report: AuditReport) {
  const { review, endpoints: e, factories: f, outcomes: o } = report;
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
      top: review.top,
      eligible: review.eligible.length,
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
      exclusions: review.exclusions,
      declarations: review.declarations && {
        digest: review.declarations.digest,
        applied: review.declarations.applied.length,
        unmatched: review.declarations.unmatched,
        notice: review.declarations.notice,
      },
      comparison: review.comparison,
      warning: review.warning,
      current: review.current,
      previous: review.previous,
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
      overall: { ...o.overall, timeline: undefined },
      holdout: o.holdout,
    },
  };
}
