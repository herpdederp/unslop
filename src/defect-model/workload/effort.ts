import type { Prediction } from "../evaluate.js";
import { interval } from "../paired.js";
import { grouped } from "../summary.js";

type Basis = "lines" | "visits" | "half" | "winsorized";
type Cost = { cases: number; values: Map<string, number> };

// Cost of finishing the whole PR. Its own cost cancels in the paired
// difference. A project with no changed text contributes zero line cost.
export function exposure(rows: Prediction[], key: string, basis: Basis): Cost {
  const costs = rows.map((r) => r.scores.lines!);
  if (!rows.length || costs.some((v) => !Number.isSafeInteger(v) || v < 0))
    throw new Error("Missing or invalid line count");
  if (rows.some((r) => !Number.isFinite(r.scores[key]))) throw new Error("Invalid ranking " + key);
  const cap =
    basis === "winsorized" ? costs.sort((a, b) => a - b)[Math.ceil(costs.length * 0.95) - 1]! : Infinity;
  const total = costs.reduce((sum, x) => sum + Math.min(x, cap), 0);
  const values = new Map<string, number>();
  const sorted = rows.toSorted((a, b) => b.scores[key]! - a.scores[key]! || (a.commit < b.commit ? -1 : 1));
  let seen = 0;
  for (const [i, r] of sorted.entries()) {
    seen += Math.min(cap, r.scores.lines!);
    if (!r.positive) continue;
    const visits = (i + 1) / rows.length;
    const lines = total ? seen / total : 0;
    const value = basis === "visits" ? visits : basis === "half" ? (visits + lines) / 2 : lines;
    values.set(r.commit, value);
  }
  return { cases: values.size, values };
}

type Block = [number, number];
function add(blocks: Map<string, Block>, id: string, delta: number) {
  const pair = blocks.get(id) ?? [0, 0];
  pair[0] += delta;
  pair[1]++;
  blocks.set(id, pair);
}

const sum = (a: number[]) => a.reduce((n, x) => n + x, 0);
const median = (a: number[]) => {
  const sorted = a.toSorted((x, y) => x - y);
  const n = sorted.length;
  return n ? (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2 : null;
};

export function workload(
  rows: Prediction[],
  basis: Basis = "lines",
  weekly = false,
  keys = [
    "intent",
    "intentChars",
    "intentCount",
    "intentPlain",
    "combined",
    "combinedChars",
    "detectors",
    "baseline",
    "activity",
    "activityChars",
    "lines",
    "size",
  ],
) {
  if (new Set(rows.map((r) => r.commit)).size !== rows.length) throw new Error("Repeated commit");
  const cases = rows.filter((r) => r.positive);
  const groups = grouped(rows, weekly);
  const lookup = new Map(
    keys.map((key) => {
      const values = new Map<string, number>();
      for (const group of groups)
        for (const [sha, v] of exposure(group, key, basis).values) values.set(sha, v);
      return [key, values];
    }),
  );
  const first = lookup.get("intent");
  if (!first) throw new Error("Need intent scores");
  const methods = Object.fromEntries(
    keys.map((key) => {
      const comparison = lookup.get(key)!;
      const projects = new Map<string, Block>();
      const weeks = new Map<string, Block>();
      for (const r of cases) {
        const d = comparison.get(r.commit)! - first.get(r.commit)!;
        add(projects, r.repo, d);
        add(weeks, r.repo + "/" + Math.floor(r.time / (7 * 86400000)), d);
      }
      const cost = [...comparison.values()];
      const total = sum([...projects.values()].map(([d]) => d));
      const leaveOut = [...projects.values()].flatMap(([d, n]) =>
        cases.length > n ? [(total - d) / (cases.length - n)] : [],
      );
      return [
        key,
        {
          mean: cost.length ? sum(cost) / cost.length : null,
          median: median(cost),
          ...(key !== "intent" && {
            saved: interval([...weeks.values()]),
            byProject: interval([...projects.values()]),
            leaveOut: leaveOut.length ? [Math.min(...leaveOut), Math.max(...leaveOut)] : null,
            projects: Object.fromEntries(
              [...projects].map(([name, [d, n]]) => [name, { cases: n, saved: d / n }]),
            ),
          }),
        },
      ];
    }),
  );
  return { total: rows.length, cases: cases.length, groups: groups.length, basis, weekly, methods };
}

export function workChecks(rows: Prediction[], fixed: ReadonlySet<string>) {
  return {
    overall: workload(rows),
    visits: workload(rows, "visits"),
    half: workload(rows, "half"),
    capped: workload(rows, "winsorized"),
    weekly: workload(rows, "lines", true),
    product: workload(rows.map((r) => ({ ...r, positive: !!r.product }))),
    corrected: workload(rows.map((r) => ({ ...r, positive: fixed.has(r.commit) }))),
    complete: workload(rows.filter((r) => !r.incomplete)),
  };
}
