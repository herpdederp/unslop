import { digest, requireThat, unique, type Class } from "../core.js";
import type { Review } from "../github.js";
import type { Spec } from "../policy.js";
import type { Binding, Execution } from "../records/contract.js";
import { assign, dueFor } from "./controls.js";
import { enrollDecision, finish, flag, startGraduation } from "./graduation.js";
import { activate } from "./governance.js";
import { recordDefect } from "./incidents.js";
import { assignAudit, offerReview, restart, tick } from "./schedule.js";
import {
  authors,
  changeById,
  currentDecision,
  humans,
  invalidation,
  pendingControls,
  type Change,
  type Expense,
  type Frozen,
  type State,
} from "./state.js";
import { approver, decide, releasePacket, reviewPacket, type Context, type Decision } from "./verdict.js";

export function approveSpec(s: State, id: string, spec: Spec, by: string, at: number) {
  const c = changeById(s, id);
  requireThat(
    humans(s).includes(by) && !c.merged && (!spec.standing || s.policy.standing.includes(digest(spec))),
    "intent-approval",
  );
  const updated = digest(spec);
  if (updated !== c.intent.hash) {
    requireThat(!dueFor(s, c.id) && !pendingControls(s, c.id).length, "pending-control-retry");
    if (c.pending) c.previous = c.pending;
    delete c.pending;
    const request = s.gates[id];
    if (request?.state === "open") {
      delete request.reviewer;
      delete request.review;
    }
  }
  c.spec = structuredClone(spec);
  c.intent = { by, at, hash: updated, epoch: s.epoch };
}
export function attachExecution(s: State, e: Execution, pr: number, at: number) {
  const c = changeById(s, e.binding.change);
  requireThat(!s.seeds.some((seed) => seed.variant === e.binding.tree), "control-tree");
  requireThat(
    !c.merged && c.intent.hash === e.binding.spec && s.approved === e.binding.policy,
    "invalid-candidate",
  );
  requireThat(
    !Object.values(s.changes).some((other) => other.id !== c.id && other.pulls.includes(pr)),
    "pr-change-already-bound",
  );
  requireThat(!dueFor(s, c.id) && !pendingControls(s, c.id).length, "pending-control-retry");
  const gate = s.gates[c.id];
  if (gate?.state === "open" && digest(gate.binding) !== digest(e.binding)) {
    delete gate.reviewer;
    delete gate.review;
  }
  const previous = currentDecision(c);
  if (previous && previous.execution !== e.id && !previous.invalid) previous.invalid = "superseded/" + at;
  c.pending = e.id;
  delete c.abandoned;
  delete c.previous;
  c.pulls = unique([...c.pulls, pr]);
}
export function cost(c: Change, expense: Expense) {
  requireThat(
    [expense.minutes, expense.tokens, expense.human].every((n) => Number.isFinite(n) && n >= 0),
    "invalid-cost",
  );
  c.costs.push({ ...expense });
}
export function bounce(c: Change, execution: string, reason: string) {
  const tag = "bounce/" + execution;
  if (c.advice.includes(tag)) return;
  requireThat(c.rounds < 2, "human-takeover");
  c.rounds++;
  c.advice.push(tag, reason);
}
export function freeze(s: State, ctx: Context, key: string) {
  requireThat(ctx.stage === "freeze", "freeze-before-review");
  const c = changeById(s, ctx.execution.binding.change);
  const prior = c.frozen.find((r) => r.execution === ctx.execution.id);
  if (prior) return prior;
  const decision = decide(s, ctx, key);
  const f: Frozen = {
    execution: decision.execution,
    at: ctx.now,
    binding: structuredClone(decision.binding),
    classes: [...decision.classes],
    risk: decision.risk,
    level: decision.auth.level,
    limits: decision.limits,
    sample: decision.sample,
    history: decision.session?.history,
    proposed: decision.proposed,
    eligible: decision.eligible,
    result: digest(decision),
  };
  c.frozen.push(f);
  if (f.sample !== "none") c.sampled = f.sample;
  if (ctx.records.build?.checks.find((k) => k.check === "suite")?.status === "fail") {
    const report = ctx.records.build.checks.find((k) => k.check === "suite")!.suite;
    c.failures.push({ binding: f.binding, tests: report?.failed ?? [], id: f.execution });
  }
  if (ctx.records.build?.checks.some((k) => k.check === "suite" && k.status === "pass")) {
    for (const failure of c.failures)
      if (!s.notices.some((n) => n.reference === failure.id)) {
        for (const task of ["flaky-test-triage", "root-cause-investigation"])
          s.notices.push({
            at: ctx.now,
            reason: task,
            reference: failure.id,
            recipients: [s.policy.owners.defects],
          });
      }
  }
  if (f.proposed === "would-merge" && !c.merged) {
    enrollDecision(s, c, f);
    if (f.level !== 2) {
      offerReview(s, c, f, "review", key, ctx.now);
      assign(s, c.id, ctx.now);
    }
  }
  for (const rule of unique(decision.findings.map((item) => item.split("/")[0]!))) {
    const findings = decision.findings.filter((item) => item.split("/")[0] === rule);
    flag(s, c, f.execution, rule, f.risk, findings, ctx.now);
    if (!c.advice.includes(rule)) c.advice.push(rule);
  }
  return f;
}
export function recordApproval(s: State, b: Binding, reviews: Review[], at: number) {
  const c = changeById(s, b.change),
    f = currentDecision(c);
  requireThat(
    f?.proposed === "would-merge" &&
      !f.invalid &&
      digest(f.binding) === digest(b) &&
      !dueFor(s, c.id) &&
      !pendingControls(s, c.id).length,
    "review-before-freeze",
  );
  const by = approver(s, b, c, reviews)("merge", false, f.assigned);
  const review = reviews.findLast(
    (r) => r.user.id === by && r.state === "APPROVED" && r.commit_id === b.head,
  );
  requireThat(
    by &&
      review &&
      review.submitted_at &&
      Date.parse(review.submitted_at) >= Math.floor(f.at / 1000) * 1000 &&
      Date.parse(review.submitted_at) <= at + 5000,
    "current-human-approval",
  );
  f.review = {
    by,
    at,
    diff: b.diff,
    independent: !authors(c).includes(by),
    packet: reviewPacket(s, b, "merge"),
  };
  for (const tag of f.classes) {
    if (f.level === 1 && f.sample !== "none" && s.tracks[tag]) s.tracks[tag]!.lastSample = at;
  }
  return f.review;
}
export function approveSolo(s: State, b: Binding, by: string, packet: string, at: number) {
  const c = changeById(s, b.change),
    f = currentDecision(c);
  requireThat(
    by === s.policy.authority.maintainer &&
      c.author === by &&
      !c.agent &&
      !c.repair &&
      !c.merged &&
      f?.proposed === "would-merge" &&
      !f.invalid &&
      f.level === 0 &&
      !f.assigned &&
      !f.eligible &&
      f.at <= at &&
      f.limits.includes("solo-evidence") &&
      !f.classes.includes("gate") &&
      digest(f.binding) === digest(b) &&
      !dueFor(s, c.id) &&
      !pendingControls(s, c.id).length &&
      packet === reviewPacket(s, b, "merge"),
    "solo-approval-ineligible",
  );
  f.review = { by, at, diff: b.diff, independent: false, solo: true, packet };
}
export function landed(s: State, decision: Decision, sha: string, key: string, at: number) {
  const c = changeById(s, decision.binding.change),
    f = currentDecision(c);
  requireThat(
    decision.success &&
      decision.stage === "merge" &&
      f?.execution === decision.execution &&
      !c.merged &&
      !s.seeds.some((seed) => seed.variant === decision.binding.tree) &&
      !pendingControls(s, c.id).length,
    "merge-not-authorized",
  );
  c.merged = { sha, at, execution: f.execution };
  if (s.policy.release === "merge") c.released = at;
  assignAudit(s, c, f, at, decision.audits);
  if (f.level === 2 && decision.auth.level === 2) {
    offerReview(s, c, f, "audit", key, at);
    assign(s, c.id, at);
  }
  if (f.classes.includes("gate")) activate(s, decision.binding, at);
}
export function released(s: State, decision: Decision, sha: string, at: number) {
  const c = changeById(s, decision.binding.change);
  requireThat(
    s.policy.release === "separate" &&
      !c.released &&
      decision.stage === "release" &&
      decision.success &&
      c.merged?.sha === sha &&
      decision.execution === (c.recheck ?? c.merged.execution) &&
      !pendingControls(s, c.id).length &&
      !s.seeds.some((seed) => seed.variant === decision.binding.tree),
    "release-not-authorized",
  );
  c.released = at;
}
export function approveRelease(s: State, e: Execution, by: string, packet: string, at: number) {
  const c = changeById(s, e.binding.change),
    f = currentDecision(c);
  requireThat(
    s.policy.release === "separate" &&
      c.merged &&
      c.released === undefined &&
      f &&
      !f.invalid &&
      humans(s).includes(by) &&
      (!f.assigned || by === f.assigned) &&
      by !== c.author &&
      by !== c.takeover?.by &&
      (!c.repair || !authors(c).includes(by)) &&
      !pendingControls(s, c.id).length &&
      at < e.expires &&
      packet === releasePacket(s, e.binding, e.id),
    "release-approval-required",
  );
  c.releaseReview = { by, at, packet };
  if (f.sample === "pre-release") {
    f.review = { by, at, diff: f.binding.diff, independent: !authors(c).includes(by), packet };
    for (const tag of f.classes) if (s.tracks[tag]) s.tracks[tag]!.lastSample = at;
  }
}
export function audit(
  s: State,
  id: string,
  by: string,
  reason: string,
  defect: boolean,
  key: string,
  now: number,
) {
  tick(s, key, now);
  const a = s.audits.find((a) => a.id === id);
  requireThat(
    a && !a.completed && by === a.reviewer && reason.trim() && !pendingControls(s, a.change).length,
    "audit-not-ready",
  );
  const c = changeById(s, a.change);
  requireThat(c.merged?.execution === a.execution, "wrong-audit-host");
  if (defect) recordDefect(s, c, { kind: "defect", by, reason, source: id }, now);
  a.completed = now;
}
export function begin(s: State, tag: Class, reviewer: string, key: string, now: number) {
  tick(s, key, now);
  return startGraduation(s, tag, reviewer, key, now);
}
export function closeAttempt(
  s: State,
  id: string,
  by: string,
  evidence: string,
  key: string,
  now: number,
  abandon = false,
) {
  tick(s, key, now);
  const a = s.attempts.find((item) => item.id === id);
  requireThat(a, "unregistered-attempt");
  finish(s, a, by, evidence, now, abandon);
  if (a.status === "passed" && a.kind === "graduation") {
    const tag = a.class!,
      t = s.tracks[tag]!;
    t.earned = a.level === 0 ? 1 : 2;
    restart(s, tag, a.reviewer!, key, now);
    invalidation(s, [tag], "graduated", now);
  }
}
