import type { Prediction } from "./evaluate.js";
import { rank } from "./metrics.js";

// Differences in recall for fixed review lists. Resample project-weeks as
// blocks to retain bursts of related fixes within one part of a project.
// This describes variation in documented cases conditional on the ranks.
// It neither refits models nor samples previously unobserved repositories.
export function paired(groups: Prediction[][], key: string, base: string, draws = 4000) {
  const cases: Comparison[] = [];
  for (const g of groups) {
    const n = Math.ceil(g.length / 10);
    const a = rank(g, key).review(n).found,
      b = rank(g, base).review(n).found;
    for (const row of g) {
      if (!row.positive) continue;
      cases.push({ repo: row.repo, time: row.time, first: a.has(row.commit), second: b.has(row.commit) });
    }
  }
  return compare(cases, key, base, draws);
}

type Comparison = { repo: string; time: number; first: boolean; second: boolean };
export function compare(cases: Comparison[], key: string, base: string, draws = 4000) {
  const blocks = new Map<string, [number, number]>();
  let gained = 0,
    lost = 0,
    total = 0;
  for (const row of cases) {
    const id = row.repo + "/" + Math.floor(row.time / (7 * 86400000));
    const block = blocks.get(id) ?? [0, 0];
    const d = Number(row.first) - Number(row.second);
    block[0] += d;
    block[1]++;
    blocks.set(id, block);
    total++;
    gained += Number(d === 1);
    lost += Number(d === -1);
  }
  return {
    key,
    base,
    total,
    gained,
    lost,
    ...interval([...blocks.values()], draws),
  };
}

// Each block contributes a numerator and a strictly positive denominator.
// For recall these are gained minus lost, and the number of cases.
export function interval(buckets: [number, number][], draws = 4000) {
  let seed = 125371;
  const estimates: number[] = [];
  if (buckets.length > 1)
    for (let i = 0; i < draws; i++) {
      let diff = 0,
        n = 0;
      for (let j = 0; j < buckets.length; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const [d, s] = buckets[Math.floor((seed / 4294967296) * buckets.length)]!;
        n += s;
        diff += d;
      }
      estimates.push(diff / n);
    }
  estimates.sort((a, b) => a - b);
  const weight = buckets.reduce((s, b) => s + b[1], 0);
  return {
    blocks: buckets.length,
    difference: weight ? buckets.reduce((s, b) => s + b[0], 0) / weight : null,
    low: estimates[Math.floor(estimates.length * 0.025)] ?? null,
    high: estimates[Math.floor(estimates.length * 0.975)] ?? null,
  };
}
