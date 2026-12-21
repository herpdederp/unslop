import { z } from "zod";
import { digest, distinct, hash, id, reason, requireThat, unique } from "../core.js";
import { seal } from "../review/behavior.js";
import { arms, readTrial, token, validateReviews, type Trial } from "./trial.js";
import { paired, total, unit } from "./paired.js";

function cards(t: Trial, reviews: ReturnType<typeof validateReviews>) {
  return reviews
    .flatMap(({ task, review }) =>
      review.claims.map((claim, index) => ({
        key: token(t, "claim", review.job, String(index), digest(claim)),
        case: token(t, "case", task),
        claim,
      })),
    )
    .sort((a, b) => a.key.localeCompare(b.key));
}
export function blind(plan: unknown, input: unknown) {
  const t = readTrial(plan);
  const reviews = validateReviews(t, input);
  const items = cards(t, reviews);
  const cases = t.cases
    .map((c) => ({ case: token(t, "case", c.id), brief: c.brief, source: c.source }))
    .sort((a, b) => a.case.localeCompare(b.case));
  // Do not include raw receipts, order of submission, effort, producer,
  // assistance level, hidden outcomes or the private randomization key.
  return {
    binding: digest([t.fingerprint, reviews.map((r) => r.review), cases, items]),
    cases,
    cards: items.map((item) => ({ ...item, decision: null })),
  };
}

const charges = { by: id, seconds: z.number().positive().max(86400), usd: z.number().nonnegative() };
const decision = z.discriminatedUnion("verdict", [
  z.strictObject({
    ...charges,
    verdict: z.literal("confirmed"),
    root: id,
    severity: z.enum(["low", "medium", "high", "critical"]),
    requirement: reason,
    reproducer: reason,
    failure: reason,
    passingControl: reason,
    evidence: reason,
  }),
  z.strictObject({ ...charges, verdict: z.enum(["rejected", "unresolved"]), reason }),
]);
const judgments = z.strictObject({
  binding: hash,
  cases: z.array(z.unknown()),
  cards: z.array(z.strictObject({ key: hash, case: hash, claim: z.unknown(), decision })),
});

