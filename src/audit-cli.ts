import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { LineError, requireThat } from "./core.js";
import { countsText } from "./analysis/counts.js";
import {
  auditInstant,
  auditWindow,
  commitTime,
  history,
  iso,
  resolveHead,
  revisionWindow,
} from "./audit/history.js";
import { weeklyReview, reviewText, reviewScope } from "./audit/review.js";
import { loadReviewDeclarations } from "./audit/review-declarations.js";
import { loadProfile } from "./evidence/profile.js";
import { coverageReport, type CoverageReport } from "./audit/coverage.js";
import { confidence, parseAttribution } from "./audit/attribution.js";
import type { FactoryReport } from "./audit/factories.js";
import { audit, type AuditReport, type AuditProgress } from "./audit/report.js";
import { auditCache } from "./audit/cache.js";
import { validHostname } from "./audit/github-host.js";
import { htmlReport } from "./audit/html.js";
import { summaryReport } from "./audit/summary.js";
import { outcomeOptions, type OutcomeReport } from "./audit/outcomes.js";
import { parseReviewThreads } from "./audit/review-threads.js";

const usage = [
  "unslop audit [--repo DIR] [--head REV] [--since 2d | --from DATE] [--to DATE]",
  "             [--after SHA] [--profile FILE] [--review [--top 10] [--net-loss-only] [--previous-after SHA]]",
  "             [--exclude-commit SHA ...] [--exclude-path GLOB ...] (review only, both periods)",
  "             [--include-path GLOB ...] [--exclude-merges] (review only, both periods)",
  "             [--review-declarations FILE] (review priorities only)",
  "             [--protect GLOB ...] [--unprotect GLOB ...] [--json | --html [--github OWNER/REPO] [--hostname HOST] | --all]",
  "             [--review-threads FILE] (optional GitHub discussion metadata for --review)",
  "             [--factories] [--known-agents] [--factory-map FILE] [--compare-from DATE] [--fail-on-open]",
  "             [--github-prs FILE] [--ci-records FILE] [--attribution-only]",
  "             [--outcomes FILE] [--git-outcomes [--same-test-fixes]] [--github-outcomes FILE] [--follow-up-days 30]",
  "             [--cache DIR | --cache-dir DIR] [--progress | --no-progress]",
  "             [--flow [--no-survival]] [--summary]",
  "--flow measures weekly changes, removals and line survival by factory. It reads additional local history.",
  "--no-survival skips line history and rework analysis while retaining weekly flow totals.",
  "--summary writes compact JSON without individual commits or findings. It works with --flow and --review.",
  "Use a trusted directory outside the repository for --cache. Progress goes to stderr.",
  "Audits first-parent landings. Attribution can read merged branch trailers. Defaults to HEAD and the last 48 hours.",
  "Use --after for an exclusive first-parent base instead of dates. --review defaults to 7d.",
  "A duration with explicit --head ends at that commit's time unless --to is supplied.",
  "--top limits ranked commits and text per section. JSON and HTML keep all safeguard and contextual entries.",
  "--net-loss-only ranks only complete commits with a net decrease in tests.",
  "--review-declarations reads intentional losses from an external file. --fail-on-open remains unchanged.",
  "Review compares the preceding time span or commit count. --previous-after pins its base.",
  "Use full 40-character SHAs and quoted repository-relative globs for review filters.",
  "Repeat --unprotect to omit built-in path matches. Explicit protections take precedence.",
  "Use a positive number of hours, days or weeks, such as 24h, 2d or 1w.",
  "Dates include the whole UTC day. Timestamps require Z or a UTC offset.",
  "Repeat --protect to flag changes to additional repository-relative paths throughout the window.",
  "Use --factories to compare attributed landings and look for sustained shifts, with or without versions.",
  "--known-agents recognizes Droid, Devin, Jules, Copilot and Claude credits and known PR publishers offline.",
  "--factory-map reads a caller-supplied JSON map. --compare-from starts the recent period (default midpoint).",
  "Use --github-prs and --ci-records for JSON arrays keyed by the exact merge or landing SHA.",
  "These options enable --factories. Shifts are advisory. --attribution-only skips content checks (text or JSON).",
  "Use --outcomes for an independent event feed or --git-outcomes for explicit later Git references.",
  "--same-test-fixes with --git-outcomes also looks for later fixes to the same tests for manual review.",
  "--github-outcomes reads a local snapshot of merged PRs and issues for provisional review links.",
  "PR exports with title, body and lastEditedAt also check test-addition claims by exact merge SHA.",
  "Set --to to end the landing cohort. Pin --head through the end of follow-up for Git and GitHub.",
  "Use --all for every finding in text, --json for data or --html for a standalone report.",
  "By default a completed report exits 0. --fail-on-open exits 1 on outstanding blockers.",
].join("\n");

