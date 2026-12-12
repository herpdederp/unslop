import { classes, DAY, digest, githubId, nonce, requireThat, sameSet, signed, unique } from "../core.js";
import { assertPolicyEvolution, configuredOperators, policySchema, type Policy } from "../policy.js";
import type { Review } from "../github.js";
import type { Binding } from "../records/contract.js";
import {
  authors,
  changeById,
  demote,
  humans,
  invalidation,
  invalidateAll,
  materialChange,
  type GateRequest,
  type Pause,
  type State,
} from "./state.js";

export function enroll(s: State, reviewer: string, externalDigest: string, at: number) {
  requireThat(
    !s.enrolled &&
      s.policy.authority.reviewers.includes(reviewer) &&
      s.approved === externalDigest &&
      digest(s.policy) === externalDigest,
    "initial-independent-approval",
  );
  s.enrolled = { by: reviewer, at };
}
export function gatePacket(s: State, b: Binding, next?: Policy) {
  return digest({
    change: b.change,
    head: b.head,
    diff: b.diff,
    spec: b.spec,
    policy: s.approved,
    epoch: s.epoch,
    next: next ? digest(next) : s.approved,
  });
}
function approvedPolicy(s: State, next: Policy) {
  assertPolicyEvolution(s.policy, next);
  if (configuredOperators(s.policy)) requireThat(configuredOperators(next), "missing-operator-public-keys");
  if (s.policy.advisors.some((tag) => !next.advisors.includes(tag))) {
    requireThat(
      s.replays.some(
        (r) =>
          r.policy === s.approved &&
          r.ref === next.retirement &&
          sameSet(r.original, s.policy.advisors) &&
          sameSet(r.enabled, next.advisors),
      ),
      "combined-replay-required",
    );
  }
  for (const item of next.blocking) {
    const prior = s.policy.blocking.find(
      (rule) => digest(rule) === digest(item) && s.calibrated.includes(rule.attempt),
    );
    requireThat(
      s.phase === 4 &&
        (prior ||
          s.attempts.some(
            (a) =>
              a.id === item.attempt &&
              a.kind === "advisory" &&
              a.status === "passed" &&
              a.policy === s.approved &&
              a.by &&
              a.evidence &&
              a.risk === item.risk &&
              a.rule === item.rule,
          )),
      "calibration-and-review-required",
    );
  }
}
export function requestGate(s: State, by: string, binding: Binding, at: number, next?: Policy) {
  requireThat(
    by === s.policy.authority.maintainer && binding.policy === s.approved,
    "maintainer-registration-required",
  );
  const c = changeById(s, binding.change);
  requireThat(c.intent.hash === binding.spec, "unapproved-spec");
  if (next) {
    next = policySchema.parse(next);
    approvedPolicy(s, next);
  }
  const prior = s.gates[c.id];
  const packet = gatePacket(s, binding, next);
  if (prior?.state === "open" && packet === prior.packet) return prior;
  const g: GateRequest = {
    change: c.id,
    authors: unique([...authors(c), ...(prior?.authors ?? [])]),
    sponsor: c.sponsor,
    binding,
    submitted: at,
    packet,
    state: "open",
    next,
  };
  s.gates[c.id] = g;
  return g;
}
export function endRequest(
  s: State,
  change: string,
  by: string,
  decision: "withdrawn" | "rejected",
  at: number,
) {
  const g = s.gates[change];
  requireThat(
    g?.state === "open" &&
      (decision === "withdrawn"
        ? s.policy.authority.maintainer === by
        : s.policy.authority.reviewers.includes(by) && !g.authors.includes(by)),
    "request-not-open",
  );
  if (decision === "rejected") s.objections.push({ id: nonce(), change, by, diff: g.binding.diff, at });
  g.state = decision;
  invalidation(s, ["gate"], decision, at);
}
export function notifyGates(s: State, now: number) {
  for (const g of Object.values(s.gates))
    if (g.state === "open" && !g.reviewer && !g.escalated && now - g.submitted >= DAY) {
      g.escalated = now;
      s.notices.push({
        at: now,
        reason: "independent gate review overdue",
        recipients: humans(s),
        reference: g.change,
      });
    }
}
export function addressObjection(s: State, objection: string, by: string, reason: string) {
  const item = s.objections.find((o) => o.id === objection);
  const g = item && s.gates[item.change];
  requireThat(
    g &&
      item &&
      !item.resolution &&
      g.state === "open" &&
      item.diff !== g.binding.diff &&
      reason.trim() &&
      s.policy.authority.reviewers.includes(by) &&
      !g.authors.includes(by),
    "unresolved-objection",
  );
  item.resolution = { by, reason, diff: g.binding.diff };
}
export function currentReviews(reviews: Review[]) {
  const latest = new Map<string, Review>();
  for (const r of reviews)
    if (r.user.type === "User" && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state))
      latest.set(r.user.id, r);
  return [...latest.values()];
}
export function checkGate(s: State, binding: Binding, reviews: Review[], at: number) {
  const g = s.gates[binding.change];
  if (!g || g.state !== "open") return false;
  delete g.reviewer;
  delete g.review;
  if (
    g.packet !== gatePacket(s, binding, g.next) ||
    binding.policy !== s.approved ||
    digest(g.binding) !== digest(binding)
  )
    return false;
  const eligible = (r: Review) =>
    r.user.type === "User" &&
    s.policy.authority.reviewers.includes(r.user.id) &&
    !g.authors.includes(r.user.id);
  for (const r of reviews.filter(
    (r) => eligible(r) && r.state === "CHANGES_REQUESTED" && r.commit_id === binding.head,
  )) {
    if (!s.objections.some((o) => o.id === r.id))
      s.objections.push({ id: r.id, change: g.change, by: r.user.id, diff: binding.diff, at });
  }
  if (s.objections.some((o) => o.change === g.change && !o.resolution)) return false;
  const approved = currentReviews(reviews).find(
    (r) =>
      eligible(r) &&
      r.commit_id === binding.head &&
      r.state === "APPROVED" &&
      r.body?.split(/\r?\n/).some((line) => line.trim() === "anti-slop/gate " + g.packet),
  );
  if (!approved) return false;
  g.reviewer = approved.user.id;
  g.review = approved.id;
  return true;
}
export function activate(s: State, b: Binding, at: number) {
  const g = s.gates[b.change];
  requireThat(
    g?.state === "open" &&
      g.reviewer &&
      g.review &&
      g.packet === gatePacket(s, b, g.next) &&
      changeById(s, b.change).merged,
    "gate-not-landed",
  );
  if (g.next) {
    approvedPolicy(s, g.next);
    s.calibrated = g.next.blocking.map((item) => item.attempt);
    s.policy = structuredClone(g.next);
    s.approved = digest(s.policy);
  }
  g.state = "landed";
  materialChange(s, "gate-activated", at);
  invalidateAll(s, "approval-reset", at);
  s.decoys = {};
}
export function pause(s: State, cause: Pause, at: number, by?: string) {
  if (cause === "emergency") requireThat(by === s.policy.authority.maintainer, "maintainer-only");
  if (!s.pauses.includes(cause)) {
    s.pauses.push(cause);
    invalidation(s, classes, cause, at);
  }
}
export function reconcilePolicy(s: State, external: string, now: number) {
  if (external !== s.approved || digest(s.policy) !== s.approved) pause(s, "policy-drift", now);
  return !s.pauses.includes("policy-drift");
}
export function unpause(s: State, by: string, cause: Pause, external: string, reason: string, now: number) {
  requireThat(
    s.policy.authority.reviewers.includes(by) &&
      external === s.approved &&
      external === digest(s.policy) &&
      reason.trim() &&
      s.pauses.includes(cause),
    "independent-reconciliation",
  );
  s.pauses = s.pauses.filter((p) => p !== cause);
  invalidation(s, classes, "restored-" + cause + "-" + reason, now);
}
export type Recovery = {
  policy: string;
  replacement: string;
  nonce: string;
  evidence: { reviewer: string; kind: string; reference: string }[];
};
export function recover(s: State, ticket: Recovery, signature: string, at: number) {
  const { authority } = s.policy,
    r = authority.recovery;
  const ineligible = unique([
    authority.maintainer,
    ticket.replacement,
    ...Object.values(s.gates)
      .filter((g) => g.state === "open")
      .flatMap((g) => [g.sponsor, ...g.authors]),
  ]);
  requireThat(
    r &&
      s.enrolled &&
      ticket.policy === s.approved &&
      s.approved === digest(s.policy) &&
      (!Object.keys(authority.operators).length || !!authority.operators[ticket.replacement]) &&
      !ineligible.includes(r.id) &&
      !humans(s).includes(ticket.replacement) &&
      githubId.safeParse(ticket.replacement).success &&
      !s.recoveries.includes(ticket.nonce) &&
      ticket.nonce.length >= 16,
    "recovery-not-authorized",
  );
  requireThat(
    sameSet(
      authority.reviewers,
      ticket.evidence.map((e) => e.reviewer),
    ) &&
      ticket.evidence.every(
        (e) =>
          r.evidence.includes(e.kind) &&
          e.reference.trim() &&
          !/silence|refus|object|conflict|timeout|revision|disagree/i.test(e.kind),
      ),
    "unavailability-not-proven",
  );
  requireThat(signed(r.publicKey, ticket, signature), "invalid-recovery-signature");
  s.recoveries.push(ticket.nonce);
  authority.reviewers = [ticket.replacement];
  s.approved = digest(s.policy);
  materialChange(s, "roster-recovery", at);
  demote(s, classes, "roster-recovery", at);
  invalidateAll(s, "roster-recovery", at);
  s.decoys = {};
  s.notices.push({
    at,
    reason: "fresh independent reviews required after roster recovery",
    recipients: humans(s),
    reference: ticket.nonce,
  });
}
