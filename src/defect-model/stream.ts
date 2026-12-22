// Spend exactly one review per complete block of ten arrivals, immediately
// when a change is scored. The percentile is measured against the previous
// 128 arrivals, including changes that came in after a slot had been used.
// The threshold is the expected value of waiting if future percentiles were
// independent uniform draws. That assumption motivates a policy, not a
// guarantee about the distribution of Git changes.
export const batchSize = 10;
const historySize = 128;
const thresholds = [0];
for (let i = 1; i < batchSize; i++) thresholds.push((1 + thresholds[i - 1]! ** 2) / 2);

type Arrival = { commit: string; score: number };

export function createReviewSelector() {
  const history: Arrival[] = [];
  let seen = 0;
  let available = true;
  return ({ commit, score }: Arrival) => {
    if (typeof commit !== "string" || !commit.trim() || !Number.isFinite(score))
      throw new Error("Expected a change ID and a finite score");
    let lower = 0;
    for (const entry of history) {
      if (entry.commit === commit) throw new Error("Repeated change in review history");
      if (entry.score < score || (entry.score === score && entry.commit > commit)) lower++;
    }
    const position = (seen % batchSize) + 1;
    if (position === 1) available = true;
    const prior = history.length;
    const percentile = (lower + 0.5) / (prior + 1);
    const threshold = thresholds[batchSize - position]!;
    const review = available && percentile >= threshold;
    const decision = { position, prior, available, percentile, threshold, review };
    if (review) available = false;
    if (prior === historySize) history.shift();
    history.push({ commit, score });
    seen++;
    return decision;
  };
}