const pct = (n: number) => (100 * n).toFixed(1) + "%";
const rate = (n: number, total: number) => (total ? `${n}/${total} (${pct(n / total)})` : "no data");
function monitoring(report: CoverageReport, all: boolean) {
  const lines = ["", "Attribution coverage · all landings · recent from " + report.split];
  function show(name: string, m: CoverageReport["monitor"], overall = false) {
    lines.push(name + " · " + m.baseline.total + " → " + m.recent.total + " landings");
    for (const key of m.metrics) {
      const a = m.baseline.counts[key]!,
        b = m.recent.counts[key]!;
      if (all || key.startsWith("marker:") || (overall && (key === "assigned" || a || b)))
        lines.push("  " + key + "   " + rate(a, m.baseline.total) + " → " + rate(b, m.recent.total));
    }
    for (const d of m.drift.shifts)
      lines.push(
        `  Coverage change · ${d.at} · ${d.metric} ${d.direction} · ${pct(d.baselineRate)} → ${pct(d.recentRate)}`,
      );
  }
  show("Repository", report.monitor, true);
  for (const group of report.groups)
    if (
      all ||
      group.monitor.drift.shifts.length ||
      group.monitor.metrics.some((k) => k.startsWith("marker:"))
    )
      show(group.id + " (" + group.scope + ")", group.monitor);
  lines.push(
    "Coverage can change with submission volume or missing labels. Publisher and workflow matches do not identify a generating factory.",
  );
  return lines;
}

function factoryText(report: FactoryReport, all: boolean) {
  const { coverage: c, assignment, groups, split, metrics, byPeriod } = report;
  const lines = [
    "",
    "Factory comparisons · advisory",
    `${c.attributed}/${c.total} attributed · ${c.eligible} eligible · ${c.unknown} unknown · ${c.conflict} conflicting · ${c.disputed} disputed records`,
    `Unassigned ${rate(assignment.unassigned, c.total)} · unknown ${rate(c.unknown, c.total)} · ${assignment.shared} shared`,
    `${c.partial} partially scanned · ${c.empty} without content changes · rules ${report.ruleset.slice(0, 12)}`,
    "Raw rates per eligible landing. Recent period starts " + split,
    `Eligible landings · baseline ${byPeriod.baseline.eligible}/${byPeriod.baseline.total} · recent ${byPeriod.recent.eligible}/${byPeriod.recent.total}`,
  ];
  lines.push(...monitoring(report, all));
  if (assignment.contributors.length) {
    lines.push("Mapped co-authors · earlier → recent commits · counts can overlap");
    for (const item of assignment.contributors)
      lines.push(`  ${item.id} · ${item.scope} · ${item.baseline} → ${item.recent}`);
  }
  if (groups.some((g) => g.peers))
    lines.push(
      "Peer rates compare each factory with other producers on matched work by period, source, package, task, file types and changed path count.",
    );
  const status = {
    insufficient: "Insufficient history for a shift check.",
    incomparable: "Too little comparable work for a shift check.",
    "no-shift": "No sustained shift detected.",
    shift: "Sustained shifts in comparable work (adjusted rates).",
  };
  for (const group of groups) {
    const { id, sources, baseline, recent, versions, drift } = group;
    const provenance = Object.entries(sources)
      .map(([source, n]) => source + " " + n)
      .join(", ");
    const adj = group.adjustment;
    lines.push("", id + " · " + provenance + " · " + group.scope);
    const peers = group.peers;
    if (peers)
      lines.push(
        `  Peer comparison · ${peers.status} · matched ${peers.factory.comparable}/${peers.factory.total} here and ${peers.peers.comparable}/${peers.peers.total} elsewhere`,
      );
    lines.push(
      adj.status === "adjusted"
        ? `  Matched work · ${adj.baseline.comparable}/${adj.baseline.total} earlier and ${adj.recent.comparable}/${adj.recent.total} recent across ${adj.strata} groups`
        : "  Too little comparable work for adjusted period rates.",
    );
    for (const metric of metrics) {
      const a = baseline.counts[metric.id]!,
        b = recent.counts[metric.id]!;
      const matched = adj.rates[metric.id]!;
      const relative = peers?.rates[metric.id];
      if (all || metric.id === "blocked" || a || b || relative?.peers)
        lines.push(
          `  ${metric.label}   ${rate(a, baseline.eligible)} → ${rate(b, recent.eligible)}` +
            (matched.delta === null
              ? ""
              : ` · matched ${pct(matched.baseline!)} → ${pct(matched.recent!)}`) +
            (relative && relative.delta !== null
              ? ` · factory ${pct(relative.factory!)} vs peers ${pct(relative.peers!)}`
              : ""),
        );
    }
    for (const v of versions)
      lines.push(
        `  Version ${v.version ?? "(unreported)"} · any blocker   ${rate(v.baseline.counts.blocked!, v.baseline.eligible)} → ${rate(v.recent.counts.blocked!, v.recent.eligible)}`,
      );
    lines.push("  " + status[drift.status]);
    for (const d of drift.shifts) {
      const label = metrics.find((m) => m.id === d.metric)!.label;
      lines.push(
        `  ${d.at} · ${label} ${d.direction} · ${pct(d.baselineRate)} → ${pct(d.recentRate)} · n=${d.before}/${d.after} · threshold ${(d.bound * 100).toFixed(1)} pp`,
      );
    }
  }
  lines.push("These signals cannot establish a defect or identify a factory update.");
  return lines;
}

