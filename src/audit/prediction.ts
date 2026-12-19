import { adjustRates } from "./adjustment.js";

type Row = { signals: string[]; stratum: string; positive: boolean };
type Counts = { total: number; positive: number };

function ratio(numerator: number | null, denominator: number | null) {
  return numerator === null || !denominator ? null : numerator / denominator;
}

// Approximate Katz interval for one raw risk ratio, assuming independent
// landings. Omit the approximation for sparse tables. No pseudo-events or
// correction for testing many metrics, and no inference about missing labels.
function interval95(a: Counts, b: Counts, risk: number | null) {
  if (risk === null || Math.min(a.positive, a.total - a.positive, b.positive, b.total - b.positive) < 5)
    return null;
  const variance = 1 / a.positive - 1 / a.total + 1 / b.positive - 1 / b.total;
  const factor = Math.exp(1.96 * Math.sqrt(variance));
  return { low: risk / factor, high: risk * factor };
}

// One row per eligible landing with equal follow-up. The caller freezes
// signals at introduction and collapses multiple later events into one hit.
// Partial feeds measure documented outcomes. Absence from such a feed
// cannot establish a true negative or support precision and recall.
export function predict(rows: Row[], metrics: string[], complete: boolean) {
  const positives = rows.reduce((sum, row) => sum + Number(row.positive), 0);
  return [...new Set(metrics)].map((metric) => {
    let hits = 0;
    // Reuse the fixed-split work matching rules. The two populations here
    // are unflagged (0) and flagged (1), independent of calendar time.
    const samples = rows.map(({ stratum, signals, positive }) => {
      const marked = signals.includes(metric);
      if (marked && positive) hits++;
      return { time: Number(marked), stratum, signals: positive ? ["outcome"] : [] };
    });
    const { baseline, recent, status, strata, rates } = adjustRates(samples, ["outcome"], 1);
    const outcome = rates.outcome!;
    const flagged = { total: recent.total, positive: hits, rate: outcome.rawRecent };
    const unflagged = { total: baseline.total, positive: positives - hits, rate: outcome.rawBaseline };
    const relativeRisk = ratio(flagged.rate, unflagged.rate);
    return {
      metric,
      complete,
      flagged,
      unflagged,
      delta: outcome.rawDelta,
      relativeRisk,
      interval95: interval95(flagged, unflagged, relativeRisk),
      precision: complete ? flagged.rate : null,
      recall: complete ? ratio(hits, positives) : null,
      adjusted: {
        status,
        strata,
        flagged: { ...recent, rate: outcome.recent },
        unflagged: { ...baseline, rate: outcome.baseline },
        delta: outcome.delta,
        relativeRisk: ratio(outcome.recent, outcome.baseline),
      },
    };
  });
}

export type Prediction = ReturnType<typeof predict>[number];
