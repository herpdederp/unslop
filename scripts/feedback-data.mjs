// Only aggregate counters cross the sharing boundary. Never copy a finding,
// commit, path, review message, profile or factory label into the summary.
import { isSource } from "../dist/src/analysis/syntax.js";
import { requireThat } from "../dist/src/core.js";

const loss = (f) => f.kind === "test-deletion" || f.kind === "assertion-removed";
const blocking = (f) => f.severity === "blocking";
const open = (f) => blocking(f) && f.status === "outstanding";

function setupReason(text) {
  if (/fixture declaration|ambiguous fixture/i.test(text)) return "fixture";
  if (/another changed module|cycle/i.test(text)) return "dependency";
  if (/re-export/i.test(text)) return "reExport";
  if (/ClassDeclaration/i.test(text)) return "class";
  if (/FunctionDeclaration/i.test(text)) return "function";
  if (/initializer/i.test(text)) return "initializer";
  if (/hook|teardown/i.test(text)) return "hook";
  if (/import/i.test(text)) return "import";
  return "other";
}

function configFamily(path) {
  const name = path.split("/").at(-1);
  if (/^rstest\.config\./i.test(name)) return "rstest";
  if (/^tsconfig[.]/i.test(name)) return "typescript";
  if (/^package\.json$/i.test(name)) return "manifest";
  if (/-baseline\.json$/i.test(name)) return "baseline";
  return "other";
}

function increment(record, key) {
  record[key] = (record[key] ?? 0) + 1;
}

function outcomeSummary(report) {
  const results = report?.overall.sizeBaseline;
  if (!results) return null;
  const { measured, unmeasured, training, heldOut, embargoed } = results;
  const outcomes = {};
  for (const id of ["defect", "incident", "revert", "rework"]) {
    const { sizeBrier, signals } = results.outcomes[id];
    const metrics = {};
    for (const name of ["blocked", "weakened", "matcher-widened", "growth-other"]) {
      const metric = signals[name];
      metrics[name] = {
        supported: metric.supported,
        lift: metric.lift,
        sizeAdjustedRiskRatio: metric.sizeAdjusted.relativeRisk,
        validationAdjustedRiskRatio: metric.validationAdjusted?.relativeRisk ?? null,
      };
    }
    outcomes[id] = { sizeBrier, metrics };
  }
  return { measured, unmeasured, training, heldOut, embargoed, days: report.days, outcomes };
}

export function summarize(report, review) {
  const { commits, summary } = report;
  const stats = {
    commits: commits.length,
    blocked: summary.blocked,
    blockers: summary.blocking.introduced,
    open: summary.blocking.outstanding,
    skipped: summary.skipped,
    shallow: !!report.shallowBoundary,
    sourceFiles: 0,
    parseErrors: 0,
    partialImports: 0,
    attributed: 0,
    branchCredits: 0,
    unmatchedCredits: 0,
    validation: { passed: 0, failed: 0, missing: 0, unknown: 0 },
    verifiedMoves: 0,
    unverifiedMoves: 0,
    balancedLosses: 0,
    reviewEligible: review.eligible.length,
    contextual: review.contextual.length,
    rankedCoChanges: review.ranked.filter((r) => r.coChange?.length).length,
    rankedCleanups: review.ranked.filter((r) => r.policyCleanup).length,
    byKind: {},
    protectedBlockers: {},
    setupReasons: {},
    ratchets: { tightened: 0, loosened: 0, unchanged: 0, added: 0 },
    outcomes: outcomeSummary(report.outcomes),
  };
  for (const c of commits) {
    if (c.counts.partialImportTargets?.length) stats.partialImports++;
    if (c.factory?.id != null) stats.attributed++;
    if (c.factory?.source === "branch") stats.branchCredits++;
    if (c.factory?.coAuthors?.unmatched) stats.unmatchedCredits++;
    stats.validation[c.validation ?? "unknown"]++;
    for (const f of c.counts.files) {
      if (isSource(f.path)) stats.sourceFiles++;
      if (f.incomplete) stats.parseErrors++;
    }
    if (
      !c.counts.incomplete &&
      c.counts.net.tests >= 0 &&
      c.counts.net.assertions >= 0 &&
      c.findings.some((f) => blocking(f) && loss(f))
    )
      stats.balancedLosses++;
    for (const f of c.findings) {
      // kind is a checker-defined enum, never a repository-supplied rule name.
      const bucket = (stats.byKind[f.kind] ??= { blocking: 0, info: 0, open: 0 });
      if (blocking(f)) bucket.blocking++;
      else bucket.info++;
      if (open(f)) bucket.open++;
      if (f.kind === "test-moved") stats.verifiedMoves++;
      if (f.kind === "test-moved-unverified") stats.unverifiedMoves++;
      if (f.kind === "protected" && blocking(f)) increment(stats.protectedBlockers, configFamily(f.path));
      if (f.ratchet) stats.ratchets[f.ratchet.direction]++;
      if (
        f.kind === "test-moved-unverified" ||
        (f.kind === "test-deletion" && /setup/i.test(f.review?.reason ?? ""))
      )
        increment(stats.setupReasons, setupReason(f.review?.reason ?? ""));
    }
  }
  if (report.flow) {
    // The weekly breakdown, observation dates and factory names stay local.
    const { overall, coverage } = report.flow;
    const { debt, lines, tests, coChange, exports, duplication, formatting, survival } = overall;
    stats.flow = {
      debt,
      lines,
      tests,
      coChange,
      exports,
      duplication,
      formatting,
      survival,
      survivalStatus: report.flow.survivalStatus,
      missingSources: coverage.peakMissingSources,
      unavailableFiles: coverage.unavailable,
    };
  }
  return stats;
}