function outcomeText(report: OutcomeReport, all: boolean) {
  const { days, through, overall, excluded, metrics } = report;
  const lines = [
    "",
    "Independent outcomes · " + days + " days after landing · through " + through,
    `${overall.total} mature · ${excluded.pending} pending · ${excluded.partial} partial · ${excluded.empty} empty`,
    ...(report.sameTestFixes
      ? [
          report.sameTestFixes.length + " possible fixes touching the same tests for review only.",
          ...(all
            ? report.sameTestFixes.flatMap((lead) =>
                lead.matches.map(
                  (m) =>
                    `  ${lead.commit} → ${lead.source} · ${m.ref}:${m.path}:${m.line} → ${m.laterRef}:${m.path}:${m.laterLine}`,
                ),
              )
            : []),
        ]
      : []),
    ...(report.github
      ? [
          "GitHub · " + report.github.repository + " · review candidate links before confirming defects.",
          ...(report.github.issueTrails.length
            ? [
                report.github.issueTrails.length + " PR → issue → closing PR chains for review only.",
                ...(all
                  ? report.github.issueTrails.map(
                      (t) => "  PR #" + t.pr + " → issue #" + t.issue + " → closing PR #" + t.closingPR,
                    )
                  : []),
              ]
            : []),
        ]
      : []),
    overall.complete
      ? "All mature landings have explicit defect assessments."
      : "Incomplete outcome coverage. Counts measure documented outcomes. Missing reports cannot establish absence of defects.",
    "Signal at landing · flagged vs unflagged · relative risk (RR)",
    "Baseline → recent from " +
      report.split +
      ". The shift scan can miss changes below 5 percentage points.",
  ];
  const ratio = (x: number | null) => (x === null ? "n/a" : x.toFixed(2));
  const h = report.holdout;
  const score = (x: number | null) => (x === null ? "n/a" : x.toFixed(5));
  lines.push(
    "",
    "Later holdout · " +
      h.train.total +
      " training · " +
      h.test.total +
      " later · " +
      h.purged +
      " overlapping follow-ups excluded · " +
      h.missingSize +
      " missing size",
    "  " + h.score,
    "  Pre-merge validation unknown for " +
      h.train.validation.unknown +
      " training and " +
      h.test.validation.unknown +
      " later landings.",
    "  CI failures are separate from production incidents. Path-only matching is a sensitivity check on mature landings.",
  );
  for (const endpoint of report.endpoints) {
    if (!all && !["defect", "ci-failure"].includes(endpoint.id)) continue;
    const result = h.endpoints[endpoint.id]!;
    lines.push(
      "  " +
        endpoint.label +
        " · size " +
        score(result.sizeOnly.brier) +
        " · size and validation " +
        score(result.sizeAndValidation.brier),
    );
    for (const [i, s] of result.sizeAndValidation.signals.entries()) {
      if (!all && s.metric !== "blocked") continue;
      const simple = result.sizeOnly.signals[i]!;
      const coarse = result.pathOnlySensitivity[i]!;
      lines.push(
        "    " +
          s.metric +
          " · gain over size " +
          score(simple.gain) +
          " (" +
          simple.status +
          ") · gain over size and validation " +
          score(s.gain) +
          " (" +
          s.status +
          ") · supported " +
          s.flagged.supported +
          "/" +
          s.flagged.total +
          " flagged and " +
          s.unflagged.supported +
          "/" +
          s.unflagged.total +
          " unflagged · path-only RR " +
          ratio(coarse.relativeRisk) +
          " (" +
          coarse.status +
          ")",
      );
    }
  }
  for (const group of [{ ...overall, id: "All landings", scope: "" }, ...report.groups]) {
    lines.push("", group.scope ? group.id + " · " + group.scope : group.id);
    const size = group.sizeBaseline;
    lines.push(
      `  Size baseline · ${size.measured} measured · ${size.unmeasured} unknown · ${size.training} training · ${size.heldOut} held out`,
    );
    if (size.byValidation.length)
      lines.push("  CI validation · " + size.byValidation.map((v) => v.result + " " + v.total).join(" · "));
    if (group.medianDaysToDefect !== null)
      lines.push("  Median time to first documented defect · " + ratio(group.medianDaysToDefect) + " days");
    for (const e of report.endpoints) {
      const trend = group.adjustment.rates[e.id]!;
      const benchmark = size.outcomes[e.id]!;
      const percent = (v: number | null) => (v === null ? "n/a" : (100 * v).toFixed(2) + "%");
      lines.push(
        `  ${e.label} · ${group.baseline.counts[e.id]! + group.recent.counts[e.id]!}/${group.total}` +
          ` · ${percent(trend.rawBaseline)} → ${percent(trend.rawRecent)}` +
          ` · similar work ${percent(trend.baseline)} → ${percent(trend.recent)}`,
      );
      if (all || e.id === "defect" || e.id === "reported") {
        lines.push(
          "    Size-only Brier score " +
            score(benchmark.sizeBrier) +
            " · Positive lift means lower prediction error",
        );
        if (all)
          for (const band of size.bands)
            lines.push("      " + band.band + " changed lines · " + rate(band.counts[e.id]!, band.total));
      }
      for (const p of group.comparisons[e.id]!) {
        if (!all && p.metric !== "blocked") continue;
        const label = metrics.find((m) => m.id === p.metric)!.label;
        const bySize = benchmark.signals[p.metric]!;
        const interval = p.interval95
          ? " (95% " + ratio(p.interval95.low) + "–" + ratio(p.interval95.high) + ")"
          : "";
        lines.push(
          `    ${label} · ${rate(p.flagged.positive, p.flagged.total)} vs ${rate(p.unflagged.positive, p.unflagged.total)} · RR ${ratio(p.relativeRisk)}${interval} · matched RR ${ratio(p.adjusted.relativeRisk)}` +
            " · size RR " +
            ratio(bySize.sizeAdjusted.relativeRisk) +
            (bySize.validationAdjusted
              ? " · size and CI RR " + ratio(bySize.validationAdjusted.relativeRisk)
              : "") +
            " · Brier lift " +
            score(bySize.lift) +
            (p.complete ? ` · precision ${ratio(p.precision)} · recall ${ratio(p.recall)}` : ""),
        );
      }
      if (all || e.id === "defect" || e.id === "reported") {
        const w = group.weakening[e.id]!;
        const show = (side: typeof w.weakening) => rate(side.positive, side.total);
        lines.push(
          `    Test weakening ${show(w.weakening)} · other blockers only ${show(w.otherBlocking)} · no blockers ${show(w.noBlocking)}`,
        );
      }
    }
    for (const d of group.drift.shifts)
      lines.push(
        `  Documented ${d.metric} shift · ${d.at} · ${pct(d.baselineRate)} → ${pct(d.recentRate)}`,
      );
  }
  if (all)
    for (const r of report.records)
      for (const e of r.events)
        lines.push(`  ${r.commit} · ${r.status} · ${e.kind} · ${e.confidence} · ${e.at} · ${e.source}`);
  return lines;
}
const shallowNote = (boundary: string) =>
  `Shallow clone. History ends at ${boundary.slice(0, 12)}. A landing behind it with a committer time in this period would be missing.`;

