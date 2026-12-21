import { z } from "zod";
import { digest, distinct, gitSha, hash, id, nonce, reason, requireThat } from "../core.js";

const rule = z.enum([
  "test-deletion",
  "assertion-removed",
  "assertion-swallowed",
  "assertion-unreachable",
  "assertion-bypassed",
  "mock-on-changed-module",
  "property-runs-reduced",
  "matcher-widened",
  "disabled-test",
  "runtime-skip",
  "parameter-rows-removed",
  "literal-assertion",
  "self-comparison",
  "suppression",
  "protected",
  "runner",
  "runner-tamper",
]);
const fraction = z.number().min(0).max(1);
const targets = z.strictObject({
  seed: id,
  rules: z.array(rule).min(1).refine(distinct),
  samplePerGroup: z.int().positive(),
  minDenominator: z.int().positive(),
  minPrecision: fraction,
  maxFalsePositiveRate: fraction,
  minRecall: fraction,
  budgetSeconds: z.int().positive(),
  minActionableRate: fraction,
  minExtraActions: z.int().nonnegative(),
  lossHoldout: z.strictObject({ after: gitSha, sampleSize: z.int().positive() }).optional(),
});
export function proposedTargets(): z.infer<typeof targets> {
  return {
    seed: nonce(),
    rules: rule.options,
    samplePerGroup: 30,
    minDenominator: 10,
    minPrecision: 0.7,
    maxFalsePositiveRate: 0.1,
    minRecall: 0.7,
    budgetSeconds: 3600,
    minActionableRate: 0.5,
    minExtraActions: 1,
  };
}

const entries = z.array(z.object({ commit: gitSha }));
const audit = z.object({
  head: gitSha,
  after: gitSha.optional(),
  ruleset: hash,
  profileDigest: hash,
  commits: z.array(
    z.object({
      commit: gitSha,
      paths: z.int().nonnegative(),
      skipped: z.array(z.unknown()),
      counts: z.object({
        incomplete: z.boolean(),
        net: z.object({ tests: z.int(), assertions: z.int() }).optional(),
      }),
      findings: z.array(z.object({ kind: z.string(), severity: z.enum(["blocking", "info"]).optional() })),
    }),
  ),
  review: z.object({
    ranked: entries,
    contextual: entries,
    eligible: z.array(gitSha),
    netLossOnly: z.boolean().optional(),
    exclusions: z.unknown().optional(),
    declarations: z.unknown().optional(),
  }),
});
const judgment = z.strictObject({
  commit: gitSha,
  loss: z.enum(["preserved-split", "genuine-loss", "other", "unresolved"]).nullable().optional(),
  classification: z.enum(["weakening", "cleanup", "preserved", "unresolved"]).nullable(),
  rules: z.array(rule).refine(distinct).nullable(),
  actionable: z.boolean().nullable(),
  seconds: z.int().positive().nullable(),
  basis: reason.nullable(),
});
const sheet = z.strictObject({
  study: hash,
  reviewer: id,
  rules: targets.shape.rules,
  rows: z.array(judgment),
});
type Judgment = z.infer<typeof judgment>;

