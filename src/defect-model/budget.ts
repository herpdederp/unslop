// Preserve the original order and whole diffs. A change that cannot fit
// leaves the remaining capacity available to smaller changes below it.
export function selectQueue<T>(
  sorted: readonly T[],
  slots: number,
  available: number,
  lines: (row: T) => number,
) {
  if (![slots, available].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error("Invalid review limit");
  let used = 0,
    skipped = 0;
  const chosen: T[] = [];
  for (const row of sorted) {
    if (chosen.length === slots) break;
    const cost = lines(row);
    if (!Number.isSafeInteger(cost) || cost < 0) throw new Error("Invalid line count");
    if (cost > available - used) {
      skipped++;
      continue;
    }
    chosen.push(row);
    used += cost;
  }
  return { slots, available, chosen, used, skipped };
}

// A second policy for comparing rankings with the same number of review
// slots AND the same line allowance. Subtract a common price per line,
// increasing it until the top k whole PRs fit. This is a deterministic
// approximation, not a claim of an optimal knapsack solution.
export function balanceQueue<T extends { commit: string }>(
  sorted: readonly T[],
  slots: number,
  available: number,
  lines: (row: T) => number,
  score: (row: T) => number,
) {
  const initial = selectQueue(sorted, slots, available, lines);
  if (!initial.skipped || !initial.chosen.length) return initial;
  const candidates = sorted.map((row) => {
    const cost = lines(row),
      value = score(row);
    if (!Number.isSafeInteger(cost) || cost < 0 || !Number.isFinite(value))
      throw new Error("Invalid cost or score");
    return { row, cost, value, adjusted: 0 };
  });
  // k is the largest affordable number of PRs, independent of score.
  const cheap = candidates.toSorted((a, b) => a.cost - b.cost);
  const k = selectQueue(cheap, slots, available, (r) => r.cost).chosen.length;
  if (initial.chosen.at(-1) === sorted[k - 1] && initial.chosen.length === k) return initial;
  let low = 0,
    high = candidates[0]!.value - candidates.at(-1)!.value + 1;
  let chosen: T[] = [],
    used = 0;
  for (let step = 0; step <= 40; step++) {
    const price = step ? (low + high) / 2 : high;
    for (const r of candidates) r.adjusted = r.value - price * r.cost;
    candidates.sort(
      (a, b) =>
        b.adjusted - a.adjusted || (a.row.commit < b.row.commit ? -1 : a.row.commit > b.row.commit ? 1 : 0),
    );
    const first = candidates.slice(0, k);
    const cost = first.reduce((n, r) => n + r.cost, 0);
    if (cost <= available) {
      high = price;
      used = cost;
      chosen = first.map((r) => r.row);
    } else low = price;
  }
  if (chosen.length !== k) throw new Error("No feasible review allocation");
  const top = new Set(sorted.slice(0, Math.min(slots, sorted.length)));
  for (const row of chosen) top.delete(row);
  return { slots, available, chosen, used, skipped: top.size };
}
