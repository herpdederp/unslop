import { predict } from "./prediction.js";

export const validationStates = ["passed", "failed", "not-run", "unknown"] as const;
export type Validation = (typeof validationStates)[number];
type Landing = {
  time: number;
  paths?: number;
  validation: Validation;
  signals: string[];
  observed: string[];
  known: boolean;
};

function size(paths: number) {
  return paths === 1 ? "1" : paths <= 5 ? "2-5" : paths <= 20 ? "6-20" : "21+";
}

type Row = { pathGroup: string; controlled?: string; active: Set<string>; positive: number };
function count() {
  return { n: 0, hits: 0 };
}

// Each candidate predicts the very same later landings. For a sparse
// training cell keep the baseline prediction and expose the missing support.
function compare(train: Row[], test: Row[], metrics: string[], key: "pathGroup" | "controlled") {
  // A missing key cannot match a training cell. Keep these rows in the
  // evaluation denominator, using the same fallback as an unseen group.
  const eligible = train.filter((r) => r[key] !== undefined);
  const available = eligible.length > 0 && test.some((r) => r[key] !== undefined);
  const base = new Map<string | undefined, ReturnType<typeof count>>();
  const hits = train.reduce((n, r) => n + r.positive, 0);
  for (const r of eligible) {
    const t = base.get(r[key]) ?? count();
    t.n++;
    t.hits += r.positive;
    base.set(r[key], t);
  }
  const expected = test.map((r) => {
    const t = base.get(r[key]);
    return t ? t.hits / t.n : hits / Math.max(1, train.length);
  });
  const score = (sum: number) => (available ? sum / test.length : null);
  const brier = score(test.reduce((sum, r, i) => sum + (expected[i]! - r.positive) ** 2, 0));
  const signals = metrics.map((metric) => {
    const groups = new Map<string | undefined, ReturnType<typeof count>>();
    for (const r of eligible)
      if (r.active.has(metric)) {
        const f = groups.get(r[key]) ?? count();
        f.n++;
        f.hits += r.positive;
        groups.set(r[key], f);
      }
    let sum = 0;
    const flagged = { total: 0, supported: 0 },
      unflagged = { total: 0, supported: 0 };
    for (const [i, r] of test.entries()) {
      const t = base.get(r[key]),
        f = groups.get(r[key]);
      const active = r.active.has(metric),
        side = active ? flagged : unflagged;
      side.total++;
      let estimate = expected[i]!;
      if (t && f && f.n >= 5 && t.n - f.n >= 5) {
        side.supported++;
        estimate = active ? f.hits / f.n : (t.hits - f.hits) / (t.n - f.n);
      }
      sum += (estimate - r.positive) ** 2;
    }
    const enough =
      available && train.length >= 30 && test.length >= 30 && flagged.total >= 5 && unflagged.total >= 5;
    const overlap = [flagged, unflagged].every((s) => s.supported >= 0.7 * s.total);
    const status = !enough ? "insufficient" : !overlap ? "incomparable" : "estimated";
    const withSignal = status === "estimated" ? score(sum) : null;
    return {
      metric,
      flagged,
      unflagged,
      status,
      withSignal,
      gain: withSignal === null ? null : brier! - withSignal,
    };
  });
  return { brier, unseen: test.filter((r) => !base.has(r[key])).length, signals };
}

// The supplied horizon is measured in seconds. Purge training rows whose
// label would still be pending at the instant the holdout begins.
export function holdout(
  rows: Landing[],
  split: number,
  horizon: number,
  endpoints: string[],
  metrics: string[],
) {
  const usable = rows.filter((r) => r.paths && r.paths > 0);
  const train = usable.filter((r) => r.time + horizon < split);
  const test = usable.filter((r) => r.time >= split);
  const describe = (items: Landing[]) => ({
    total: items.length,
    assessed: items.filter((r) => r.known).length,
    validation: Object.fromEntries(
      validationStates.map((s) => [s, items.filter((r) => r.validation === s).length]),
    ),
  });
  const analyses = endpoints.map((id) => {
    function features(r: Landing): Row {
      const pathGroup = size(r.paths!);
      return {
        pathGroup,
        controlled: r.validation === "unknown" ? undefined : pathGroup + "/" + r.validation,
        active: new Set(r.signals),
        positive: Number(r.observed.includes(id)),
      };
    }
    const early = train.map(features),
      later = test.map(features);
    const sensitivity = predict(
      usable.map((r) => ({
        stratum: size(r.paths!),
        signals: r.signals,
        positive: r.observed.includes(id),
      })),
      metrics,
      false,
    );
    return [
      id,
      {
        trainPositive: early.reduce((n, r) => n + r.positive, 0),
        testPositive: later.reduce((n, r) => n + r.positive, 0),
        sizeOnly: compare(early, later, metrics, "pathGroup"),
        sizeAndValidation: compare(early, later, metrics, "controlled"),
        pathOnlySensitivity: sensitivity.map((p) => ({ metric: p.metric, ...p.adjusted })),
      },
    ] as const;
  });
  return {
    train: describe(train),
    test: describe(test),
    purged: usable.length - train.length - test.length,
    missingSize: rows.length - usable.length,
    score: "Brier score on documented events. Positive gain means lower error on the same later landings.",
    endpoints: Object.fromEntries(analyses),
  };
}