export function scoreTrial(plan: unknown, input: unknown, forms: unknown[]) {
  const t = readTrial(plan);
  const reviews = validateReviews(t, input);
  const expected = blind(t, input);
  const reviewers = new Set(reviews.map((r) => r.review.reviewer));
  requireThat(forms.length === 1 || forms.length === 2, "supply-one-or-two-independent-forms");
  const decisions = forms.map((raw) => {
    const form = judgments.parse(raw);
    const index = new Map(form.cards.map((item) => [item.key, item]));
    requireThat(
      form.binding === expected.binding &&
        digest(form.cases) === digest(expected.cases) &&
        expected.cards.length === form.cards.length &&
        index.size === form.cards.length,
      "stale-or-incomplete-adjudication",
    );
    for (const item of expected.cards) {
      const card = index.get(item.key);
      requireThat(
        card && card.case === item.case && digest(card.claim) === digest(item.claim),
        "changed-blind-card",
      );
      const d = card.decision;
      requireThat(!reviewers.has(d.by), "self-adjudication");
      if (d.verdict === "confirmed")
        requireThat(d.failure !== d.passingControl, "distinct-control-required");
    }
    return index;
  });
  const result = reviews.map(({ review, arm, task, scanMs }) => {
    const c = t.cases.find((c) => c.id === task)!;
    const roots = new Map<string, string>();
    let unresolved = 0,
      rejected = 0,
      verificationSeconds = 0,
      verificationUsd = 0,
      duplicates = 0;
    for (const [i, claim] of review.claims.entries()) {
      const key = token(t, "claim", review.job, String(i), digest(claim));
      const votes = decisions.map((index) => index.get(key)!.decision);
      requireThat(distinct(votes.map((v) => v.by)), "repeat-adjudicator");
      verificationSeconds += votes.reduce((sum, v) => sum + v.seconds, 0);
      verificationUsd += votes.reduce((sum, v) => sum + v.usd, 0);
      const first = votes[0]!;
      if (votes.every((v) => v.verdict === "rejected")) rejected++;
      else if (
        first.verdict === "confirmed" &&
        votes.every((v) => v.verdict === "confirmed" && v.root === first.root)
      ) {
        if (roots.has(first.root)) duplicates++;
        else
          roots.set(
            first.root,
            unique(votes.map((v) => (v.verdict === "confirmed" ? v.severity : "unknown"))).length === 1
              ? first.severity
              : "disputed",
          );
      } else unresolved++;
    }
    const seconds =
      (scanMs + Math.ceil(review.seconds * 1000) + Math.ceil(verificationSeconds * 1000)) / 1000;
    return {
      repository: c.repository,
      task,
      arm,
      status: review.status,
      claims: review.claims.length,
      confirmed: roots.size,
      roots: [...roots].map(([root, severity]) => ({ root, severity })),
      rejected,
      unresolved,
      duplicates,
      knownMisses: c.truth?.filter((root) => !roots.has(root)) ?? null,
      known: c.truth?.length ?? null,
      scanSeconds: scanMs / 1000,
      reviewSeconds: review.seconds,
      verificationSeconds,
      totalSeconds: seconds,
      reviewUsd: review.usd,
      verificationUsd,
      totalUsd: review.usd + verificationUsd,
      tokens: review.tokens,
    };
  });
  const rate = (r: (typeof result)[number]) => unit(r.confirmed, r.totalSeconds / 3600);
  const summaries = arms.map((arm) => {
    const runs = result.filter((r) => r.arm === arm);
    const sum = (f: (r: (typeof result)[number]) => number) => runs.reduce((sum, r) => sum + f(r), 0);
    return {
      arm,
      tasks: runs.length,
      failed: sum((r) => Number(r.status !== "completed")),
      confirmed: sum((r) => r.confirmed),
      defectsPerHour: total(runs.map(rate)).value,
      claims: sum((r) => r.claims),
      rejected: sum((r) => r.rejected),
      unresolved: sum((r) => r.unresolved),
      duplicates: sum((r) => r.duplicates),
      severity: Object.fromEntries(
        ["low", "medium", "high", "critical", "disputed"].map((s) => [
          s,
          sum((r) => r.roots.filter((entry) => entry.severity === s).length),
        ]),
      ),
      knownTasks: sum((r) => Number(r.known !== null)),
      knownRoots: sum((r) => r.known ?? 0),
      knownMisses: sum((r) => r.knownMisses?.length ?? 0),
      scanSeconds: sum((r) => r.scanSeconds),
      reviewSeconds: sum((r) => r.reviewSeconds),
      verificationSeconds: sum((r) => r.verificationSeconds),
      totalSeconds: sum((r) => r.totalSeconds),
      totalUsd: sum((r) => r.totalUsd),
      tokens: sum((r) => r.tokens),
    };
  });
  const contrasts = (
    [
      ["A", "B"],
      ["A", "C"],
      ["B", "C"],
    ] as const
  ).map(([left, right]) => ({
    leftArm: left,
    rightArm: right,
    ...paired(
      t.cases.map((c) => {
        const rows = result.filter((r) => r.task === c.id);
        return {
          repository: c.repository,
          left: rate(rows.find((r) => r.arm === left)!),
          right: rate(rows.find((r) => r.arm === right)!),
        };
      }),
    ),
  }));
  const limitations: string[] = [];
  if (t.mode === "calibration")
    limitations.push("Calibration only. These cases cannot establish incremental value.");
  if (summaries.some((s) => s.unresolved)) limitations.push("Unresolved claims receive no credit.");
  if (summaries.some((s) => s.failed)) limitations.push("Failed reviews consumed the full time allowance.");
  if (contrasts.some((c) => !c.interval95))
    limitations.push("Insufficient independent support for a paired interval.");
  return seal({
    kind: "unslop-trial-score-v1",
    plan: t.fingerprint,
    mode: t.mode,
    study: t.study,
    reviews: digest(input),
    decisions: forms.map(digest),
    metric: "confirmed defects per total review hour",
    limitations,
    summaries,
    contrasts,
    result,
  });
}