function readable(report: AuditReport, all: boolean) {
  const { summary: s, from, to, head, commits } = report;
  const lines = [
    "Unslop evidence audit   " + from + " through " + to,
    "First-parent history at " + head,
    s.commits + " commits, " + s.paths + " changed paths, " + s.skipped + " skipped",
    s.blocked +
      " with blocking findings, " +
      s.informationalOnly +
      " with information only, " +
      s.noFindings +
      " without findings",
    s.all.introduced +
      " findings, " +
      s.all.outstanding +
      " outstanding (" +
      s.blocking.outstanding +
      " blocking), " +
      s.all.resolved +
      " resolved, " +
      s.all.event +
      " events, " +
      s.all.unknown +
      " unknown",
  ];
  if (s.grouping) {
    const { openItems, groupedAssertions, groupedDeletions } = s.grouping;
    lines.push(
      `Full audit · ${openItems} open review item${openItems === 1 ? "" : "s"} · ` +
        `${groupedAssertions} assertion removal${groupedAssertions === 1 ? "" : "s"} grouped under ` +
        `${groupedDeletions} test deletion${groupedDeletions === 1 ? "" : "s"}`,
    );
  }
  lines.push("Profile " + report.profileDigest + " · Rules " + report.ruleset);
  if (s.byKind.ratchet) {
    const r = s.ratchets;
    lines.push(
      "Baselines · " +
        r.tightened +
        " tightened · " +
        r.loosened +
        " loosened · " +
        r.unchanged +
        " unchanged · " +
        r.added +
        " added",
    );
  }
  if (report.after) lines.push("Exclusive base " + report.after + " → inclusive head " + report.head);
  if (report.review) lines.push(...reviewText(report.review, all));
  if (report.flow) {
    const { overall, weekly, coverage } = report.flow;
    lines.push(
      "",
      "Weekly flow · " +
        weekly.length +
        " UTC weeks · " +
        overall.landings +
        " landings · " +
        overall.partial +
        " partial",
      "Product lines added " +
        overall.lines.productAdded +
        " · " +
        overall.lines.withoutTests +
        " without a test change in the same package",
      "Debt signals · " +
        overall.debt.introduced +
        " introduced · " +
        overall.debt.removed +
        " removed · net " +
        overall.debt.delta,
      "Weakening in a changed area · " +
        overall.coChange.landings +
        " landings · Direct imports of changed code in weakened test files · " +
        overall.coChange.directImportLandings +
        " landings · " +
        overall.exports.noImporter +
        " new exports with no observed importer · " +
        overall.duplication.added +
        " added duplicate blocks",
    );
    if (report.flow.survivalStatus === "not-measured")
      lines.push("Line survival and rework not measured (--no-survival).");
    for (const h of overall.survival)
      lines.push(
        h.days +
          " days · " +
          (h.share === null
            ? "no measured product lines"
            : h.retained + "/" + h.originated + " originated lines retained") +
          " · " +
          h.measured +
          "/" +
          h.mature +
          " mature landings measured",
      );
    if (coverage.peakMissingSources || coverage.unavailable || coverage.clockReversals)
      lines.push(
        "Check flow coverage · " +
          coverage.peakMissingSources +
          " unavailable sources at peak" +
          (coverage.unavailable === null
            ? ""
            : " · " +
              coverage.unavailable +
              " missing line histories · " +
              coverage.clockReversals +
              " clock reversals"),
      );
    lines.push("Use --flow --summary for weekly factory totals and --flow --json for individual landings.");
  }
  if (report.testClaims) {
    const { supported, discrepancies, unknown, items } = report.testClaims;
    lines.push(
      "Test addition claims · " +
        supported +
        " supported · " +
        discrepancies +
        " discrepancies · " +
        unknown +
        " unknown",
    );
    for (const item of items)
      if (all || item.status !== "supported")
        lines.push(
          "  PR #" + item.pr + " · " + item.commit.slice(0, 12) + " · " + item.status + " · " + item.reason,
        );
  }
  if (s.skipped) lines.push("Partial coverage. See --json or --html for omitted paths.");
  if (report.shallowBoundary) lines.push(shallowNote(report.shallowBoundary));
  const net = report.endpoints;
  if (net.head) {
    lines.push(
      "Changed files between " + (net.base?.slice(0, 12) ?? "empty tree") + " and " + net.head.slice(0, 12),
      "  " + countsText(net),
    );
    if (net.gaps)
      lines.push("Timestamp gaps. Endpoint counts include intervening commits outside the selection.");
    if (net.incomplete) lines.push("Partial endpoint counts. Check skipped paths and parse errors.");
    if (all) for (const p of net.packages) lines.push("  " + p.name + " · " + countsText(p));
  }
  if (report.factories) lines.push(...factoryText(report.factories, all));
  if (report.outcomes) lines.push(...outcomeText(report.outcomes, all));
  if (all) {
    lines.push(
      "",
      "Historical blocking signals by eligible commit",
      "Rule                             Affected Eligible Unknown    Rate",
    );
    for (const row of report.ruleCalibration)
      lines.push(
        row.rule.padEnd(33) +
          [row.affected, row.eligible, row.unknown].map((n) => String(n).padStart(8)).join("") +
          (row.rate === null ? "n/a" : (row.rate * 100).toFixed(1) + "%").padStart(8) +
          "  " +
          row.basis,
      );
    lines.push(
      "Each commit counts once per rule. Unknown comparisons are excluded. Severity is unchanged.",
    );
  }
  if (s.all.introduced) lines.push("", "Rule                                 Found     Open   Resolved");
  for (const [kind, t] of Object.entries(s.byKind))
    lines.push(
      kind.padEnd(33) +
        [t.introduced, t.outstanding, t.resolved].map((n) => String(n).padStart(9)).join(""),
    );
  const sample = [...commits].reverse().filter((c) => c.findings.length || (all && c.counts.files.length));
  let shown = 0;
  for (const c of sample) {
    if (!all && (report.review || shown >= 10)) break;
    const groups = new Map(c.lossGroups?.map((g) => [g.deletion, g.assertions.length]));
    const nested = new Set(c.lossGroups?.flatMap((g) => g.assertions));
    const findings = all
      ? c.findings
      : c.findings
          .filter((f) => f.status === "outstanding" && f.severity === "blocking" && !nested.has(f.id))
          .slice(0, Math.max(0, 10 - shown));
    if (!all && !findings.length) continue;
    const f = c.factory;
    const label = f
      ? "  [" + (f.id ?? "unassigned: " + f.source) + (f.version ? " " + f.version : "") + "]"
      : "";
    const details = f
      ? " · " +
        [
          f.scope ?? (f.id ? "factory" : undefined),
          f.source,
          c.factoryConfidence,
          f.contributors?.map((x) => x.id).join(", "),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    lines.push(
      "",
      c.commit.slice(0, 12) + "  " + c.committedAt + "  " + c.author + label + "  " + c.subject + details,
    );
    const counts = c.counts;
    if (counts.files.length) {
      lines.push(
        "  " + countsText(counts) + (counts.incomplete ? " · partial" : ""),
        "  Assertions · " +
          Object.entries(counts.assertions)
            .map(([kind, n]) => n + " " + kind)
            .join(" · "),
      );
      for (const note of counts.context) lines.push("  " + note);
      for (const path of counts.concentrated)
        lines.push("  Review first · at least half the tests removed in " + path);
      if (all) {
        for (const p of counts.packages) lines.push("  " + p.name + " · " + countsText(p));
        for (const file of counts.files) {
          lines.push(
            "    " + file.path + " · " + countsText(file) + (file.incomplete ? " · parse errors" : ""),
          );
          for (const note of file.context) lines.push("      " + note);
        }
      }
    }
    for (const f of findings) {
      const where = f.path + (f.line ? ":" + f.line + (f.side === "before" ? " (parent)" : "") : "");
      lines.push(
        "  [" +
          f.severity +
          " / " +
          f.status +
          "] " +
          f.kind +
          "  " +
          where +
          (f.output === "<file>" ? "" : "  " + f.output) +
          (f.currentPath ? "  moved to " + f.currentPath : "") +
          (f.resolvedBy ? "  → " + f.resolvedBy.slice(0, 12) : ""),
      );
      const count = groups.get(f.id);
      if (count)
        lines.push(`    Includes ${count} open assertion removal${count === 1 ? "" : "s"} in this test.`);
      if (f.review)
        lines.push(
          "    " +
            f.review.confidence +
            " · " +
            (f.review.subject ? f.review.subject + " · " : "") +
            f.review.reason,
        );
      shown++;
    }
  }
  if (report.review && !all) lines.push("Use --all, --html or --json to inspect every underlying finding.");
  else if (shown < s.all.introduced)
    lines.push(
      "",
      "Showing " +
        shown +
        " recent " +
        (s.grouping ? "open review items" : "outstanding blockers") +
        ". Use --all, --html or --json for the full report.",
    );
  lines.push("Resolved means the signal disappeared on recheck. Confirm the behavior in review.");
  return lines
    .map((line) => line.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " "))
    .join("\n");
}
function progress(
  label: string,
  enabled: boolean,
  cache?: ReturnType<typeof auditCache>,
): AuditProgress | undefined {
  if (!enabled) return;
  const start = Date.now();
  let last = 0;
  return (stage, done, total, cached) => {
    const now = Date.now();
    const counted = stage === "evidence" || stage === "survival" || stage === "source";
    if (counted && done && done < total && now - last < 2000) return;
    last = now;
    const detail = counted
      ? " · " +
        done +
        "/" +
        total +
        (stage === "evidence" ? " landings" : " files") +
        (cache ? " · " + cached + " cached" : "")
      : "";
    const stats = stage === "evidence" && cache?.stats;
    const totals = stats
      ? " · cache hits " + stats.hits + " · misses " + stats.misses + " · reused rechecks " + stats.rechecks
      : "";
    console.error(
      "[unslop] " +
        label +
        " · " +
        stage +
        detail +
        totals +
        " · " +
        Math.floor((now - start) / 1000) +
        "s",
    );
  };
}

