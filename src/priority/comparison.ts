import { DAY } from "../core.js";
import type { Prediction } from "../defect-model/evaluate.js";
import { interval } from "../defect-model/paired.js";
import { order, spend } from "./queue.js";
import { setupLines } from "./scorer.js";

export type Budget = "slots" | "mixed" | "fixed";
type Pair = [number, number];
type Point = { rank: number; hit: boolean };
const week = (r: Prediction) => r.repo + "/" + Math.floor(r.time / (7 * DAY));

// Each pair shares its queue, outcome and budget. A positive difference
// always favors the first method, both for earlier ranks and extra hits.
function paired(
  rows: Prediction[],
  a: Map<string, Point>,
  b: Map<string, Point>,
  fixed: boolean,
  draws: number,
) {
  const projects = new Map<string, Pair>(),
    weeks = new Map<string, Pair>();
  let sum = 0,
    gained = 0,
    lost = 0;
  function add(blocks: Map<string, Pair>, key: string, d: number) {
    const pair = blocks.get(key) ?? [0, 0];
    pair[0] += d;
    pair[1]++;
    blocks.set(key, pair);
  }
  for (const r of rows) {
    const first = a.get(r.commit)!,
      base = b.get(r.commit)!;
    const d = fixed ? Number(first.hit) - Number(base.hit) : base.rank - first.rank;
    if (d > 0) gained++;
    if (d < 0) lost++;
    sum += d;
    add(projects, r.repo, d);
    add(weeks, week(r), d);
  }
  const blocks = [...projects.values()];
  const leave = blocks.flatMap(([s, n]) => (n < rows.length ? [(sum - s) / (rows.length - n)] : []));
  return {
    gained,
    lost,
    project: interval(blocks, draws),
    week: interval([...weeks.values()], draws),
    leaveOneOut: leave.length ? [Math.min(...leave), Math.max(...leave)] : null,
    equalProjects: interval(
      blocks.map(([s, n]) => [s / n, 1]),
      draws,
    ),
  };
}

// Compute the cost of finishing each case in a queue, including the case
// itself. The cost of that case cancels in every pairwise difference.
export function comparison(
  rows: Prediction[],
  methods: string[],
  basis: Budget,
  weekly = false,
  draws = 4000,
) {
  if (!rows.length || new Set(rows.map((r) => r.commit)).size !== rows.length)
    throw new Error("Empty or duplicate queue");
  if (!methods.includes("tokenRisk") || new Set(methods).size !== methods.length)
    throw new Error("Invalid comparison methods");
  const cases = rows.filter((r) => r.positive);
  const groups = [...Map.groupBy(rows, weekly ? week : (r) => r.repo).values()];
  const results = new Map<string, Map<string, Point>>();
  const ranking = Object.fromEntries(
    methods.map((key) => {
      const lookup = new Map<string, Point>();
      let sum = 0,
        visits = 0,
        lines = 0,
        hits = 0,
        product = 0;
      for (const group of groups) {
        const queue = group.map((r) => {
          const score = r.scores[key]!,
            lines = r.scores.lines!;
          if (!Number.isFinite(score) || !Number.isSafeInteger(lines) || lines < 0)
            throw new Error("Invalid score or cost for " + key);
          return { commit: r.commit, positive: r.positive, product: r.product, score, lines };
        });
        const setup =
          basis === "slots" ? undefined : basis === "fixed" ? 100 : setupLines(queue.map((r) => r.lines));
        const cost = (n: number, volume: number) => (setup === undefined ? n : volume + n * setup);
        const total = cost(
          group.length,
          queue.reduce((s, r) => s + r.lines, 0),
        );
        // Only logits have an odds-per-cost interpretation. Keep hash and
        // size controls in their original order under every cost model.
        const ranked = order(queue, key.startsWith("token") ? setup : undefined);
        const selected = spend(ranked, 10, setup);
        visits += selected.length;
        lines += selected.reduce((s, r) => s + r.lines, 0);
        let seen = 0;
        for (const [i, r] of ranked.entries()) {
          seen += r.lines;
          if (!r.positive) continue;
          const rank = cost(i + 1, seen) / total,
            hit = i < selected.length;
          if (hit) {
            hits++;
            if (r.product) product++;
          }
          sum += rank;
          lookup.set(r.commit, { rank, hit });
        }
      }
      results.set(key, lookup);
      return [key, { mean: cases.length ? sum / cases.length : null, visits, lines, hits, product }];
    }),
  );
  const contrasts = new Map<string, [string, string]>(
    methods.filter((k) => k !== "tokenRisk").map((k) => [k, ["tokenRisk", k]]),
  );
  for (const [a, b] of [
    ["tokenCombined", "tokenControl"],
    ["tokenCombined", "tokenBaseline"],
    ["tokenCombined", "tokenRisk"],
    ["tokenCode", "tokenVolume"],
    ["tokenContext", "tokenVolume"],
    ["tokenVolume", "tokenSize"],
  ] as const) {
    if (results.has(a) && results.has(b)) contrasts.set(a + "_" + b, [a, b]);
  }
  const differences = Object.fromEntries(
    [...contrasts].map(([name, [key, base]]) => {
      const a = results.get(key)!,
        b = results.get(base)!;
      return [
        name,
        { key, base, earlier: paired(cases, a, b, false, draws), top10: paired(cases, a, b, true, draws) },
      ];
    }),
  );
  return {
    basis,
    weekly,
    total: rows.length,
    cases: cases.length,
    groups: groups.length,
    methods: ranking,
    differences,
  };
}
