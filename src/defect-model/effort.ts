import type { Prediction } from "./evaluate.js";
import { compare } from "./paired.js";
import { balanceQueue, selectQueue } from "./budget.js";

type Limit = "blocked" | "weakened" | "blockedSlots" | 10 | 25 | 50;
const limits: Limit[] = [10, 25, 50, "blocked", "blockedSlots", "weakened"];

function comparator(limit: Limit, reference: string) {
  return typeof limit === "number" ? reference : limit === "blockedSlots" ? "blocked" : limit;
}

// Keep PRs indivisible. Cap both the number opened and the changed lines
// per project. Skip a PR that would exceed the remaining budget and continue
// down the same ranking. Do not rerank by size or look at outcomes here.
export function allocate(sorted: Prediction[], limit: Limit, balanceBy?: string) {
  const full = typeof limit === "number";
  const reference = full ? sorted : sorted.filter((r) => r.scores[comparator(limit, "")]);
  const slots = full ? Math.ceil(sorted.length / 10) : reference.length;
  const total = (limit === "blockedSlots" ? sorted : reference).reduce((s, r) => s + r.scores.lines!, 0);
  const available = full ? Math.floor((total * limit) / 100) : total;
  const cost = (row: Prediction) => row.scores.lines!;
  return balanceBy
    ? balanceQueue(sorted, slots, available, cost, (row) => row.scores[balanceBy]!)
    : selectQueue(sorted, slots, available, cost);
}

function plan(groups: Prediction[][], key: string, limit: Limit, balance: boolean) {
  let slots = 0,
    available = 0,
    used = 0,
    n = 0,
    skipped = 0;
  const found = new Set<string>();
  for (const group of groups) {
    const batch = allocate(
      group.toSorted(
        (a, b) =>
          b.scores[key]! - a.scores[key]! || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0),
      ),
      limit,
      balance ? key : undefined,
    );
    slots += batch.slots;
    available += batch.available;
    used += batch.used;
    n += batch.chosen.length;
    skipped += batch.skipped;
    for (const row of batch.chosen) if (row.positive) found.add(row.commit);
  }
  return { slots, available, used, n, skipped, found };
}

// Count raw alarms exactly. The detector's own queue needs no synthetic
// tie-breaker when its budget is the number and size of all flagged PRs.
export function effort(rows: Prediction[], reference: string, candidates: string[], balance = false) {
  if (!rows.length) throw new Error("Empty allocation");
  const groups = [...Map.groupBy(rows, (r) => r.repo).values()];
  const cases = rows.filter((r) => r.positive);
  const keys = [...new Set([reference, "blocked", "weakened", ...candidates])].filter((k) =>
    Object.hasOwn(rows[0]!.scores, k),
  );
  return Object.fromEntries(
    limits.map((limit) => {
      const base = comparator(limit, reference);
      const plans = new Map(keys.map((k) => [k, plan(groups, k, limit, balance)]));
      const selected = plans.get(base)!;
      const methods = Object.fromEntries(
        keys.map((key) => {
          if (rows.some((r) => !Number.isFinite(r.scores[key])))
            throw new Error("Missing effort score " + key);
          const { found, n, skipped, used } = plans.get(key)!;
          function contrast(against: string, projects = false) {
            const alternative = plans.get(against);
            if (!alternative || key === against) return;
            return compare(
              cases.map((r) => ({
                repo: r.repo,
                time: projects ? 0 : r.time,
                first: found.has(r.commit),
                second: alternative.found.has(r.commit),
              })),
              key,
              against,
            );
          }
          const controls: Record<string, string> = {
            intent: "intentChars",
            combined: "combinedChars",
            activity: "activityChars",
            editPriority: "editCharacters",
            changeModel: "changeContext",
            contextModel: "contextBase",
          };
          const control = controls[key];
          const product = cases.every((r) => r.product !== null)
            ? cases.filter((r) => r.product && found.has(r.commit)).length
            : null;
          return [
            key,
            {
              n,
              used,
              skipped,
              hits: found.size,
              product,
              paired: contrast(base),
              ...(control && {
                matched: contrast(control),
                projectBlocks: contrast(base, true),
                matchedProjects: contrast(control, true),
              }),
            },
          ];
        }),
      );
      return [limit, { base, slots: selected.slots, available: selected.available, methods }];
    }),
  );
}
