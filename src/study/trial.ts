import { z } from "zod";
import { digest, distinct, filePath, gitSha, hash, id, mac, nonce, reason, requireThat } from "../core.js";
import { isSource } from "../analysis/syntax.js";
import { commitTime } from "../audit/history.js";
import { checkEvidence } from "../evidence/check.js";
import { git } from "../source.js";
import { project } from "../review/project.js";
import { checkSeal, readBehavior, seal } from "../review/behavior.js";

const date = z.iso.datetime({ offset: true });
const settings = {
  study: id,
  model: reason,
  tools: reason,
  prompt: reason,
  budget: z.strictObject({
    seconds: z.int().positive().max(86400),
    tokens: z.int().positive(),
    usd: z.number().nonnegative(),
  }),
  mode: z.enum(["calibration", "holdout"]),
  frozenAt: date,
};
const manifest = z.strictObject({
  ...settings,
  cases: z
    .array(
      z.strictObject({
        id,
        repository: reason,
        repo: reason,
        base: gitSha,
        head: gitSha,
        brief: reason,
        unseen: z.boolean(),
        files: z.array(filePath.refine(isSource)).min(1).max(80).refine(distinct),
        truth: z.array(id).refine(distinct).nullable(),
      }),
    )
    .min(1)
    .max(500),
});
const source = z.array(
  z.strictObject({ path: filePath, before: z.string().nullable(), after: z.string().nullable() }),
);
const trialCase = z.strictObject({
  id,
  repository: reason,
  base: gitSha,
  head: gitSha,
  brief: reason,
  unseen: z.boolean(),
  truth: z.array(id).nullable(),
  source,
  static: z.unknown(),
  verification: z.unknown(),
  staticMs: z.int().positive(),
  behaviorMs: z.int().positive(),
});
const schema = z.strictObject({
  kind: z.literal("unslop-trial-v1"),
  ...settings,
  secret: z.string().regex(/^[0-9a-f]{48}$/),
  cases: z.array(trialCase).min(1),
  fingerprint: hash,
});
export type Trial = z.infer<typeof schema>;
export const arms = ["A", "B", "C"] as const;
export type Arm = (typeof arms)[number];

