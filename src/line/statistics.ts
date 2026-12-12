import { requireThat } from "../core.js";

function probability(p: number) {
  requireThat(Number.isFinite(p) && p >= 0 && p <= 1, "probability");
}
export function alpha(k: number) {
  requireThat(Number.isSafeInteger(k) && k > 0, "attempt-number");
  return 0.05 / (k * (k + 1));
}
// P(X <= x) for a prespecified maximum number of adverse outcomes.
export function binomial(n: number, p: number, x: number) {
  probability(p);
  requireThat(Number.isSafeInteger(n) && n >= 0 && Number.isSafeInteger(x), "sample");
  if (x < 0) return 0;
  if (x >= n || p === 0) return 1;
  if (p === 1) return 0;
  const logOdds = Math.log(p) - Math.log1p(-p);
  let logTerm = n * Math.log1p(-p),
    sum = Math.exp(logTerm);
  for (let i = 1; i <= x; i++) {
    logTerm += Math.log(n + 1 - i) - Math.log(i) + logOdds;
    sum += Math.exp(logTerm);
  }
  return Math.min(1, sum);
}
export function minimumSample(p: number, x: number, allowance: number) {
  requireThat(
    p > 0 && p < 1 && allowance > 0 && allowance < 1 && Number.isInteger(x) && x >= 0,
    "invalid-cutoff",
  );
  let low = x,
    high = x + 1;
  while (binomial(high, p, x) >= allowance) {
    low = high;
    high *= 2;
    requireThat(high < 1e9, "cohort-too-large");
  }
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (binomial(mid, p, x) < allowance) high = mid;
    else low = mid;
  }
  return high;
}
export function target(level: 0 | 1 | "advisory", k: number) {
  const maxFailures = level === "advisory" ? 1 : 0,
    limit = level === 1 ? 0.05 : 0.1;
  const n = minimumSample(limit, maxFailures, alpha(k));
  return {
    n,
    limit,
    maxFailures,
    alpha: alpha(k),
    controls: level === "advisory" ? 0 : Math.max(3, Math.floor(n / 10 + 0.5)),
  };
}
export function lowerBound(catches: number, n: number, allowance = 0.05) {
  requireThat(
    Number.isInteger(catches) &&
      Number.isInteger(n) &&
      n >= 0 &&
      catches >= 0 &&
      catches <= n &&
      allowance > 0 &&
      allowance < 1,
    "invalid-cohort",
  );
  if (!catches) return 0;
  if (catches === n) return allowance ** (1 / n);
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 70; i++) {
    const mid = (lo + hi) / 2;
    if (binomial(n, 1 - mid, n - catches) < allowance) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
export function meetsFloor(bound: number, floor: number) {
  probability(bound);
  probability(floor);
  return bound >= floor;
}
export function catchPlan(
  floor: number,
  maxMisses: number,
  every = 10,
  allowance = 0.05,
  rates = [0.7, 0.9, 0.97],
) {
  const n = minimumSample(1 - floor, maxMisses, allowance);
  requireThat(Number.isSafeInteger(every) && every > 0, "invalid-density");
  return {
    floor,
    maxMisses,
    n,
    allowance,
    reviews: n * every,
    pass: rates.map((rate) => ({ rate, chance: binomial(n, 1 - rate, maxMisses) })),
  };
}
export function forecast(q: number, d: number, extra = 0) {
  probability(q);
  probability(d);
  requireThat(Number.isInteger(extra) && extra >= 0, "extra-controls");
  const l0 = (1 - q) ** 36,
    l1 = ((1 - q) / (1 + 4 * q)) ** 72;
  return {
    q,
    d,
    l0: { real: l0, both: l0 * d ** (4 + extra) },
    l1: { real: l1, both: l1 * d ** (7 + extra) },
  };
}
export function tables() {
  return {
    thresholds: [0, 1, "advisory" as const].map((level) =>
      [1, 2, 3].map((k) => target(level as 0 | 1 | "advisory", k)),
    ),
    attempts: [0, 0.001, 0.005, 0.01, 0.02, 0.05].map((q) => forecast(q, 0.9)),
    clean: [0.97, 0.9, 0.7, 0.5].map((d) => forecast(0, d)),
    cohort: [
      [0.5, 0],
      [0.5, 1],
      [0.65, 0],
      [0.65, 1],
      [0.8, 0],
      [0.8, 1],
      [0.8, 2],
    ].map(([f, x]) => catchPlan(f!, x!)),
    noAudit: 0.95 ** 20,
    oneCleanBlock: 1 - (1 - 0.9 ** 30) ** 20,
    bounds: [4, 7, 13, 14].map((n) => lowerBound(n, n)),
    joint: forecast(0.01, 0.9).l0.both * 0.9 ** 14,
    rateFor80: 0.8 ** (1 / 14),
  };
}