export function auditMain(args: string[]) {
  const string = { type: "string" } as const,
    flag = { type: "boolean" } as const;
  try {
    const { values: v } = parseArgs({
      args,
      options: {
        repo: string,
        head: string,
        profile: string,
        after: string,
        "previous-after": string,
        review: flag,
        "net-loss-only": flag,
        "exclude-commit": { ...string, multiple: true },
        "exclude-path": { ...string, multiple: true },
        "include-path": { ...string, multiple: true },
        "exclude-merges": flag,
        "review-declarations": string,
        top: string,
        since: string,
        from: string,
        to: string,
        protect: { ...string, multiple: true },
        unprotect: { ...string, multiple: true },
        factories: flag,
        "known-agents": flag,
        "factory-map": string,
        "github-prs": string,
        "ci-records": string,
        "attribution-only": flag,
        cache: string,
        flow: flag,
        "no-survival": flag,
        "no-progress": flag,
        outcomes: string,
        "git-outcomes": flag,
        "same-test-fixes": flag,
        "github-outcomes": string,
        "review-threads": string,
        "follow-up-days": string,
        "compare-from": string,
        json: flag,
        progress: flag,
        summary: flag,
        "cache-dir": string,
        html: flag,
        github: string,
        hostname: string,
        all: flag,
        help: flag,
        "fail-on-open": flag,
      },
    });
    if (v.help) return console.log(usage);
    requireThat(!v["no-survival"] || v.flow, "no-survival-requires-flow");
    requireThat(!(v.progress && v["no-progress"]), "choose-one-progress-mode");
    const showProgress = !!v.progress || (!!process.stderr.isTTY && !v["no-progress"]);
    requireThat(v.cache === undefined || v["cache-dir"] === undefined, "choose-one-cache-directory");
    requireThat([v.json, v.html, v.all].filter(Boolean).length <= 1, "choose-one-audit-format");
    requireThat(!v.summary || (!v.html && !v.all), "choose-one-audit-format");
    requireThat(
      v.github === undefined ||
        ((v.html || v.review) &&
          /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(v.github) &&
          !v.github.endsWith("/.") &&
          !v.github.endsWith("/..")),
      "use-github-owner-repo-with-html",
    );
    requireThat(!v["net-loss-only"] || v.review, "net-loss-only-needs-review");
    requireThat(v["review-declarations"] === undefined || v.review, "declarations-need-review");
    requireThat(
      v.review ||
        (!v["exclude-commit"] && !v["exclude-path"] && !v["include-path"] && !v["exclude-merges"]),
      "exclusions-need-review",
    );
    const scope = reviewScope(
      v["exclude-commit"],
      v["exclude-path"],
      v["include-path"],
      v["exclude-merges"],
    );
    requireThat(v["review-threads"] === undefined || v.review, "review-threads-need-review");
    requireThat(
      v.top === undefined || (v.review && /^(?:[1-9]\d?|100)$/.test(v.top)),
      "use-top-1-to-100-with-review",
    );
    requireThat(
      v["previous-after"] === undefined || (v.review && v.after !== undefined),
      "previous-after-needs-review-and-after",
    );
    requireThat(
      v.after === undefined || [v.since, v.from, v.to].every((x) => x === undefined),
      "choose-after-or-time-window",
    );
    const repo = resolve(v.repo ?? ".");
    const declarations =
      v["review-declarations"] === undefined
        ? undefined
        : loadReviewDeclarations(repo, v["review-declarations"]);
    const range = v.after === undefined ? undefined : revisionWindow(repo, v.head ?? "HEAD", v.after);
    const pinned = !range && v.head !== undefined && v.to === undefined && v.from === undefined;
    const head = range?.tip ?? (pinned ? resolveHead(repo, v.head!) : (v.head ?? "HEAD"));
    const window =
      range?.window ??
      auditWindow(
        { ...v, since: v.since ?? (v.review && v.from === undefined ? "7d" : undefined) },
        pinned ? commitTime(repo, head) * 1000 : undefined,
      );
    const map = v["factory-map"];
    const split = v["compare-from"] === undefined ? undefined : auditInstant(v["compare-from"]);
    requireThat(
      split === undefined || (split > window.from && split <= window.to),
      "invalid-factory-split",
    );
    const input = (path?: string): unknown =>
      path === undefined ? undefined : JSON.parse(readFileSync(path, "utf8"));
    const profile = loadProfile(
      repo,
      v["attribution-only"] ? undefined : v.profile,
      v.protect,
      v.unprotect,
    );
    const attribution = parseAttribution(
      map === undefined ? {} : input(map),
      {
        github: input(v["github-prs"]),
        ci: input(v["ci-records"]),
        knownAgents: v["known-agents"],
      },
      profile.policyCleanup.labels,
    );
    const outcomes =
      v.outcomes !== undefined ||
      v["git-outcomes"] ||
      v["same-test-fixes"] ||
      v["github-outcomes"] !== undefined ||
      v["follow-up-days"] !== undefined
        ? outcomeOptions(
            v["follow-up-days"],
            !!v["git-outcomes"],
            input(v.outcomes),
            input(v["github-outcomes"]),
            !!v["same-test-fixes"],
          )
        : undefined;
    requireThat(
      !v.github || !outcomes?.github || outcomes.github.repository.toLowerCase() === v.github.toLowerCase(),
      "github-outcome-repository-mismatch",
    );
    const threads =
      v["review-threads"] === undefined
        ? undefined
        : parseReviewThreads(input(v["review-threads"]), outcomes?.github, attribution.github);
    const github = v.github ?? outcomes?.github?.repository ?? threads?.repository;
    const hostname = v.hostname?.toLowerCase() ?? outcomes?.github?.hostname ?? threads?.hostname;
    if (threads)
      requireThat(
        threads.repository.toLowerCase() === github?.toLowerCase() && threads.hostname === hostname,
        "review-thread-scope-mismatch",
      );
    requireThat(hostname === undefined || (github && validHostname(hostname)), "invalid-github-hostname");
    requireThat(
      !outcomes?.github ||
        v.hostname === undefined ||
        hostname === (outcomes.github.hostname ?? "github.com"),
      "github-outcome-hostname-mismatch",
    );
    if (v["attribution-only"]) {
      requireThat(
        !v.html &&
          !v.flow &&
          !v.summary &&
          !v["fail-on-open"] &&
          !v.protect &&
          !v.unprotect &&
          v.profile === undefined &&
          v.cache === undefined &&
          !v.review &&
          v["cache-dir"] === undefined &&
          !outcomes,
        "attribution-only-skips-evidence",
      );
      if (showProgress) console.error("[unslop] Attribution · history");
      const { tip, rows, shallowBoundary } = history(repo, head, window, attribution, "attribution");
      if (showProgress) console.error("[unslop] Attribution · " + rows.length + " landings");
      const report = coverageReport(
        rows,
        window,
        split ?? window.from + Math.floor((window.to - window.from + 1) / 2),
        attribution.markers,
      );
      const result = {
        attributionOnly: true,
        after: v.after,
        head: tip,
        ...(shallowBoundary && { shallowBoundary }),
        from: iso(window.from),
        to: iso(window.to),
        ...report,
        landings: rows.map(({ commit, committedAt, factory, validation }) => ({
          commit,
          committedAt,
          factory,
          ...(validation && { validation }),
          factoryConfidence: confidence(factory!),
        })),
      };
      console.log(
        v.json
          ? JSON.stringify(result)
          : [
              "Attribution only · no content checks · " + tip,
              ...(shallowBoundary ? [shallowNote(shallowBoundary)] : []),
              ...monitoring(report, true),
              ...report.assignment.contributors.map(
                (c) => `Mapped co-author ${c.id} · ${c.scope} · ${c.baseline} → ${c.recent} landings`,
              ),
              ...(v.all
                ? result.landings.map(({ commit, factory: f, factoryConfidence }) =>
                    [
                      commit.slice(0, 12),
                      f?.id ?? f?.source,
                      f?.id && (f.scope ?? "factory"),
                      f?.source,
                      factoryConfidence,
                      f?.contributors?.map((c) => c.id).join(", "),
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  )
                : []),
            ].join("\n"),
      );
      return;
    }
    const factories =
      outcomes ||
      v.flow ||
      v.factories ||
      v["known-agents"] ||
      map !== undefined ||
      split !== undefined ||
      v["github-prs"] !== undefined ||
      v["ci-records"] !== undefined
        ? { attribution, split, outcomes }
        : undefined;
    const cacheDir = v.cache ?? v["cache-dir"];
    const cache = cacheDir === undefined ? undefined : auditCache(repo, cacheDir);
    const options = { scope, ...profile, cache };
    const report: AuditReport = audit(repo, head, window, profile.protect, factories, {
      ...options,
      flow: v.flow,
      survival: !v["no-survival"],
      flowDetails: !!v.json && !v.summary,
      progress: progress("Current", showProgress, cache),
    });
    if (hostname) report.hostname = hostname;
    if (v.review)
      report.review = weeklyReview(
        report,
        repo,
        window,
        {
          scope,
          top: Number(v.top ?? 10),
          threads,
          github,
          hostname,
          previousAfter: v["previous-after"],
          declarations,
          netLossOnly: v["net-loss-only"],
        },
        (tip, range) =>
          audit(repo, tip, range, profile.protect, undefined, {
            ...options,
            progress: progress("Previous", showProgress, cache),
          }),
      );
    if (showProgress) console.error("[unslop] Writing report");
    console.log(
      v.summary
        ? JSON.stringify(summaryReport(report))
        : v.json
          ? JSON.stringify(report)
          : v.html
            ? htmlReport(report, github, hostname)
            : readable(report, !!v.all),
    );
    if (v["fail-on-open"] && report.summary.blocking.outstanding) process.exitCode = 1;
  } catch (error) {
    const code = error instanceof LineError ? error.code : "invalid-input-or-unreadable-history";
    console.error(JSON.stringify({ error: code, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) auditMain(process.argv.slice(2));
