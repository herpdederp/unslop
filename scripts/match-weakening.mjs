// Pairing is blind to outcomes. Only the scoring step reads the reviewed labels.
// Input is a frozen, mature PR cohort, one row per landing (docs/matched-outcomes.md).
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";

const count = z.int().nonnegative();
const row = z
  .object({
    repo: z
      .string()
      .trim()
      .min(1)
      .transform((s) => s.toLowerCase()),
    commit: z.string().regex(/^[a-f0-9]{40}$/),
    pr: z.int().positive(),
    blocking: z.enum(["weakening", "noBlocking", "otherBlocking"]),
    files: count.positive(),
    lines: count,
    testFiles: count,
    testLines: count,
    sourceFiles: count,
    sourceLines: count,
    addedTestFiles: count,
    publisher: z.string().min(1).nullable(),
    observed: z.array(z.string()),
  })
  .refine(
    (r) =>
      r.testFiles + r.sourceFiles <= r.files &&
      r.addedTestFiles <= r.testFiles &&
      r.testLines + r.sourceLines <= r.lines &&
      (r.testFiles || !r.testLines) &&
      (r.sourceFiles || !r.sourceLines) &&
      (!r.observed.includes("product") || r.observed.includes("defect")),
  );
const cohort = z
  .array(row)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.repo + "#" + r.pr)).size === rows.length &&
      new Set(rows.map((r) => r.repo + "@" + r.commit)).size === rows.length,
  );
const id = (r) => r.repo + "@" + r.commit;
const existing = (r) => r.testFiles > r.addedTestFiles;
const measurements = ["files", "lines", "testFiles", "testLines"];

// Rectangular Hungarian assignment. One dummy column per exposed PR permits
// unmatched rows. A dummy costs more than all allowed edge costs combined,
// so maximum cardinality takes precedence over total distance.
function assign(n, m, edge) {
  if (!m || !n) return [];
  const penalty = (n + 1) * 6; // 4 * log(3)^2 < 6 for all supported calipers.
  const cols = m + n;
  const cost = (i, j) => (j >= m ? penalty : (edge(i, j) ?? 2 * penalty));
  const u = new Float64Array(n + 1),
    v = new Float64Array(cols + 1);
  const owner = new Int32Array(cols + 1),
    back = new Int32Array(cols + 1);
  for (let i = 1; i <= n; i++) {
    owner[0] = i;
    const used = new Uint8Array(cols + 1),
      slack = new Float64Array(cols + 1).fill(Infinity);
    let j = 0;
    do {
      used[j] = 1;
      const k = owner[j];
      let step = Infinity,
        next = 0;
      for (let col = 1; col <= cols; col++) {
        if (used[col]) continue;
        const price = cost(k - 1, col - 1) - u[k] - v[col];
        if (price < slack[col]) {
          slack[col] = price;
          back[col] = j;
        }
        if (slack[col] < step) {
          step = slack[col];
          next = col;
        }
      }
      for (let col = 0; col <= cols; col++) {
        if (used[col]) {
          u[owner[col]] += step;
          v[col] -= step;
        } else slack[col] -= step;
      }
      j = next;
    } while (owner[j]);
    do {
      const prev = back[j];
      owner[j] = owner[prev];
      j = prev;
    } while (j);
  }
  const result = [];
  for (let j = 1; j <= m; j++) if (owner[j]) result.push([owner[j] - 1, j - 1]);
  return result;
}

const variants = {
  primary: {},
  tighter: { factor: 1.5 },
  wider: { factor: 3 },
  allowNewTests: { allowNew: true },
  sourceAndTestLines: { codeOnly: true },
  samePublisher: { publisher: true },
};
function buildPairs(rows, { factor = 2, allowNew = false, codeOnly = false, publisher = false }) {
  const groups = Map.groupBy(rows, (r) =>
    JSON.stringify([r.repo, !!r.sourceFiles, allowNew || existing(r), publisher ? r.publisher : null]),
  );
  const pairs = [];
  for (const group of groups.values()) {
    const a = group.filter((r) => r.blocking === "weakening"),
      b = group.filter((r) => r.blocking === "noBlocking");
    const size = (r, k) => (codeOnly && k === "lines" ? r.testLines + r.sourceLines : r[k]);
    const costs = a.map((x) =>
      b.map((y) => {
        let cost = 0;
        for (const k of measurements) {
          const left = size(x, k),
            right = size(y, k);
          if (Math.max(left, right) > factor * Math.min(left, right)) return null;
          if (left !== right) cost += Math.log(left / right) ** 2;
        }
        return cost;
      }),
    );
    for (const [i, j] of assign(a.length, b.length, (i, j) => costs[i][j])) pairs.push([a[i], b[j]]);
  }
  return pairs;
}

