import { requireThat } from "../core.js";
import type { Attribution } from "./attribution.js";
import { detectDrift, type Sample } from "./drift.js";
import { iso, type Window } from "./history.js";

// Partition inclusive Git seconds. Each landing belongs to exactly one bin.
export function intervals({ from, to }: Window) {
  const seconds = to - from + 1;
  const n = Math.min(8, seconds);
  const start = (i: number) => from + Math.floor((seconds * i) / n);
  return Array.from({ length: n }, (_, i) => ({ from: iso(start(i)), to: iso(start(i + 1) - 1) }));
}

type Row = { committedAt: string; factory?: Attribution };
type Bucket = { total: number; counts: Record<string, number> };
const bucket = (): Bucket => ({ total: 0, counts: {} });

function monitor(
  rows: Row[],
  window: Window,
  split: number,
  markers: string[],
  tests: number,
  global: boolean,
) {
  const baseline = bucket(),
    recent = bucket();
  const timeline = intervals(window).map((bin) => ({ ...bin, ...bucket() }));
  const samples: Sample[] = [];
  const names = new Set(global ? ["assigned", "conflict", "disputed"] : ["version"]);
  for (const key of markers) names.add("marker:" + key);
  for (const { committedAt, factory: a } of rows) {
    requireThat(a, "missing-factory-attribution");
    const time = Date.parse(committedAt) / 1000;
    const bin = timeline.find((t) => committedAt >= t.from && committedAt <= t.to);
    requireThat(bin, "landing-outside-window");
    const signals: string[] = [];
    if (global && a.id !== null) signals.push("assigned", "scope:" + (a.scope ?? "factory"));
    if (a.id !== null) signals.push("source:" + a.source);
    if (a.source === "conflict") signals.push("conflict");
    if (a.disputed) signals.push("disputed");
    if (a.version !== null) signals.push("version");
    if (a.pr !== undefined) signals.push("pull-request");
    for (const key of a.markers ?? []) signals.push("marker:" + key);
    for (const stats of [time < split ? baseline : recent, bin]) {
      stats.total++;
      for (const key of signals) {
        names.add(key);
        stats.counts[key] = (stats.counts[key] ?? 0) + 1;
      }
    }
    // Here the change of labels IS the signal. Do not stratify by the
    // attribution source or exclude partial, empty or unknown landings.
    samples.push({ time, stratum: "all", signals });
  }
  const metrics = [...names].sort();
  for (const stats of [baseline, recent, ...timeline]) for (const key of metrics) stats.counts[key] ??= 0;
  return { baseline, recent, timeline, metrics, drift: detectDrift(samples, metrics, tests) };
}

// Within an independently identified group, losing a marker can be visible
// even when the overall assignment rate is unchanged.
export function coverageReport(rows: Row[], window: Window, split: number, markers: string[] = []) {
  const grouped = new Map<string, { scope: NonNullable<Attribution["scope"]>; rows: Row[] }>();
  for (const row of rows) {
    const a = row.factory;
    requireThat(a, "missing-factory-attribution");
    if (a.id === null) continue;
    const scope = a.scope ?? "factory";
    const group = grouped.get(a.id) ?? { scope, rows: [] };
    requireThat(scope === group.scope, "mixed-attribution-scopes");
    group.rows.push(row);
    grouped.set(a.id, group);
  }
  const tests = grouped.size + 1;
  return {
    split: iso(split),
    monitor: monitor(rows, window, split, markers, tests, true),
    groups: [...grouped]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, g]) => ({
        id,
        scope: g.scope,
        monitor: monitor(g.rows, window, split, markers, tests, false),
      })),
  };
}
export type CoverageReport = ReturnType<typeof coverageReport>;