export function prepare(input: unknown, reports: unknown[]) {
  const { cases, ...settings } = manifest.parse(input);
  const verified = reports.map((raw) => ({ raw, report: readBehavior(raw) }));
  requireThat(verified.length === cases.length, "one-behavior-report-per-case");
  const rows = cases.map((c) => {
    const match = verified.filter(({ report: r }) => r.head === c.head && r.base === c.base);
    requireThat(match.length === 1, "missing-or-ambiguous-case-report");
    const { raw, report } = match[0]!;
    const { stats, evidence } = z
      .object({ stats: z.object({ elapsedMs: z.int().positive() }), evidence: z.unknown() })
      .parse(raw);
    const p = project(c.repo, c.base, c.head);
    git(p.repo, ["--no-lazy-fetch", "merge-base", "--is-ancestor", c.base, c.head]);
    requireThat(c.head !== c.base && !p.omitted.length && !report.omitted.length, "incomplete-case");
    if (settings.mode === "holdout") {
      requireThat(
        c.unseen && commitTime(p.repo, c.head) * 1000 > Date.parse(settings.frozenAt),
        "case-not-held-out",
      );
    }
    const selected = new Set(c.files);
    requireThat(
      p.changes.every((change) => selected.has(change.path)) &&
        report.selection.selected.every((path) => selected.has(path)) &&
        report.targets.every((path) => selected.has(path)),
      "unequal-source-access",
    );
    const visible = c.files.map((path) => {
      const edit = p.changes.find((change) => change.path === path);
      if (edit) return { path, before: edit.before ?? null, after: edit.after ?? null };
      const entry = p.head.entries.get(path);
      requireThat(entry?.regular && entry.size <= 1_000_000, "invalid-supporting-file");
      const bytes = git(p.repo, ["--no-lazy-fetch", "cat-file", "blob", entry.id]);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      requireThat(!text.includes("\0"), "binary-supporting-file");
      return { path, before: text, after: text };
    });
    requireThat(Buffer.byteLength(JSON.stringify(visible)) <= 4_000_000, "case-too-large");
    const start = performance.now();
    const current = checkEvidence(p.changes);
    const staticMs = Math.max(1, Math.ceil(performance.now() - start));
    requireThat(digest(current) === digest(evidence), "stale-case-evidence");
    // No correct answer, later fix, repository path or arm identity is sent
    // to the reviewer. Behavior elapsed time already includes static scanning.
    const verification = {
      selection: report.selection,
      targets: report.targets,
      matrix: report.matrix,
      transition: report.transition,
      trials: report.trials,
      receipt: report.fingerprint,
    };
    return {
      id: c.id,
      repository: c.repository,
      brief: c.brief,
      base: c.base,
      head: c.head,
      truth: c.truth,
      unseen: c.unseen,
      source: visible,
      static: current,
      verification,
      staticMs,
      behaviorMs: stats.elapsedMs,
    };
  });
  return readTrial(seal({ kind: "unslop-trial-v1", ...settings, secret: nonce(), cases: rows }));
}
export function readTrial(value: unknown) {
  checkSeal(value);
  // Make in-memory and saved packets identical, including the omission of
  // optional fields whose value is undefined in a live scanner result.
  const trial = schema.parse(JSON.parse(JSON.stringify(value)));
  requireThat(
    distinct(trial.cases.map((c) => c.id)) &&
      distinct(trial.cases.map((c) => c.head)) &&
      distinct(trial.cases.map((c) => digest(c.source))),
    "reused-case",
  );
  requireThat(trial.mode === "calibration" || trial.cases.every((c) => c.unseen), "holdout-required");
  requireThat(
    trial.cases.every((c) => Math.max(c.staticMs, c.behaviorMs) < trial.budget.seconds * 1000),
    "scan-exhausted-budget",
  );
  return trial;
}
export const token = (trial: Trial, ...parts: string[]) => mac(trial.secret, JSON.stringify(parts));
export function assignments(t: Trial) {
  const jobs = t.cases.flatMap((c) =>
    arms.map((arm) => {
      const job = token(t, "job", c.id, arm);
      const scanMs = arm === "A" ? 0 : arm === "B" ? c.staticMs : c.behaviorMs;
      const packet = seal({
        job,
        model: t.model,
        tools: t.tools,
        prompt: t.prompt,
        brief: c.brief,
        budget: { ...t.budget, seconds: (t.budget.seconds * 1000 - scanMs) / 1000 },
        source: c.source,
        ...(arm !== "A" ? { evidence: c.static } : {}),
        ...(arm === "C" ? { behavior: c.verification } : {}),
      });
      return { task: c.id, arm, scanMs, packet };
    }),
  );
  return jobs.sort((a, b) => a.packet.job.localeCompare(b.packet.job));
}

const claim = z.strictObject({
  path: filePath,
  line: z.int().positive(),
  symptom: reason,
  requirement: reason,
  reproducer: reason,
});
export const response = z.strictObject({
  reviewer: id,
  session: id,
  isolated: z.literal(true),
  model: reason,
  tools: reason,
  seconds: z.number().positive().max(86400),
  tokens: z.int().nonnegative(),
  usd: z.number().nonnegative(),
  status: z.enum(["completed", "failed", "timed-out"]),
  claims: z.array(claim).max(100),
});
const submission = response.extend({ job: hash, packet: hash });
export const batch = z.strictObject({ study: hash, reviews: z.array(submission) });
export type Batch = z.infer<typeof batch>;

export function validateReviews(t: Trial, input: unknown) {
  const supplied = batch.parse(input);
  const jobs = assignments(t);
  requireThat(
    supplied.study === t.fingerprint &&
      jobs.length === supplied.reviews.length &&
      distinct(supplied.reviews.map((s) => s.job)) &&
      distinct(supplied.reviews.map((s) => s.session)),
    "missing-duplicate-or-stale-review",
  );
  const index = new Map(supplied.reviews.map((r) => [r.job, r]));
  return jobs.map((job) => {
    const { packet: p } = job;
    const review = index.get(p.job);
    requireThat(review && review.packet === p.fingerprint, "review-packet-mismatch");
    requireThat(review.model === p.model && review.tools === p.tools, "unequal-review-conditions");
    requireThat(
      review.seconds <= p.budget.seconds && review.usd <= p.budget.usd && review.tokens <= p.budget.tokens,
      "review-over-budget",
    );
    requireThat(
      review.status === "completed" || (!review.claims.length && review.seconds === p.budget.seconds),
      "incomplete-review-must-charge-full-budget",
    );
    for (const claim of review.claims) {
      const file = p.source.find((f) => f.path === claim.path);
      requireThat(
        file &&
          claim.line <= Math.max(file.before?.split("\n").length ?? 0, file.after?.split("\n").length ?? 0),
        "claim-outside-source",
      );
    }
    return { ...job, review };
  });
}
