import { digest } from "../core.js";

export type Value = { numerator: number; denominator: number };
export type Pair = { repository: string; left: Value; right: Value };
export const unit = (numerator: number, denominator = 1): Value => ({ numerator, denominator });
export function total(values: Value[]) {
  let numerator = 0,
    denominator = 0;
  for (const v of values) {
    numerator += v.numerator;
    denominator += v.denominator;
  }
  return { numerator, denominator, value: denominator ? numerator / denominator : null };
}

function difference(rows: Pair[]) {
  const left = total(rows.map((row) => row.left)),
    right = total(rows.map((row) => row.right));
  const delta = left.value === null || right.value === null ? null : right.value - left.value;
  return { left, right, delta };
}

// Draw whole repositories with replacement. A sampled repository contributes
// both sides and all of its tasks, including unsuccessful attempts.
export function paired(rows: Pair[]) {
  const overall = difference(rows);
  const strata = Map.groupBy(rows, (row) => row.repository);
  const repositories = [...strata.keys()].sort().map((repository) => {
    const pairs = strata.get(repository)!;
    return { repository, pairs: pairs.length, ...difference(pairs) };
  });
  const eligible = rows.length >= 20 && repositories.length >= 5 && overall.delta !== null;
  const deltas: number[] = [];
  if (eligible) {
    let state = Number.parseInt(digest(repositories.map((r) => r.repository)).slice(0, 8), 16) || 1;
    for (let i = 0; i < 2000; i++) {
      const sample = repositories.map(() => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return repositories[Math.floor(((state >>> 0) / 2 ** 32) * repositories.length)]!;
      });
      const { delta } = difference(sample);
      if (delta !== null) deltas.push(delta);
    }
    deltas.sort((a, b) => a - b);
  }
  const interval95 = deltas.length === 2000 ? [deltas[49]!, deltas[1949]!] : null;
  return {
    pairs: rows.length,
    ...overall,
    repositories,
    interval95,
    caution:
      interval95 === null
        ? "Insufficient independent support or an undefined denominator. Use descriptive results only."
        : null,
  };
}