// The two timed lists are a census. For each rule draw separate random samples
// from the remaining flagged and unflagged landings. Reuse reviews, not sample
// membership, across rules. This keeps rare findings from dominating recall.
function plan(input: unknown, rawTargets: unknown) {
  const report = audit.parse(input);
  requireThat(
    !report.review.netLossOnly &&
      report.review.exclusions === undefined &&
      report.review.declarations === undefined,
    "use-unfiltered-review",
  );
  const t = targets.parse(rawTargets);
  if (t.lossHoldout)
    requireThat(
      report.after === t.lossHoldout.after &&
        t.rules.includes("test-deletion") &&
        t.rules.includes("assertion-removed"),
      "loss-holdout-needs-pinned-range-and-both-loss-rules",
    );
  const { ranked, contextual, eligible } = report.review;
  const known = new Set(report.commits.map((c) => c.commit));
  const listed = [...ranked, ...contextual].map((c) => c.commit);
  const candidates = new Set(eligible);
  requireThat(
    known.size === report.commits.length &&
      distinct(eligible) &&
      eligible.every((sha) => known.has(sha)) &&
      distinct(listed) &&
      listed.every((sha) => candidates.has(sha)),
    "invalid-review-membership",
  );
  const population = report.commits.filter((c) => c.paths && !c.skipped.length && !c.counts.incomplete);
  const complete = new Set(population.map((c) => c.commit));
  const top = ranked
    .map((c) => c.commit)
    .filter((sha) => complete.has(sha))
    .slice(0, 10);
  const recent = eligible.filter((sha) => complete.has(sha)).slice(0, 10);
  const fixed = new Set([...top, ...recent]);
  const selected = new Set(fixed);
  const ordered = population
    .map((c) => ({
      commit: c.commit,
      lottery: digest([t.seed, c.commit]),
      flags: new Set(c.findings.filter((f) => f.severity !== "info").map((f) => f.kind)),
    }))
    .sort((a, b) => a.lottery.localeCompare(b.lottery));
  function group(kind: (typeof t.rules)[number] | "any") {
    function draw(flagged: boolean) {
      const pool = ordered
        .filter(
          (c) => (kind === "any" ? t.rules.some((k) => c.flags.has(k)) : c.flags.has(kind)) === flagged,
        )
        .map((c) => c.commit);
      const certain = pool.filter((sha) => fixed.has(sha));
      const rest = pool.filter((sha) => !fixed.has(sha)).slice(0, t.samplePerGroup);
      for (const sha of rest) selected.add(sha);
      return { population: pool.length, certain, rest };
    }
    return { kind, flagged: draw(true), unflagged: draw(false) };
  }
  const groups = t.rules.map(group);
  const overall = group("any");
  // An independent uniform draw can include unflagged real losses and
  // preserved splits. Never condition this sample on balance or ranking.
  const lossDraw = t.lossHoldout ? ordered.slice(0, t.lossHoldout.sampleSize).map((c) => c.commit) : [];
  for (const sha of lossDraw) selected.add(sha);
  const rows = [...selected]
    .map((commit) => ({ commit, order: digest([t.seed, "blind", commit]) }))
    .sort((a, b) => a.order.localeCompare(b.order))
    .map((row) => row.commit);
  const study = digest([1, input, t, rows]);
  return { study, report, t, groups, overall, top, recent, rows, lossDraw, population: complete.size };
}

export function sample(input: unknown, rawTargets: unknown): z.infer<typeof sheet> {
  const { study, t, rows } = plan(input, rawTargets);
  return {
    study,
    reviewer: "",
    rules: t.rules,
    rows: rows.map((commit) => ({
      commit,
      ...(t.lossHoldout && { loss: null }),
      classification: null,
      rules: null,
      actionable: null,
      seconds: null,
      basis: null,
    })),
  };
}
type Study = ReturnType<typeof plan>;
function readSheet(study: Study, input: unknown) {
  const labels = sheet.parse(input);
  requireThat(
    labels.study === study.study && digest(labels.rules) === digest(study.t.rules),
    "different-evaluation-study",
  );
  const allowed = new Set(study.rows);
  const map = new Map<string, Judgment>();
  for (const row of labels.rows) {
    requireThat(allowed.has(row.commit) && !map.has(row.commit), "invalid-label-commit");
    const decided = row.classification && row.classification !== "unresolved";
    requireThat(study.t.lossHoldout || row.loss === undefined, "unexpected-loss-label");
    if (row.loss && row.loss !== "unresolved") {
      const actual = row.rules?.some((r) => r === "test-deletion" || r === "assertion-removed");
      requireThat(decided && (row.loss === "genuine-loss") === actual, "inconsistent-loss-label");
    }
    requireThat(
      decided
        ? row.basis &&
            row.actionable !== null &&
            row.rules &&
            row.rules.every((r) => labels.rules.includes(r)) &&
            (row.classification === "weakening" || !row.rules.length)
        : row.actionable === null && row.rules === null,
      "invalid-judgment",
    );
    map.set(row.commit, row);
  }
  return { reviewer: labels.reviewer, map };
}

