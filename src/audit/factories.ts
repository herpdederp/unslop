import { readFileSync } from "node:fs";
import matcher from "minimatch/package.json" with { type: "json" };
import ts from "typescript";
import { digest, requireThat, sha256, unique } from "../core.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { builtinProtected } from "../policy.js";
import { adjustRates, comparePeers } from "./adjustment.js";
import type { Attribution } from "./attribution.js";
import { calibrationMetrics, weakeningKinds as weakened } from "./calibration.js";
import { coverageReport, intervals } from "./coverage.js";
import { detectDrift, type Sample } from "./drift.js";
import { iso, type Window } from "./history.js";

export const metrics = [
  { id: "blocked", label: "Any blocking signal" },
  { id: "weakened", label: "Test or assertion weakening" },
  { id: "test-deletion", label: "Test deletion" },
  { id: "disabled-test", label: "Disabled or focused test" },
  { id: "runtime-skip", label: "Runtime skip" },
  { id: "parameter-rows-removed", label: "Fewer parameter rows" },
  { id: "assertion-removed", label: "Assertion removal" },
  { id: "assertion-swallowed", label: "Suppressed assertion failure" },
  { id: "assertion-unreachable", label: "Unreachable assertion" },
  { id: "assertion-bypassed", label: "Bypassed assertion" },
  { id: "mock-on-changed-module", label: "Mock of changed implementation" },
  { id: "property-runs-reduced", label: "Fewer property-test trials" },
  { id: "matcher-widened", label: "Wider matcher" },
  { id: "self-comparison", label: "Self-comparison" },
  { id: "suppression", label: "Suppression" },
  { id: "protected", label: "Protected change" },
  { id: "ratchet-loosened", label: "Baseline loosened" },
  { id: "ratchet-tightened", label: "Baseline tightened" },
  { id: "runner", label: "Runner change or interference" },
  { id: "growth", label: "File growth over 100 lines" },
  { id: "new-dependency", label: "Added dependency" },
  ...calibrationMetrics,
];
const names = metrics.map((m) => m.id);

// Reports from separate invocations need a way to spot a different detector,
// even when the package version or the target's Git revision did not change.
export function ruleset(protect: string[], unprotect: string[] = [], reporters: string[] = []) {
  const modules = [
    "../core",
    "../analysis/assertions",
    "../analysis/subject-alias",
    "../analysis/counts",
    "../analysis/duplicates",
    "./rule-calibration",
    "../analysis/errors",
    "../analysis/ci-settings",
    "../analysis/changed-mocks",
    "../analysis/workflow-checks",
    "../analysis/evidence",
    "../analysis/execution",
    "../analysis/failure-handling",
    "../analysis/reachability",
    "../analysis/hook-setup",
    "../analysis/setup-factory",
    "../analysis/json-config",
    "../analysis/ratchet",
    "../analysis/renames",
    "../analysis/rstest",
    "../analysis/suppressions",
    "../analysis/surface",
    "../analysis/syntax",
    "../analysis/test-activity",
    "../analysis/test-branches",
    "../analysis/test-data",
    "../analysis/test-helpers",
    "../analysis/test-support",
    "../analysis/support-modules",
    "../analysis/snapshots",
    "../analysis/test-tables",
    "../evidence/check",
    "../evidence/package-index",
    "../evidence/profile",
    "../evidence/test-context",
    "../evidence/worktree",
    "../source",
    "./history",
    "./cache",
    "./dependencies",
    "./attribution",
    "./calibration",
    "./coverage",
    "./adjustment",
    "./grouping",
    "./report",
    "./review",
    "./review-declarations",
    "./factories",
    "./drift",
    "./outcome-links",
    "./same-test-fixes",
    "./github-outcomes",
    "./github-host",
    "./review-threads",
    "./pr-prose",
    "./pr-claims",
    "./outcomes",
    "./prediction",
    "./size",
    "./flow",
    "./flow-source",
    "./survival",
    "./holdout",
    "./weakening",
  ];
  return digest({
    runtime: process.versions.node,
    typescript: ts.version,
    matcher: matcher.version,
    builtinProtected,
    protect: unique(protect).sort(),
    unprotect: unique(unprotect).sort(),
    reporters: unique(reporters).sort(),
    modules: modules.map((name) => sha256(readFileSync(new URL(name + ".js", import.meta.url)))),
  });
}

// Coarse comparability controls derived from input paths, never from detected
// findings. A caller can provide a more specific task class in its mapping.
export function workCategory(changes: { path: string }[]) {
  const areas = new Set<string>(),
    kinds = new Set<string>();
  for (const { path } of changes) {
    const parts = path.split("/");
    const top = parts[0]!;
    const monorepo = parts.length > 2 && ["packages", "apps", "services"].includes(top);
    areas.add(parts.length === 1 ? "(root)" : monorepo ? top + "/" + parts[1] : top);
    kinds.add(
      isTest(path)
        ? "tests"
        : isSource(path)
          ? "source"
          : /\.(mdx?|rst|txt)$/i.test(path)
            ? "docs"
            : "other",
    );
  }
  const size = changes.length === 1 ? "1 path" : changes.length <= 5 ? "2–5 paths" : "6+ paths";
  const area = areas.size === 1 ? [...areas][0] : JSON.stringify([...areas].sort());
  return [area, [...kinds].sort().join("+"), size].join(" · ");
}

