import { requireThat } from "../core.js";
import { iso } from "./history.js";

export type Sample = { time: number; stratum: string; signals: string[] };
type Shift = {
  metric: string;
  at: string;
  direction: "higher" | "lower";
  before: number;
  after: number;
  baselineRate: number;
  recentRate: number;
  delta: number;
  bound: number;
  overlap: number;
};
export type Drift = {
  status: "insufficient" | "incomparable" | "no-shift" | "shift";
  candidates: number;
  shifts: Shift[];
};

// Choose cuts from dates and counts alone. Never split simultaneous landings,
// including when checking for persistence in the two halves of the recent work.
function cuts(rows: Sample[]) {
  const n = rows.length;
  function nearest(low: number, high: number, target: number) {
    let best: number | undefined;
    for (let i = low; i <= high; i++) {
      if (rows[i - 1]!.time === rows[i]!.time) continue;
      if (best === undefined || Math.abs(i - target) < Math.abs(best - target)) best = i;
    }
    return best;
  }
  const splits = new Map<number, number>();
  for (let k = 1; k <= 9; k++) {
    const cut = nearest(30, n - 30, (n * k) / 10);
    if (cut === undefined || splits.has(cut)) continue;
    const third = Math.ceil((n - cut) / 3);
    const half = nearest(cut + third, n - third, (n + cut) / 2);
    if (half !== undefined) splits.set(cut, half);
  }
  return splits;
}

type Group = { n: number; hits: Map<string, number> };
function group(rows: Sample[], from: number, to: number) {
  const groups = new Map<string, Group>();
  for (let i = from; i < to; i++) {
    const { stratum, signals } = rows[i]!;
    const g = groups.get(stratum) ?? { n: 0, hits: new Map<string, number>() };
    groups.set(stratum, g);
    g.n++;
    for (const signal of new Set(signals)) g.hits.set(signal, (g.hits.get(signal) ?? 0) + 1);
  }
  return groups;
}

function comparable(rows: Sample[], cut: number, half: number) {
  const baseline = group(rows, 0, cut);
  const first = group(rows, cut, half);
  const second = group(rows, half, rows.length);
  const common = [];
  let before = 0,
    early = 0,
    late = 0,
    total = 0,
    squares = 0;
  for (const [key, a] of baseline) {
    const b = first.get(key);
    const c = second.get(key);
    if (!b || !c || a.n < 5 || b.n < 2 || c.n < 2 || b.n + c.n < 5) continue;
    const recent = b.n + c.n;
    const weight = Math.min(a.n, recent);
    common.push({ a, b, c, weight });
    before += a.n;
    early += b.n;
    late += c.n;
    total += weight;
    squares += weight ** 2 * (1 / a.n + 1 / recent);
  }
  const after = early + late;
  const overlap = Math.min(before / cut, after / (rows.length - cut));
  if (
    before < 30 ||
    after < 30 ||
    early < 10 ||
    late < 10 ||
    overlap < 0.7 ||
    early / (half - cut) < 0.7 ||
    late / (rows.length - half) < 0.7
  )
    return;
  return { before, after, overlap, common, total, scale: squares / total ** 2 };
}

// A difference of two rates carries rounding error. Without slack an exact
// tie can land on the wrong side of a comparison that the method states as inclusive.
const slack = 1e-9;

// One factory per call. The two-sided weighted Hoeffding bound assumes
// independent binary observations and unchanged expected rates within strata.
// It covers this audit's factories, metrics and cuts, not repeated audits.
export function detectDrift(samples: Sample[], metrics: string[], factories: number): Drift {
  requireThat(Number.isSafeInteger(factories) && factories > 0, "invalid-factory-count");
  const rows = [...samples].sort((a, b) => a.time - b.time);
  const splits = cuts(rows);
  const candidates = splits.size;
  const names = new Set(metrics);
  if (!candidates || !names.size) return { status: "insufficient", candidates, shifts: [] };
  const tests = factories * candidates * names.size;
  const strongest = new Map<string, { shift: Shift; sustained: boolean }>();
  let tested = false;
  for (const [cut, half] of splits) {
    const work = comparable(rows, cut, half);
    if (!work) continue;
    tested = true;
    const { before, after, overlap, common, total, scale } = work;
    const bound = Math.sqrt((scale * Math.log((2 * tests) / 0.05)) / 2);
    for (const metric of names) {
      let base = 0,
        recent = 0,
        early = 0,
        late = 0;
      // Keep the same mix for all four rates, even when the factory changes
      // how often it works in each stratum.
      for (const { a, b, c, weight } of common) {
        const x = a.hits.get(metric) ?? 0;
        const y = b.hits.get(metric) ?? 0;
        const z = c.hits.get(metric) ?? 0;
        base += (weight * x) / a.n;
        recent += (weight * (y + z)) / (b.n + c.n);
        early += (weight * y) / b.n;
        late += (weight * z) / c.n;
      }
      const baselineRate = base / total;
      const recentRate = recent / total;
      const delta = recentRate - baselineRate;
      const effect = Math.abs(delta);
      if (effect < 0.05 - slack || effect <= bound) continue;
      const prior = strongest.get(metric)?.shift;
      // Of equally strong cuts the earliest stands. A later one has to exceed it by more than rounding.
      if (prior && Math.abs(prior.delta) / prior.bound >= effect / bound - slack) continue;
      // Test persistence at the strongest cut only. Trying weaker cuts after a
      // failed check could move a short spike across the midpoint.
      const sustained = [early, late].every(
        (hits) => Math.sign(delta) * (hits / total - baselineRate) >= Math.max(0.05, effect / 2) - slack,
      );
      strongest.set(metric, {
        sustained,
        shift: {
          metric,
          at: iso(rows[cut]!.time),
          direction: delta > 0 ? "higher" : "lower",
          before,
          after,
          baselineRate,
          recentRate,
          delta,
          bound,
          overlap,
        },
      });
    }
  }
  const shifts = [...strongest.values()].filter((item) => item.sustained).map((item) => item.shift);
  return { status: shifts.length ? "shift" : tested ? "no-shift" : "incomparable", candidates, shifts };
}