// Invert binomial tails for an exact conditional interval on the odds that
// a discordant pair favors the exposed side. Never add pseudo-events.
export function discordance(weakOnly, controlOnly) {
  const n = weakOnly + controlOnly;
  if (!n) return { p: null, odds: null, interval95: null };
  const logChoose = [0];
  for (let k = 1; k <= n; k++) logChoose.push(logChoose[k - 1] + Math.log((n - k + 1) / k));
  function cdf(k, p) {
    let sum = 0;
    for (let j = 0; j <= k; j++) sum += Math.exp(logChoose[j] + j * Math.log(p) + (n - j) * Math.log1p(-p));
    return sum;
  }
  function lower(k) {
    if (!k) return 0;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (cdf(k - 1, mid) > 0.975) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }
  const odds = (p) => (p === 1 ? null : p / (1 - p));
  return {
    p: Math.min(1, 2 * cdf(Math.min(weakOnly, controlOnly), 0.5)),
    odds: controlOnly ? weakOnly / controlOnly : null,
    interval95: { low: odds(lower(weakOnly)), high: odds(1 - lower(controlOnly)) },
  };
}

function paired(pairs, endpoint) {
  let weakOnly = 0,
    controlOnly = 0,
    both = 0;
  for (const [a, b] of pairs) {
    const left = a.observed.includes(endpoint),
      right = b.observed.includes(endpoint);
    if (left && right) both++;
    else if (left) weakOnly++;
    else if (right) controlOnly++;
  }
  const n = pairs.length;
  return {
    weakOnly,
    controlOnly,
    both,
    neither: n - weakOnly - controlOnly - both,
    weakening: weakOnly + both,
    control: controlOnly + both,
    difference: n ? (weakOnly - controlOnly) / n : null,
    ...discordance(weakOnly, controlOnly),
  };
}

function balance(a, b) {
  const stats = (rows, k) => {
    const x = rows.map((r) => Math.log1p(r[k]));
    const mean = x.reduce((s, t) => s + t, 0) / x.length;
    return { mean, variance: x.reduce((s, t) => s + (t - mean) ** 2, 0) / (x.length - 1) };
  };
  return Object.fromEntries(
    measurements.map((k) => {
      if (a.length < 2 || b.length < 2) return [k, null];
      const left = stats(a, k),
        right = stats(b, k);
      const sd = Math.sqrt((left.variance + right.variance) / 2);
      return [k, sd ? (left.mean - right.mean) / sd : left.mean === right.mean ? 0 : null];
    }),
  );
}
export function analyze(input) {
  const all = cohort.parse(input);
  const pool = all
    .filter((r) => r.testFiles > 0 && r.blocking !== "otherBlocking")
    .sort((a, b) => (id(a) < id(b) ? -1 : 1));
  const a = pool.filter((r) => r.blocking === "weakening"),
    b = pool.filter((r) => r.blocking === "noBlocking");
  const analyzePairs = (pairs) => ({
    pairs: pairs.length,
    product: paired(pairs, "product"),
    defect: paired(pairs, "defect"),
    balance: balance(
      pairs.map((pair) => pair[0]),
      pairs.map((pair) => pair[1]),
    ),
  });
  const baseline = buildPairs(pool, variants.primary);
  const repos = [...new Set(pool.map((r) => r.repo))];
  return {
    total: all.length,
    weakening: a.length,
    controls: b.length,
    balanceBefore: balance(a, b),
    primary: analyzePairs(baseline),
    byRepo: Object.fromEntries(
      repos.map((repo) => [
        repo,
        {
          weakening: a.filter((r) => r.repo === repo).length,
          controls: b.filter((r) => r.repo === repo).length,
          ...analyzePairs(baseline.filter(([r]) => r.repo === repo)),
        },
      ]),
    ),
    withoutRepo: Object.fromEntries(
      repos.map((repo) => [repo, analyzePairs(baseline.filter(([r]) => r.repo !== repo))]),
    ),
    sensitivity: Object.fromEntries(
      Object.entries(variants)
        .slice(1)
        .map(([name, opts]) => [name, analyzePairs(buildPairs(pool, opts))]),
    ),
    pairs: baseline.map(([x, y]) => ({ repo: x.repo, weakening: x.commit, control: y.commit })),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { input: { type: "string" } } });
    if (!values.input) throw new Error();
    const data = JSON.parse(readFileSync(values.input, "utf8").replace(/^\uFEFF/, ""));
    console.log(JSON.stringify(analyze(data), null, 2));
  } catch {
    console.error(
      "Use --input FILE with one valid, unique record per eligible PR. See docs/matched-outcomes.md.",
    );
    process.exitCode = 2;
  }
}
