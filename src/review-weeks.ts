import { DAY } from "./core.js";
import { balanceQueue } from "./defect-model/budget.js";
import type { Prediction } from "./defect-model/evaluate.js";
import { interval } from "./defect-model/paired.js";

type Change = Pick<Prediction, "repo" | "commit" | "time" | "positive" | "product" | "scores">;

const week = 7 * DAY;

// Non-overlapping UTC weeks anchored to the Unix epoch, like the other
// weekly results. A backdated commit cannot arrive before its parent.
// Cases known by close still compete for a slot, but earn no credit.
export function weeklyReview(
  rows: Change[],
  first: ReadonlyMap<string, number>,
  primary: string,
  controls: string[],
) {
  const keys = [primary, ...controls];
  if (
    !rows.length ||
    new Set(keys).size !== keys.length ||
    new Set(rows.map((r) => r.commit)).size !== rows.length
  )
    throw new Error("Empty input, repeated method or repeated commit");
  const methods = Object.fromEntries(
    keys.map((k) => [k, { hits: 0, product: 0, opened: 0, lines: 0, known: 0 }]),
  );
  const comparisons = controls.map((base) => ({
    base,
    gained: 0,
    lost: 0,
    pairs: [] as [number, number][],
  }));
  const groups = Map.groupBy(rows, (r) => r.repo);
  let weeks = 0,
    slots = 0,
    available = 0,
    reviewed = 0,
    empty = 0,
    cases = 0,
    product = 0,
    known = 0,
    delayed = 0;
  for (const changes of groups.values()) {
    let latest = -Infinity,
      n = 0;
    const batches = Map.groupBy(changes, (r) => {
      if (!Number.isSafeInteger(r.time)) throw new Error("Invalid commit time");
      if (r.time < latest) delayed++;
      latest = Math.max(latest, r.time);
      return (Math.floor(latest / week) + 1) * week;
    });
    const found = new Map(keys.map((k) => [k, new Set<string>()]));
    for (const [close, group] of batches) {
      weeks++;
      const slotsHere = Math.ceil(group.length / 10);
      const lines = (r: Change) => r.scores.lines!;
      let volume = 0;
      const future = new Set<string>();
      for (const row of group) {
        const t = first.get(row.commit);
        if (
          row.positive !== (t !== undefined) ||
          (t !== undefined && (!Number.isSafeInteger(t) || t <= row.time))
        )
          throw new Error("Invalid first report");
        if (
          !Number.isSafeInteger(lines(row)) ||
          lines(row) < 0 ||
          keys.some((k) => !Number.isFinite(row.scores[k]))
        )
          throw new Error("Invalid weekly input");
        volume += lines(row);
        if (t === undefined) continue;
        if (t <= close) known++;
        else {
          future.add(row.commit);
          if (row.product) product++;
        }
      }
      n += future.size;
      const limit = Math.floor(volume / 10);
      available += limit;
      slots += slotsHere;
      let opened;
      for (const key of keys) {
        const score = (r: Change) => r.scores[key]!;
        const ranking = group.toSorted(
          (a, b) => score(b) - score(a) || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0),
        );
        const { chosen, used } = balanceQueue(ranking, slotsHere, limit, lines, score);
        if ((opened !== undefined && chosen.length !== opened) || used > limit || chosen.length > slotsHere)
          throw new Error("Unequal or over-budget selection");
        opened = chosen.length;
        const stats = methods[key]!;
        stats.opened += opened;
        stats.lines += used;
        for (const row of chosen) {
          if (future.has(row.commit)) {
            found.get(key)!.add(row.commit);
            stats.hits++;
            if (row.product) stats.product++;
          } else if (row.positive) stats.known++;
        }
      }
      if (!opened) empty++;
      reviewed += opened ?? 0;
    }
    cases += n;
    if (!n) continue;
    const a = found.get(primary)!;
    for (const c of comparisons) {
      const b = found.get(c.base)!;
      for (const id of a) if (!b.has(id)) c.gained++;
      for (const id of b) if (!a.has(id)) c.lost++;
      c.pairs.push([a.size - b.size, n]);
    }
  }
  return {
    total: rows.length,
    projects: groups.size,
    weeks,
    slots,
    available,
    reviewed,
    empty,
    cases,
    product,
    known,
    delayed,
    methods,
    comparisons: comparisons.map(({ pairs, ...c }) => ({ ...c, recall: interval(pairs) })),
  };
}
