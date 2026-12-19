import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { LineError, requireThat } from "./core.js";
import { auditInstant, auditWindow } from "./audit/history.js";
import { parseAttribution } from "./audit/attribution.js";
import type { FactoryReport } from "./audit/factories.js";
import { audit, type AuditReport } from "./audit/report.js";
import { htmlReport } from "./audit/html.js";

const usage = [
  "unslop audit [--repo DIR] [--head REV] [--since 2d | --from DATE] [--to DATE]",
  "             [--protect GLOB ...] [--json | --html [--github OWNER/REPO] | --all]",
  "             [--factories] [--factory-map FILE] [--compare-from DATE] [--fail-on-open]",
  "Reads committed first-parent history only. Defaults to HEAD and the last 48 hours.",
  "Use a positive number of hours, days or weeks, such as 24h, 2d or 1w.",
  "Dates include the whole UTC day. Timestamps require Z or a UTC offset.",
  "Repeat --protect to flag changes to additional repository-relative paths throughout the window.",
  "Use --factories to compare attributed landings and look for sustained shifts, with or without versions.",
  "--factory-map reads a caller-supplied JSON map. --compare-from starts the recent period (default midpoint).",
  "Either option enables --factories. Detected shifts are advisory and never affect exit codes.",
  "Use --all for every finding in text, --json for data or --html for a standalone report.",
  "By default a completed report exits 0. --fail-on-open exits 1 on outstanding blockers.",
].join("\n");

function factoryText(report: FactoryReport, all: boolean) {
  const { coverage: c, groups, split, metrics, byPeriod } = report;
  const lines = [
    "",
    "Factory comparisons · advisory",
    `${c.attributed}/${c.total} attributed · ${c.eligible} eligible · ${c.unknown} unknown · ${c.conflict} conflicting · ${c.disputed} disputed records`,
    `${c.partial} partially scanned · ${c.empty} without content changes · rules ${report.ruleset.slice(0, 12)}`,
    "Raw rates per eligible landing. Recent period starts " + split,
    `Eligible landings · baseline ${byPeriod.baseline.eligible}/${byPeriod.baseline.total} · recent ${byPeriod.recent.eligible}/${byPeriod.recent.total}`,
  ];
  const pct = (n: number) => (100 * n).toFixed(1) + "%";
  const rate = (n: number, total: number) => (total ? `${n}/${total} (${pct(n / total)})` : "no data");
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
    lines.push("", id + " · " + provenance);
    for (const metric of metrics) {
      const a = baseline.counts[metric.id]!,
        b = recent.counts[metric.id]!;
      if (all || metric.id === "blocked" || a || b)
        lines.push(`  ${metric.label}   ${rate(a, baseline.eligible)} → ${rate(b, recent.eligible)}`);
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
  if (s.skipped) lines.push("Partial coverage. See --json or --html for omitted paths.");
  if (report.factories) lines.push(...factoryText(report.factories, all));
  if (s.all.introduced) lines.push("", "Rule                                 Found     Open   Resolved");
  for (const [kind, t] of Object.entries(s.byKind))
    lines.push(
      kind.padEnd(33) +
        [t.introduced, t.outstanding, t.resolved].map((n) => String(n).padStart(9)).join(""),
    );
  const sample = [...commits].reverse().filter((c) => c.findings.length);
  let shown = 0;
  for (const c of sample) {
    const findings = all
      ? c.findings
      : c.findings
          .filter((f) => f.status === "outstanding" && f.severity === "blocking")
          .slice(0, Math.max(0, 10 - shown));
    if (!findings.length) continue;
    const f = c.factory;
    const label = f ? "  [" + (f.id ?? f.source) + (f.version ? " " + f.version : "") + "]" : "";
    lines.push(
      "",
      c.commit.slice(0, 12) + "  " + c.committedAt + "  " + c.author + label + "  " + c.subject,
    );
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
      shown++;
    }
  }
  if (shown < s.all.introduced)
    lines.push(
      "",
      "Showing " + shown + " recent outstanding blockers. Use --all, --html or --json for the full report.",
    );
  lines.push("Resolved means the signal disappeared on recheck. Confirm the behavior in review.");
  return lines
    .map((line) => line.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " "))
    .join("\n");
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
        since: string,
        from: string,
        to: string,
        protect: { ...string, multiple: true },
        factories: flag,
        "factory-map": string,
        "compare-from": string,
        json: flag,
        html: flag,
        github: string,
        all: flag,
        help: flag,
        "fail-on-open": flag,
      },
    });
    if (v.help) return console.log(usage);
    requireThat([v.json, v.html, v.all].filter(Boolean).length <= 1, "choose-one-audit-format");
    requireThat(
      v.github === undefined ||
        (v.html &&
          /^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(v.github) &&
          !v.github.endsWith("/.") &&
          !v.github.endsWith("/..")),
      "use-github-owner-repo-with-html",
    );
    const window = auditWindow(v);
    const map = v["factory-map"];
    const split = v["compare-from"] === undefined ? undefined : auditInstant(v["compare-from"]);
    requireThat(
      split === undefined || (split > window.from && split <= window.to),
      "invalid-factory-split",
    );
    const factories =
      v.factories || map !== undefined || split !== undefined
        ? {
            attribution: parseAttribution(map === undefined ? {} : JSON.parse(readFileSync(map, "utf8"))),
            split,
          }
        : undefined;
    const report = audit(resolve(v.repo ?? "."), v.head ?? "HEAD", window, v.protect, factories);
    console.log(
      v.json ? JSON.stringify(report) : v.html ? htmlReport(report, v.github) : readable(report, !!v.all),
    );
    if (v["fail-on-open"] && report.summary.blocking.outstanding) process.exitCode = 1;
  } catch (error) {
    const code = error instanceof LineError ? error.code : "invalid-input-or-unreadable-history";
    console.error(JSON.stringify({ error: code, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) auditMain(process.argv.slice(2));