function reconcile(a?: Judgment, b?: Judgment) {
  const seconds = a?.seconds && b?.seconds ? a.seconds + b.seconds : null;
  if (!a?.classification || !b?.classification) return { status: "missing", seconds };
  if (a.classification === "unresolved" || b.classification === "unresolved")
    return { status: "unresolved", seconds };
  if (
    a.classification !== b.classification ||
    a.actionable !== b.actionable ||
    a.rules!.length !== b.rules!.length ||
    !a.rules!.every((r) => b.rules!.includes(r))
  )
    return { status: "disagreement", seconds };
  return { status: a.classification, seconds, rules: a.rules!, actionable: a.actionable! };
}
type Decisions = Map<string, ReturnType<typeof reconcile>>;

type Estimate = { value: number; low: number; high: number };
function complement(total: number, a: Estimate) {
  return { value: total - a.value, low: total - a.high, high: total - a.low };
}
function accuracy(group: Study["groups"][number], decisions: Decisions, t: Study["t"]) {
  const { kind } = group;
  function summarize({ population, certain, rest }: typeof group.flagged) {
    function positive(sha: string) {
      const decision = decisions.get(sha)!;
      if (!decision.rules) return;
      return kind === "any" ? decision.status === "weakening" : decision.rules.includes(kind);
    }
    const selected = [...certain, ...rest];
    const pending = selected.filter((sha) => positive(sha) === undefined);
    const positives = selected.filter(positive);
    const negative = selected.length - pending.length - positives.length;
    const n = rest.length,
      size = population - certain.length;
    // Two simultaneous two-sided Hoeffding bounds per rule, intersected
    // with the deterministic limits from already observed yes/no labels.
    const value = certain.filter(positive).length + (n ? (size * rest.filter(positive).length) / n : 0);
    const error = n < size ? size * Math.sqrt(Math.log(4 / 0.05) / (2 * n)) : 0;
    const estimate = {
      value,
      low: Math.max(positives.length, value - error),
      high: Math.min(population - negative, value + error),
    };
    return { population, selected, pending, positives, negative, estimate };
  }
  const yes = summarize(group.flagged),
    no = summarize(group.unflagged);
  const tp = yes.positives.length,
    fp = yes.negative,
    fn = no.positives.length,
    tn = no.negative;
  const pending = [...yes.pending, ...no.pending];
  const truePositive = yes.estimate,
    falseNegative = no.estimate;
  const falsePositive = complement(yes.population, truePositive);
  const trueNegative = complement(no.population, falseNegative);
  function rate(a: Estimate, b: Estimate, observed: number, target: number, max = false) {
    const denominator = a.value + b.value;
    if (pending.length || denominator === 0)
      return { observed, value: null, interval95: null, status: "insufficient" };
    const low = a.low ? a.low / (a.low + b.high) : 0;
    const high = b.low ? a.high / (a.high + b.low) : 1;
    const status =
      observed < t.minDenominator
        ? "insufficient"
        : (max ? high <= target : low >= target)
          ? "met"
          : (max ? low > target : high < target)
            ? "missed"
            : "insufficient";
    return {
      observed,
      numerator: a.value,
      denominator,
      value: a.value / denominator,
      interval95: [low, high],
      status,
    };
  }
  return {
    kind,
    population: { flagged: yes.population, unflagged: no.population },
    sample: { flagged: yes.selected, unflagged: no.selected },
    observed: { tp, fp, fn, tn },
    pending,
    misses: no.positives,
    precision: rate(truePositive, falsePositive, tp + fp, t.minPrecision),
    falsePositiveRate: rate(falsePositive, trueNegative, fp + tn, t.maxFalsePositiveRate, true),
    recall: rate(truePositive, falseNegative, tp + fn, t.minRecall),
  };
}

function timedReview(study: Study, decisions: Decisions) {
  const { budgetSeconds, minActionableRate, minExtraActions } = study.t;
  function arm(order: string[]) {
    const actions: number[] = [];
    const reviewed: string[] = [];
    let seconds = 0;
    for (const sha of order) {
      const row = decisions.get(sha)!;
      if (!row.seconds || seconds + row.seconds > budgetSeconds) break;
      reviewed.push(sha);
      seconds += row.seconds;
      if (row.actionable) actions.push(seconds);
    }
    const pending = order.filter((sha) => {
      const row = decisions.get(sha)!;
      return !row.seconds || row.actionable === undefined;
    });
    const actionableRate = reviewed.length && !pending.length ? actions.length / reviewed.length : null;
    return {
      order,
      reviewed,
      pending,
      seconds,
      minutes: seconds / 60,
      actionable: actions.length,
      actionableRate,
      actions,
    };
  }
  const ranked = arm(study.top),
    recent = arm(study.recent);
  const complete = ranked.actionableRate !== null && recent.actionableRate !== null;
  const shared = Math.min(ranked.actionable, recent.actionable);
  const extraActions = complete ? ranked.actionable - recent.actionable : null;
  return {
    budgetSeconds,
    ranked,
    recent,
    overlap: study.top.filter((sha) => study.recent.includes(sha)),
    extraActions,
    equalActions: complete && shared ? shared : null,
    secondsSaved: complete && shared ? recent.actions[shared - 1]! - ranked.actions[shared - 1]! : null,
    status: !complete
      ? "insufficient"
      : ranked.actionableRate! >= minActionableRate && extraActions! >= minExtraActions
        ? "met"
        : "missed",
  };
}