// A compact, private index is enough to match the old checker against the
// current one. Commit order and identity must match even for time windows.
export function indexHistory(commits) {
  return commits.map((c) => {
    const blockers = c.findings.filter(blocking);
    return [c.commit, blockers.length, [...new Set(blockers.map((f) => f.kind))]];
  });
}

function compare(rows) {
  const result = { gainedBlockers: 0, clearedBlockers: 0, moreBlockers: 0, fewerBlockers: 0 };
  for (const { before, blockers } of rows) {
    if (!before && blockers) result.gainedBlockers++;
    if (before && !blockers) result.clearedBlockers++;
    if (before < blockers) result.moreBlockers++;
    if (before > blockers) result.fewerBlockers++;
  }
  return result;
}

function localDetails(c, earlier) {
  const lines = [];
  if (earlier?.length) lines.push("Earlier blocking rules · " + earlier.join(", "));
  if (c.counts.incomplete) lines.push("Partial coverage. Inspect skipped or unparsed files.");
  const findings = [...c.findings].sort(
    (a, b) => Number(open(b)) - Number(open(a)) || Number(blocking(b)) - Number(blocking(a)),
  );
  // Show one example of each rule before repeating a high-volume loss.
  const groups = Map.groupBy(findings, (f) => f.kind);
  const shown = [...groups.values()].map((group) => group[0]);
  for (const f of findings) {
    if (shown.length >= 12) break;
    if (!shown.includes(f)) shown.push(f);
  }
  for (const f of shown.slice(0, 12)) {
    const location = f.path + (f.line ? ":" + f.line : "") + (f.side === "before" ? " (parent)" : "");
    lines.push(
      [f.kind, f.severity, f.status, location, f.review?.reason ?? f.instruction].join(" · ").slice(0, 600),
    );
  }
  if (findings.length > 12) lines.push("Additional findings · " + (findings.length - 12));
  if (!findings.length) {
    for (const file of c.counts.files.slice(0, 5)) lines.push(file.path.slice(0, 300));
  }
  return lines;
}

export function selectCases(commits, review, previous, top) {
  requireThat(!previous || previous.length === commits.length, "comparison-range-mismatch");
  const rows = commits.map((c, i) => {
    const prior = previous?.[i];
    requireThat(!previous || prior?.[0] === c.commit, "comparison-range-mismatch");
    return {
      c,
      blockers: c.findings.filter(blocking).length,
      before: prior?.[1] ?? null,
      earlier: prior?.[2],
      losses: c.findings.filter((f) => blocking(f) && loss(f)).length,
    };
  });
  const cases = [],
    seen = new Set();
  const sample = { ranked: 0, losses: 0, cleared: 0, controls: 0 };
  function add(group, row, reason, rank = null) {
    const { c, blockers, before, earlier } = row;
    seen.add(c.commit);
    sample[group]++;
    cases.push({
      group,
      commit: c.commit,
      subject: c.subject.slice(0, 500),
      rank,
      blockers,
      before,
      tests: c.counts.net.tests,
      assertions: c.counts.net.assertions,
      reason,
      details: localDetails(c, earlier),
    });
  }
  const index = new Map(rows.map((r) => [r.c.commit, r]));
  review.ranked.forEach((entry, i) => add("ranked", index.get(entry.commit), entry.reason, i + 1));
  const limit = Math.min(top, 10);
  const available = (row) => !seen.has(row.c.commit);
  if (previous) {
    const drop = (r) => r.before - r.blockers;
    for (const row of rows
      .filter((r) => available(r) && drop(r) > 0)
      .sort((a, b) => drop(b) - drop(a))
      .slice(0, limit))
      add("cleared", row, "Fewer blockers than before. Check whether a genuine issue disappeared.");
  }
  for (const row of rows
    .filter((r) => available(r) && r.losses)
    .sort((a, b) => b.losses - a.losses)
    .slice(0, limit))
    add("losses", row, "Test or assertion loss outside the shortlist. Check for equivalent replacements.");
  // Spread the control sample over the range, excluding partial comparisons.
  const pool = rows.filter(
    (r) =>
      available(r) &&
      !r.blockers &&
      !r.c.counts.incomplete &&
      r.c.counts.files.some((f) => f.before.tests || f.after.tests),
  );
  const n = Math.min(limit, pool.length);
  for (let i = 0; i < n; i++)
    add(
      "controls",
      pool[Math.floor(((i + 0.5) * pool.length) / n)],
      "No blocking findings. Inspect the diff for an overlooked weakening.",
    );
  return { sample, cases, comparison: previous ? compare(rows) : null };
}
