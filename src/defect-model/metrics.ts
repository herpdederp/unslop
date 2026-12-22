import type { Prediction } from "./evaluate.js";
import { models } from "./model.js";

export const budgets = [5, 10, 20];
const probability = (key: string) => key === "prior" || Object.hasOwn(models, key);

// Score vs a documented event, not unknown true defect status. Equal-score
// groups enter average precision together and split favorable ROC pairs.
export function rank(rows: Pick<Prediction, "scores" | "positive" | "commit">[], key: string) {
  if (!rows.length || rows.some((r) => !Number.isFinite(r.scores[key])))
    throw new Error("Missing score " + key);
  const sorted = rows.toSorted(
    (a, b) => b.scores[key]! - a.scores[key]! || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0),
  );
  const cases = rows.filter((r) => r.positive).length;
  let i = 0,
    hits = 0,
    ap = 0,
    wins = 0;
  while (i < sorted.length) {
    let j = i,
      group = 0;
    const score = sorted[i]!.scores[key]!;
    do {
      group += Number(sorted[j++]!.positive);
    } while (j < sorted.length && sorted[j]!.scores[key] === score);
    const misses = j - i - group;
    wins += misses * (hits + group / 2);
    hits += group;
    ap += (group * hits) / j;
    i = j;
  }
  const brier = probability(key)
    ? rows.reduce((s, r) => s + (r.scores[key]! - Number(r.positive)) ** 2, 0) / rows.length
    : null;
  function review(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || n > rows.length) throw new Error("Invalid review count");
    const chosen = sorted.slice(0, n);
    const found = chosen.filter((r) => r.positive);
    const tied = sorted.filter((r) => r.scores[key] === chosen.at(-1)?.scores[key]);
    const tieHits = tied.filter((r) => r.positive).length;
    let inTie = 0,
      chosenHits = 0;
    for (const r of chosen)
      if (r.scores[key] === chosen.at(-1)?.scores[key]) {
        inTie++;
        chosenHits += Number(r.positive);
      }
    return {
      n,
      lines: chosen.reduce((s, r) => s + r.scores.lines!, 0),
      hits: found.length,
      // Probability that at least one case is retrieved with a uniformly
      // random tie break at the last included score.
      chance: () => (found.length > chosenHits ? 1 : chance(tied.length, tieHits, inTie)),
      expected: found.length - chosenHits + (tied.length ? (inTie * tieHits) / tied.length : 0),
      found: new Set(found.map((r) => r.commit)),
    };
  }
  return {
    ap: cases ? ap / cases : null,
    auc: cases && cases < rows.length ? wins / (cases * (rows.length - cases)) : null,
    brier,
    review,
  };
}

export function chance(total: number, hits: number, picks: number) {
  if (picks > total - hits) return 1;
  let miss = 1;
  for (let i = 0; i < picks; i++) miss *= 1 - hits / (total - i);
  return 1 - miss;
}

// Never pool raw scores across projects (different base rates) or training
// cutoffs. Aggregate the review lists and case-weight within-group metrics.
export function summarize(groups: Prediction[][], reference = "baseline") {
  const all = groups.flat();
  if (!all.length || groups.some((g) => !g.length)) throw new Error("Empty evaluation group");
  if (new Set(all.map((r) => r.commit)).size !== all.length) throw new Error("Repeated evaluation commit");
  const keys = Object.keys(all[0]!.scores);
  const refs = groups.map((g) => rank(g, reference).review(Math.ceil(g.length / 10)));
  const cases = groups.map((g) => g.filter((r) => r.positive).length);
  const methods = Object.fromEntries(
    keys.map((key) => {
      const ranked = groups.map((g) => rank(g, key));
      function mean(metric: "ap" | "auc" | "brier") {
        let sum = 0,
          total = 0;
        for (const [i, r] of ranked.entries()) {
          if (r[metric] === null) continue;
          const w = metric === "brier" ? groups[i]!.length : cases[i]!;
          sum += w * r[metric];
          total += w;
        }
        return total ? sum / total : null;
      }
      const budgetsAt: Record<string, { n: number; hits: number; expected: number; lines: number }> = {};
      let gained = 0,
        lost = 0;
      for (const level of [...budgets, "blocked", "weakened", "calibrated", "growth"]) {
        let n = 0,
          hits = 0,
          expected = 0,
          lines = 0;
        for (const [i, r] of ranked.entries()) {
          const group = groups[i]!;
          const count =
            typeof level === "number"
              ? Math.ceil((group.length * level) / 100)
              : group.filter((p) => p.scores[level]).length;
          const b = r.review(count);
          n += b.n;
          lines += b.lines;
          hits += b.hits;
          expected += b.expected;
          if (level === 10) {
            const base = refs[i]!.found;
            for (const sha of b.found) if (!base.has(sha)) gained++;
            for (const sha of base) if (!b.found.has(sha)) lost++;
          }
        }
        budgetsAt[level] = { n, hits, expected, lines };
      }
      return [
        key,
        { budgets: budgetsAt, gained, lost, ap: mean("ap"), auc: mean("auc"), brier: mean("brier") },
      ];
    }),
  );
  return {
    total: all.length,
    cases: cases.reduce((a, b) => a + b, 0),
    groups: groups.length,
    reference,
    methods,
  };
}