function lossReview(
  study: Study,
  decisions: Decisions,
  a: Map<string, Judgment>,
  b: Map<string, Judgment>,
) {
  const byId = new Map(study.report.commits.map((c) => [c.commit, c]));
  const splits = { total: 0, flagged: 0 },
    losses = { total: 0, flagged: 0 };
  const pending: string[] = [],
    falseAlarms: string[] = [],
    misses: string[] = [];
  let other = 0;
  const balanced = { total: 0, flagged: 0 };
  for (const sha of study.lossDraw) {
    const c = byId.get(sha)!;
    const net = c.counts.net;
    requireThat(net, "loss-holdout-needs-net-counts");
    const flagged = c.findings.some(
      (f) => f.severity !== "info" && (f.kind === "test-deletion" || f.kind === "assertion-removed"),
    );
    if (net.tests >= 0 && net.assertions >= 0) {
      balanced.total++;
      balanced.flagged += Number(flagged);
    }
    const loss = a.get(sha)?.loss;
    if (!decisions.get(sha)?.rules || !loss || loss === "unresolved" || loss !== b.get(sha)?.loss) {
      pending.push(sha);
    } else if (loss === "other") other++;
    else {
      const group = loss === "preserved-split" ? splits : losses;
      group.total++;
      group.flagged += Number(flagged);
      if (group === splits && flagged) falseAlarms.push(sha);
      if (group === losses && !flagged) misses.push(sha);
    }
  }
  const rate = (n: number, total: number) =>
    pending.length || total < study.t.minDenominator ? null : n / total;
  return {
    sample: study.lossDraw,
    balanced,
    pending,
    other,
    pairedClassesPresent: !!(splits.total && losses.total),
    preservedSplits: { ...splits, falseAlarms, falseAlarmRate: rate(falseAlarms.length, splits.total) },
    genuineLosses: { ...losses, misses, recall: rate(losses.flagged, losses.total) },
  };
}

export function score(input: unknown, rawTargets: unknown, first: unknown, second: unknown) {
  const study = plan(input, rawTargets);
  const { report, t, rows, groups } = study;
  const a = readSheet(study, first),
    b = readSheet(study, second);
  requireThat(a.reviewer.toLowerCase() !== b.reviewer.toLowerCase(), "distinct-reviewers-required");
  const decisions: Decisions = new Map(rows.map((sha) => [sha, reconcile(a.map.get(sha), b.map.get(sha))]));
  const byStatus = Object.fromEntries(
    ["weakening", "cleanup", "preserved", "missing", "unresolved", "disagreement"].map((status) => [
      status,
      rows.filter((sha) => decisions.get(sha)!.status === status),
    ]),
  );
  return {
    study: study.study,
    targets: t,
    head: report.head,
    ruleset: report.ruleset,
    profileDigest: report.profileDigest,
    reviewers: [a.reviewer, b.reviewer],
    coverage: {
      population: study.population,
      excluded: report.commits.length - study.population,
      sampled: rows.length,
      byStatus,
      recordedSeconds: [...a.map.values(), ...b.map.values()].reduce(
        (total, r) => total + (r.seconds ?? 0),
        0,
      ),
    },
    overall: accuracy(study.overall, decisions, t),
    ...(t.lossHoldout && { lossHoldout: lossReview(study, decisions, a.map, b.map) }),
    rules: groups.map((group) => accuracy(group, decisions, t)),
    review: timedReview(study, decisions),
  };
}
