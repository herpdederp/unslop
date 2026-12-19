import type { Sample } from "./drift.js";

function tally() {
  return { n: 0, hits: new Map<string, number>() };
}
function pair() {
  return { baseline: tally(), recent: tally() };
}

function coverage(total: number, comparable: number) {
  return { total, comparable, coverage: total ? comparable / total : null };
}

// Compare a fixed split using the same mix on both sides. Unlike the drift
// scan this is descriptive, with no search for a date or test of persistence.
// A gap between raw and adjusted changes can reflect excluded work as well as
// a different mix. Neither comparison identifies a cause or confirms a defect.
export function adjustRates(samples: Sample[], metrics: string[], split: number) {
  const all = pair();
  const groups = new Map<string, ReturnType<typeof pair>>();
  for (const { time, stratum, signals } of samples) {
    const side = time < split ? "baseline" : "recent";
    const group = groups.get(stratum) ?? pair();
    groups.set(stratum, group);
    const active = new Set(signals);
    for (const t of [all[side], group[side]]) {
      t.n++;
      for (const signal of active) t.hits.set(signal, (t.hits.get(signal) ?? 0) + 1);
    }
  }

  const common: { a: ReturnType<typeof tally>; b: ReturnType<typeof tally>; weight: number }[] = [];
  let before = 0,
    after = 0,
    totalWeight = 0;
  for (const { baseline: a, recent: b } of groups.values()) {
    if (a.n < 5 || b.n < 5) continue;
    const weight = Math.min(a.n, b.n);
    common.push({ a, b, weight });
    before += a.n;
    after += b.n;
    totalWeight += weight;
  }
  const baseline = coverage(all.baseline.n, before);
  const recent = coverage(all.recent.n, after);
  let status: "insufficient" | "incomparable" | "adjusted";
  if (baseline.total < 30 || recent.total < 30 || !metrics.length) status = "insufficient";
  else if (before < 30 || after < 30 || baseline.coverage! < 0.7 || recent.coverage! < 0.7)
    status = "incomparable";
  else status = "adjusted";

  function ratesFor(metric: string) {
    const rawBaseline = baseline.total ? (all.baseline.hits.get(metric) ?? 0) / baseline.total : null;
    const rawRecent = recent.total ? (all.recent.hits.get(metric) ?? 0) / recent.total : null;
    const rawDelta = rawBaseline === null || rawRecent === null ? null : rawRecent - rawBaseline;
    const raw = { rawBaseline, rawRecent, rawDelta };
    if (status !== "adjusted") return { ...raw, baseline: null, recent: null, delta: null };
    let x = 0,
      y = 0;
    for (const { a, b, weight } of common) {
      x += (weight * (a.hits.get(metric) ?? 0)) / a.n;
      y += (weight * (b.hits.get(metric) ?? 0)) / b.n;
    }
    const first = x / totalWeight;
    const last = y / totalWeight;
    return { ...raw, baseline: first, recent: last, delta: last - first };
  }
  const rates = Object.fromEntries([...new Set(metrics)].map((id) => [id, ratesFor(id)]));
  return { status, baseline, recent, strata: common.length, rates };
}