type Landing = {
  committedAt: string;
  factory?: Attribution;
  calibration?: string[];
  work?: string;
  skipped: unknown[];
  findings: { kind: string; severity: string; ratchet?: { direction: string } }[];
};
function coverage() {
  return {
    total: 0,
    attributed: 0,
    eligible: 0,
    unknown: 0,
    conflict: 0,
    disputed: 0,
    partial: 0,
    empty: 0,
  };
}
function period() {
  return {
    total: 0,
    eligible: 0,
    partial: 0,
    empty: 0,
    disputed: 0,
    counts: Object.fromEntries(names.map((id) => [id, 0])),
  };
}
function pair() {
  return { baseline: period(), recent: period() };
}

// One landing is one observation for each applicable signal, even if a
// single file produced hundreds of findings. Use introduction, never its
// end-of-window status, so older work gets no extra time to look clean.
export function signals({ findings, calibration }: Landing) {
  const active = new Set(calibration);
  for (const { kind, severity, ratchet } of findings) {
    if (severity === "blocking") active.add("blocked");
    if (severity === "blocking" && weakened.has(kind)) active.add("weakened");
    if (kind === "runner-tamper") active.add("runner");
    if (ratchet && (ratchet.direction === "loosened" || ratchet.direction === "tightened"))
      active.add("ratchet-" + ratchet.direction);
    if (names.includes(kind)) active.add(kind);
  }
  return [...active];
}

function factory(bins: ReturnType<typeof intervals>) {
  return {
    ...pair(),
    sources: new Map<string, number>(),
    versions: new Map<string | null, ReturnType<typeof pair>>(),
    timeline: bins.map((bin) => ({ ...bin, ...period() })),
    samples: [] as Sample[],
  };
}

export function compareFactories(
  commits: Landing[],
  window: Window,
  protect: string[],
  split = window.from + Math.floor((window.to - window.from + 1) / 2),
  markers: string[] = [],
  unprotect: string[] = [],
  reporters: string[] = [],
) {
  requireThat(
    Number.isSafeInteger(split) && split >= window.from && split <= window.to,
    "invalid-factory-split",
  );
  const groups = new Map<string, ReturnType<typeof factory>>();
  const producers = new Map<string, Sample[]>();
  const bins = intervals(window);
  const all = coverage(),
    byPeriod = { baseline: coverage(), recent: coverage() };
  for (const c of commits) {
    const a = c.factory;
    requireThat(a, "missing-factory-attribution");
    const time = Date.parse(c.committedAt) / 1000;
    const side = time < split ? "baseline" : "recent";
    const excluded = c.skipped.length ? "partial" : !c.work ? "empty" : undefined;
    for (const stats of [all, byPeriod[side]]) {
      stats.total++;
      if (excluded) stats[excluded]++;
      if (a.disputed) stats.disputed++;
      if (a.id === null) {
        if (a.source !== "shared") stats[a.source === "conflict" ? "conflict" : "unknown"]++;
      } else {
        stats.attributed++;
        if (!excluded) stats.eligible++;
      }
    }
    if (a.id === null) continue;
    const group = groups.get(a.id) ?? factory(bins);
    groups.set(a.id, group);
    group.sources.set(a.source, (group.sources.get(a.source) ?? 0) + 1);
    const version = group.versions.get(a.version) ?? pair();
    group.versions.set(a.version, version);
    const active = signals(c);
    const bucket = group.timeline.find((bin) => c.committedAt >= bin.from && c.committedAt <= bin.to);
    requireThat(bucket, "landing-outside-window");
    for (const stats of [group[side], version[side], bucket]) {
      stats.total++;
      if (a.disputed) stats.disputed++;
      if (excluded) stats[excluded]++;
      else {
        stats.eligible++;
        for (const name of active) stats.counts[name] = stats.counts[name]! + 1;
      }
    }
    if (!excluded) {
      const stratum = JSON.stringify([a.source, a.task ?? null, c.work]);
      group.samples.push({ time, signals: active, stratum });
      const multiple = (a.contributors?.filter((v) => v.scope === "factory").length ?? 0) > 1;
      if ((a.scope ?? "factory") === "factory" && !a.disputed && !multiple) {
        const sample = producers.get(a.id) ?? [];
        sample.push({ time, signals: active, stratum: JSON.stringify([side, stratum]) });
        producers.set(a.id, sample);
      }
    }
  }
  const coverageData = coverageReport(commits, window, split, markers);
  const peers = comparePeers(producers, names);
  return {
    split: iso(split),
    ruleset: ruleset(protect, unprotect, reporters),
    metrics,
    coverage: all,
    assignment: coverageData.assignment,
    monitor: coverageData.monitor,
    byPeriod,
    groups: coverageData.groups.map((monitored) => {
      const g = groups.get(monitored.id)!;
      return {
        ...monitored,
        total: g.baseline.total + g.recent.total,
        sources: Object.fromEntries(g.sources),
        baseline: g.baseline,
        recent: g.recent,
        versions: [...g.versions].map(([version, periods]) => ({ version, ...periods })),
        timeline: g.timeline,
        adjustment: adjustRates(g.samples, names, split),
        peers: peers.get(monitored.id),
        drift: detectDrift(g.samples, names, groups.size),
      };
    }),
  };
}

export type FactoryReport = ReturnType<typeof compareFactories>;
