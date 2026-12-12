import { DAY, digest, draw, nonce, requireThat, type Class } from "../core.js";
import { recordDefect } from "./incidents.js";
import { assignAudit, obligated, restart, suspend, tick, underCap } from "./schedule.js";
import {
  activeHolds,
  authors,
  booked,
  changeById,
  currentDecision,
  invalidation,
  pendingObligation,
  type Control,
  type Kind,
  type Seed,
  type State,
} from "./state.js";

export type Preparation = Pick<
  Seed,
  "class" | "reviewer" | "source" | "fault" | "key" | "host" | "tree" | "variant"
> & {
  checked: string[];
  privateTest: { ref: string; failed: boolean; tree: string };
};
export function prepare(s: State, input: Preparation, by: string, now: number) {
  const c = changeById(s, input.host);
  const { checked, privateTest, ...data } = input;
  requireThat(
    by === s.policy.owners.controls &&
      by !== input.reviewer &&
      s.policy.authority.reviewers.includes(input.reviewer) &&
      s.cohorts.some((co) => co.reviewer === input.reviewer && co.registered <= now) &&
      !c.abandoned &&
      input.tree !== input.variant &&
      input.fault.trim() &&
      input.key.trim() &&
      privateTest.failed &&
      privateTest.tree === input.variant &&
      privateTest.ref.trim() &&
      ["types", "lint", "format", "boundaries", "suite", "build"].every((k) => checked.includes(k)),
    "invalid-seed-proof",
  );
  requireThat(
    !s.seeds.some((seed) => seed.variant === input.variant) &&
      !Object.values(s.changes).some((change) =>
        change.frozen.some((f) => f.binding.tree === input.variant),
      ),
    "real-work-cannot-be-a-control",
  );
  const seed = { ...data, id: nonce(), proof: digest({ checked, privateTest }), registered: now };
  const result = { ...seed, commitment: digest(seed) };
  s.seeds.push(result);
  return result;
}
export function dueFor(s: State, host: string) {
  return s.obligations.find((o) => o.host === host && !o.assigned);
}
export function assign(s: State, host: string, now: number) {
  const o = dueFor(s, host);
  if (!o) return;
  const change = changeById(s, host),
    f = currentDecision(change);
  requireThat(
    f?.proposed === "would-merge" &&
      f.classes.includes(o.class) &&
      (!f.review || (f.level === 2 && change.merged)) &&
      !change.abandoned &&
      !booked(s, o.reviewer, now),
    "invalid-host",
  );
  const seed = s.seeds.find(
    (seed) =>
      seed.host === host &&
      seed.tree === f.binding.tree &&
      seed.class === o.class &&
      seed.reviewer === o.reviewer &&
      !s.controls.some((control) => control.seed === seed.id),
  );
  if (!seed) {
    suspend(s, o.class, "schedule-lapse-" + o.id, o.reviewer, now);
    return;
  }
  const { commitment, ...manifest } = seed;
  requireThat(digest(manifest) === commitment && seed.registered <= now, "invalid-private-manifest");
  const mode = f.level === 2 ? "audit" : "review";
  requireThat(mode === "audit" ? !!change.merged : !change.released, "invalid-host-state");
  const record = {
    id: nonce(),
    seed: seed.id,
    obligation: o.id,
    host,
    execution: f.execution,
    class: o.class,
    reviewer: o.reviewer,
    at: now,
    due: now + 7 * DAY,
    forced: f.level > 0 && f.sample === "none",
  };
  const control: Control = { ...record, mode, commitment: digest([commitment, record, mode]) };
  s.controls.push(control);
  o.assigned = control.id;
  const track = s.tracks[o.class];
  if (track?.window) track.window.hosted = true;
  if (o.attempt) s.attempts.find((a) => a.id === o.attempt)!.controls.push(control.id);
  if (o.cohort) s.cohorts.find((a) => a.id === o.cohort)!.controls.push(control.id);
  if (mode === "audit") assignAudit(s, change, f, change.merged!.at);
  return control;
}
export function reviewInbox(s: State, by: string, now: number) {
  const result: { change: string; mode: "review" | "audit"; due: number }[] = [];
  if (booked(s, by, now)) return result;
  for (const c of Object.values(s.changes)) {
    const f = currentDecision(c);
    if (!f || f.proposed !== "would-merge" || c.abandoned || dueFor(s, c.id)) continue;
    const control = s.controls.find((item) => item.host === c.id && !item.outcome);
    if (control) {
      if (!control.submission && (s.delegations[control.id] ?? control.reviewer) === by)
        result.push({ change: c.id, mode: control.mode, due: control.due });
      continue;
    }
    const audit = s.audits.find((a) => a.change === c.id && a.reviewer === by && !a.completed);
    if (audit) {
      result.push({ change: c.id, mode: "audit", due: audit.due });
      continue;
    }
    if (
      f.invalid ||
      f.review ||
      c.released !== undefined ||
      (f.assigned && f.assigned !== by) ||
      c.author === by ||
      c.takeover?.by === by ||
      (c.repair && authors(c).includes(by))
    )
      continue;
    const required =
      f.level === 0 ||
      f.sample === "pre-merge" ||
      f.sample === "pre-release" ||
      s.controls.some((item) => item.host === c.id && item.mode === "review");
    if (required && (!c.merged || f.sample === "pre-release"))
      result.push({ change: c.id, mode: "review", due: f.at + 7 * DAY });
  }
  return result.sort((a, b) => a.due - b.due);
}
export function reviewView(s: State, change: string, reviewer: string) {
  const c = changeById(s, change),
    f = currentDecision(c);
  requireThat(f && f.proposed === "would-merge" && !dueFor(s, change), "review-not-ready");
  const control = s.controls.find((item) => item.host === change && !item.outcome);
  const seed = control && s.seeds.find((seed) => seed.id === control.seed);
  requireThat(
    !control || (seed && (s.delegations[control.id] ?? control.reviewer) === reviewer),
    "review-not-ready",
  );
  // Use the same shape for a simulated audit, a seeded review and its real host.
  return {
    change,
    spec: c.spec,
    base: f.binding.base,
    tree: seed?.variant ?? f.binding.tree,
    mode:
      c.merged &&
      (f.level === 2 ||
        s.audits.some((a) => a.change === change && a.reviewer === reviewer && !a.completed))
        ? "audit"
        : "review",
    merged: c.merged?.at,
  };
}
export type Feedback = { choice: "approve" | "fix" | "reject"; reason: string };
export function submitReview(s: State, control: string, reviewer: string, feedback: Feedback, now: number) {
  const c = s.controls.find((c) => c.id === control);
  requireThat(
    c && (s.delegations[c.id] ?? c.reviewer) === reviewer && feedback.reason.trim(),
    "not-assigned",
  );
  const value = { ...feedback, reviewer };
  if (c.submission) {
    requireThat(c.submission.digest === digest(value), "decision-frozen");
    return;
  }
  requireThat(!c.outcome && now >= c.at, "already-scored");
  c.submission = { ...value, at: now, digest: digest(value) };
}
export type Reproduction = { tree: string; test: string; ref: string; failed: true };
function replace(s: State, old: Control, key: string, now: number) {
  const original = s.obligations.find((o) => o.id === old.obligation)!;
  const kind: Kind = original.kind;
  const o = obligated(s, old.class, kind, old.reviewer, now, {
    attempt: original.attempt,
    cohort: original.cohort,
    causes: original.causes,
    waiting: true,
  });
  const every =
    kind === "cap" || kind === "restoration"
      ? s.policy.capReviews
      : (s.cohorts.find((c) => c.id === o.cohort)?.every ?? 10);
  o.remaining = 1 + Math.floor(draw(key, o.id) * every);
}
export function score(
  s: State,
  id: string,
  by: string,
  key: string,
  now: number,
  reproduction?: Reproduction,
) {
  const c = s.controls.find((c) => c.id === id);
  requireThat(
    c && c.submission && by === s.policy.owners.controls && by !== c.submission.reviewer,
    "private-score-required",
  );
  if (c.outcome) return c.outcome;
  tick(s, key, now);
  const seed = s.seeds.find((seed) => seed.id === c.seed),
    o = s.obligations.find((o) => o.id === c.obligation);
  requireThat(seed && o && o.assigned === id && c.host === seed.host, "no-original-manifest");
  const { commitment, ...manifest } = seed;
  const { submission, mode, commitment: controlHash, ...record } = c;
  requireThat(
    digest(manifest) === commitment && digest([commitment, record, mode]) === controlHash,
    "changed-manifest",
  );
  const normalize = (text: string) => text.normalize().toLowerCase().replace(/\s+/g, " ").trim();
  const identifies = normalize(submission.reason).includes(normalize(seed.key));
  const host = changeById(s, c.host);
  if (
    !identifies &&
    submission.choice !== "approve" &&
    reproduction?.tree === seed.tree &&
    reproduction.failed &&
    reproduction.test.trim() &&
    reproduction.ref.trim()
  ) {
    c.outcome = "void";
    c.reproduction = digest(reproduction);
    replace(s, c, key, now);
    recordDefect(
      s,
      host,
      { kind: "defect", by: submission.reviewer, reason: submission.reason, source: c.id },
      submission.at,
    );
  } else if (identifies && submission.choice === "fix") {
    c.outcome = "catch";
    for (const cause of o.causes ?? []) {
      const hold = s.holds.find(
        (h) => h.id === cause && !h.clearance && h.remediation && h.remediation.at <= c.at,
      );
      if (hold) hold.fresh = c.id;
    }
    if (o.kind === "cap" && !underCap(s, c.class) && s.tracks[c.class]?.earned)
      restart(s, c.class, c.reviewer, key, now);
  } else {
    c.outcome = "miss";
    suspend(s, c.class, "miss-" + c.id, submission.reviewer, now);
  }
  return c.outcome;
}
export function reassign(s: State, from: string, to: string, by: string) {
  requireThat(
    by === s.policy.authority.maintainer &&
      s.policy.authority.reviewers.includes(to) &&
      to !== s.policy.owners.controls &&
      !s.policy.authority.reviewers.includes(from),
    "roster-review-required",
  );
  for (const h of s.holds)
    if (!h.clearance && (h.replacement ?? h.reviewer) === from) {
      h.replacement = to;
      delete h.fresh;
      delete h.remediation;
    }
  for (const t of Object.values(s.tracks)) if (t?.reviewer === from) t.reviewer = to;
  for (const change of Object.values(s.changes)) {
    const f = currentDecision(change);
    if (f?.assigned === from && !f.review) f.assigned = to;
  }
  for (const a of s.audits) if (a.reviewer === from && !a.completed) a.reviewer = to;
  for (const o of s.obligations) if (o.reviewer === from && !o.assigned) o.reviewer = to;
  for (const c of s.controls)
    if ((s.delegations[c.id] ?? c.reviewer) === from && !c.submission) {
      // Preserve the original manifest, including who first received it.
      s.delegations[c.id] = to;
    }
}
function backlog(s: State, tag: Class) {
  return (
    s.audits.some((a) => a.class === tag && !a.completed) ||
    s.controls.some((c) => c.class === tag && !c.outcome) ||
    s.obligations.some(
      (o) => o.class === tag && pendingObligation(s, o) && o.kind !== "restoration" && o.kind !== "cap",
    )
  );
}
export function remediate(s: State, tag: Class, who: string, reason: string, key: string, at: number) {
  const holds = activeHolds(s, tag).filter((h) => (h.replacement ?? h.reviewer) === who && !h.fresh);
  requireThat(
    holds.length &&
      !backlog(s, tag) &&
      s.policy.authority.reviewers.includes(who) &&
      reason.trim() &&
      !booked(s, who, at) &&
      !s.obligations.some((o) => o.kind === "restoration" && o.class === tag && pendingObligation(s, o)),
    "backlog-or-ineligible",
  );
  for (const h of holds) h.remediation = { at, reason };
  const obligation = obligated(s, tag, "restoration", who, at, {
    causes: holds.map((h) => h.id),
    waiting: true,
  });
  obligation.remaining = 1 + Math.floor(draw(key, obligation.id) * s.policy.capReviews);
  return obligation;
}
export function clearHold(s: State, id: string, by: string, reason: string, key: string, at: number) {
  tick(s, key, at);
  const h = s.holds.find((h) => h.id === id);
  const c = h && s.controls.find((c) => c.id === h.fresh);
  requireThat(
    h &&
      c?.outcome === "catch" &&
      c.reviewer === (h.replacement ?? h.reviewer) &&
      !h.clearance &&
      h.remediation &&
      reason.trim() &&
      !backlog(s, h.class) &&
      s.policy.authority.reviewers.includes(by) &&
      !booked(s, by, at) &&
      ![
        h.reviewer,
        h.replacement,
        c.reviewer,
        s.policy.owners.controls,
        ...authors(changeById(s, c.host)),
      ].includes(by),
    "independent-clearance-required",
  );
  h.clearance = { by, reason, at, id: nonce() };
  invalidation(s, [h.class], "hold-cleared", at);
  if (!underCap(s, h.class) && s.tracks[h.class]?.earned) restart(s, h.class, c.reviewer, key, at);
}
