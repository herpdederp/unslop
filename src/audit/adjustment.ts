import type { Sample } from "./drift.js";

function tally() {
  return { n: 0, hits: new Map<string, number>() };
}
function pair() {
  return { baseline: tally(), recent: tally() };
}
type Tally = ReturnType<typeof tally>;
function record(stats: Tally, signals: Set<string>) {
  stats.n++;
  for (const signal of signals) stats.hits.set(signal, (stats.hits.get(signal) ?? 0) + 1);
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
    for (const t of [all[side], group[side]]) record(t, active);
  }
  return compare(all, groups.values(), metrics);
}

function compare(
  all: ReturnType<typeof pair>,
  groups: Iterable<ReturnType<typeof pair>>,
  metrics: string[],
) {
  const common: { a: ReturnType<typeof tally>; b: ReturnType<typeof tally>; weight: number }[] = [];
  let before = 0,
    after = 0,
    totalWeight = 0;
  for (const { baseline: a, recent: b } of groups) {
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

// Compare each producer with the rest of the producer pool. Aggregate the
// pool once, then subtract that producer from it, including unmatched work
// in the coverage denominator. This avoids materializing all possible pairs.
export function comparePeers(inputs: Map<string, Sample[]>, metrics: string[]) {
  function summarize(samples: Iterable<Sample>) {
    const all = tally();
    const groups = new Map<string, Tally>();
    for (const { stratum, signals } of samples) {
      const group = groups.get(stratum) ?? tally();
      groups.set(stratum, group);
      const active = new Set(signals);
      record(all, active);
      record(group, active);
    }
    return { all, groups };
  }
  function subtract(pool: Tally, own: Tally) {
    const hits = new Map(pool.hits);
    for (const [key, n] of own.hits) hits.set(key, hits.get(key)! - n);
    return { n: pool.n - own.n, hits };
  }
  const pool = summarize([...inputs.values()].flat());
  return new Map(
    [...inputs].map(([id, samples]) => {
      const own = summarize(samples);
      const compareTo = (a: Tally, b: Tally) => ({ baseline: a, recent: subtract(b, a) });
      const strata = [...own.groups].map(([key, group]) => compareTo(group, pool.groups.get(key)!));
      const result = compare(compareTo(own.all, pool.all), strata, metrics);
      const rates = Object.fromEntries(
        Object.entries(result.rates).map(([key, r]) => [
          key,
          { factory: r.baseline, peers: r.recent, delta: r.delta === null ? null : -r.delta },
        ]),
      );
      return [
        id,
        {
          status: result.status,
          strata: result.strata,
          factory: result.baseline,
          peers: result.recent,
          rates,
        },
      ];
    }),
  );
}
