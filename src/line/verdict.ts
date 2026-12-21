import {
  digest,
  maxRisk,
  requireThat,
  risks,
  sameSet,
  unique,
  type Class,
  type Level,
  type Risk,
} from "../core.js";
import type { Analysis } from "../analysis/diff.js";
import { compiledSurface } from "../analysis/emitted.js";
import { routeEvidence } from "../analysis/evidence.js";
import type { Review } from "../github.js";
import type { Binding, Execution, Records, Verification } from "../records/contract.js";
import { checkGate, currentReviews, pause } from "./governance.js";
import { dueFor } from "./controls.js";
import { checkRepairQueue } from "./incidents.js";
import { auditPlan, suspended, tick } from "./schedule.js";
import {
  activeHolds,
  authors,
  changeById,
  currentDecision,
  humans,
  pendingControls,
  type Change,
  type Frozen,
  type State,
} from "./state.js";
import { verifyBehavior, type Approval, type Evidence } from "./behavior.js";

export function reviewPacket(s: State, b: Binding, purpose: string) {
  const c = changeById(s, b.change),
    f = purpose === "merge" ? currentDecision(c) : undefined;
  const assigned = f?.assigned;
  const authority = f?.classes.map((tag) => [tag, s.tracks[tag]?.generation]);
  const assignments = f
    ? s.controls.filter((item) => item.host === c.id).map((item) => [item.id, item.outcome])
    : undefined;
  return digest({
    purpose,
    assigned,
    epoch: s.epoch,
    binding: b,
    execution: c.pending,
    frozen: f?.result,
    authority,
    assignments,
  });
}
// Bind each independent approval to the exact rationale it covers. A
// separate declaration can change without invalidating the other packets.
export function evidencePurpose({ edit, reason }: Evidence["declared"][number]) {
  return "evidence/" + digest({ edit, reason });
}
export function soloPacket(s: State, b: Binding, extra: Evidence, edit: string) {
  const self = extra.solo.find((item) => item.edit === edit);
  const declared = extra.declared.find((item) => item.edit === edit);
  requireThat(self && declared, "solo-requires-declared-edit");
  return reviewPacket(s, b, "solo/" + digest({ self, declared }));
}
export function releasePacket(s: State, b: Binding, execution: string) {
  const c = changeById(s, b.change),
    f = c.frozen.find((v) => v.execution === execution);
  requireThat(
    c.merged &&
      f?.proposed === "would-merge" &&
      !f.invalid &&
      digest(f.binding) === digest(b) &&
      (c.recheck ?? c.merged.execution) === execution,
    "no-verified-release",
  );
  return digest({
    purpose: "release",
    sha: c.merged.sha,
    execution,
    binding: b,
    epoch: s.epoch,
    frozen: f.result,
    authority: f.classes.map((tag) => [tag, s.tracks[tag]?.generation]),
  });
}
export function approver(s: State, b: Binding, c: Change, reviews: Review[]): Approval {
  const current = currentReviews(reviews).filter(
    (r) =>
      (c.agent || c.author !== r.user.id) &&
      r.state === "APPROVED" &&
      r.commit_id === b.head &&
      humans(s).includes(r.user.id),
  );
  return (purpose, independent = false, by) => {
    const packet = reviewPacket(s, b, purpose);
    return current.find(
      (r) =>
        (!by || r.user.id === by) &&
        (!independent || !authors(c).includes(r.user.id)) &&
        r.body?.split(/\r?\n/).some((line) => line.trim() === "anti-slop/approve " + packet),
    )?.user.id;
  };
}
export function authority(s: State, tags: Class[], risk: Risk, manual: string[], now: number) {
  const limits: string[] = [...manual];
  if (s.phase <= 3) limits.push("phase-" + s.phase);
  if (risk === "High" || !tags.length) limits.push("high-risk");
  if (!s.enrolled) limits.push("unenrolled");
  if (s.pauses.length) limits.push(...s.pauses);
  const classes = tags.map((tag) => {
    const track = s.tracks[tag];
    const earned = track?.earned ?? 0;
    const ceiling = risks[tag][1];
    const holds = activeHolds(s, tag);
    const cap = suspended(s, tag, now);
    if (cap) limits.push("oversight/" + tag);
    if (!track) limits.push("missing/" + tag);
    if (earned === 0) limits.push("earned/" + tag);
    return { tag, earned, ceiling, cap, holds: holds.map((h) => h.id), generation: track?.generation ?? 0 };
  });
  const level = (limits.length ? 0 : Math.min(...classes.flatMap((t) => [t.earned, t.ceiling]))) as Level;
  if (!limits.length)
    for (const t of classes) {
      if (t.earned === level) limits.push("earned/" + t.tag);
      if (t.ceiling === level) limits.push("ceiling/" + t.tag);
    }
  return { classes, level, limits: unique(limits) };
}
export function sessionLimit(c: Change, b: Binding) {
  const session = c.sessions.findLast((x) => x.head === b.head && x.base === b.base && x.tree === b.tree);
  const underFull = c.sessions.some((x) => x.history === "full");
  const reason = !c.agent
    ? undefined
    : underFull
      ? "full-history"
      : !session?.inputs
        ? "missing-session"
        : undefined;
  return { session, reason };
}
export type Context = {
  analysis: Analysis;
  execution: Execution;
  records: Records;
  verification: Verification;
  extra: Evidence;
  reviews: Review[];
  now: number;
  stage: "freeze" | "merge" | "release";
};
export function decide(s: State, ctx: Context, key: string) {
  const { execution: e, records, verification: v, extra, reviews, now, stage } = ctx,
    b = e.binding;
  const c = changeById(s, b.change);
  const { analysis: a, missing } = compiledSurface(
    ctx.analysis,
    records.build?.checks ?? [],
    c.spec,
    s.policy,
  );
  tick(s, key, now);
  const approval = approver(s, b, c, reviews);
  const blocked: string[] = [],
    waiting: string[] = [],
    manual: string[] = [],
    ineligible: string[] = [];
  if (s.approved !== digest(s.policy)) pause(s, "policy-drift", now);
  if (!s.enrolled || s.phase === 0) waiting.push("measurement-only");
  if (s.pauses.includes("policy-drift") || s.pauses.includes("landing-mismatch"))
    blocked.push("unreconciled-policy-or-landing");
  if (c.intent.hash !== digest(c.spec) || c.intent.hash !== b.spec || c.intent.epoch !== s.epoch)
    waiting.push("intent-approval");
  const renewed = !!c.merged && c.recheck === e.id;
  if (
    b.diff !== a.hash ||
    b.policy !== s.approved ||
    b.product !== s.policy.product.id ||
    (c.recheck ?? c.pending) !== e.id ||
    e.superseded
  )
    blocked.push("stale-binding");
  if (renewed) manual.push("release-recheck");
  if (c.abandoned) blocked.push("abandoned");
  if (s.seeds.some((seed) => seed.variant === b.tree)) blocked.push("never-land-control");
  if (!checkRepairQueue(s, c, b.tree)) waiting.push("shortcut-quarantine");
  if (c.repair) {
    manual.push("incident-repair");
    ineligible.push("incident-repair");
  }
  for (const hit of a.regressions)
    if (!c.repair || !hit.unchanged) blocked.push("regression/" + hit.id + "/" + hit.path);
  if (v.status === "pending") waiting.push(v.reason);
  if (v.status === "failure") blocked.push(v.reason);
  if (now >= e.expires && !blocked.includes("expired")) blocked.push("expired");
  if (missing && v.status === "success") blocked.push("missing-type-surface");
  if (!sameSet(e.scenarios, a.scenarios)) blocked.push("scenario-plan");
  if (a.over.length) blocked.push(...a.over.map((k) => "spec-budget/" + k));
  if (a.growth.length) manual.push("unexpected-file-growth");
  if (a.soft) manual.push("soft-budget");
  if (c.rounds >= 2 || c.takeover) {
    manual.push("human-takeover");
    ineligible.push("human-takeover");
  }
  if (c.holds.length) waiting.push(...c.holds);
  if (c.failures.some((f) => f.binding.tree === b.tree && f.binding.base === b.base))
    blocked.push("prior-failure");
  const { session, reason } = sessionLimit(c, b);
  if (reason) {
    manual.push(reason);
    ineligible.push(reason);
  }
  // An ordinary setup change needs no declaration. If replay demonstrates
  // changed intent, the owner can use the same signed, per-test approval
  // path as for an assertion rewrite. No declaration grants no approval.
  const setup = (a.rewrites ?? []).flatMap((t) => (t.setup ? [t.setup] : []));
  const edits = routeEvidence([...a.edits, ...setup], c.spec, extra.declared).filter(
    (e) => !e.advisory || e.bucket !== "undeclared",
  );
  const solo: string[] = [],
    approved: Record<string, string> = {};
  const gate = a.classes.includes("gate");
  if (gate) {
    const g = s.gates[c.id];
    const landed =
      !!c.merged &&
      g?.state === "landed" &&
      g.review &&
      g.reviewer &&
      g.binding.head === b.head &&
      g.binding.spec === b.spec &&
      g.binding.diff === b.diff &&
      g.binding.tree === b.tree;
    if (!landed && !checkGate(s, b, reviews, now)) waiting.push("independent-gate-approval");
  }
  for (const edit of edits) {
    if (edit.bucket === "undeclared") blocked.push("undeclared/" + edit.id);
    if (edit.bucket !== "declared") continue;
    const reviewer = approval(evidencePurpose({ edit: edit.id, reason: edit.reason! }), true);
    if (reviewer) approved[edit.id] = reviewer;
    else {
      const self = extra.solo.find((k) => k.edit === edit.id);
      if (
        !gate &&
        self &&
        !c.agent &&
        !c.repair &&
        c.author === s.policy.authority.maintainer &&
        c.soloConsents?.some(
          (consent) =>
            consent.execution === e.id &&
            consent.edit === self.edit &&
            consent.by === c.author &&
            consent.packet === soloPacket(s, b, extra, self.edit),
        )
      ) {
        manual.push("solo-evidence");
        ineligible.push("solo");
        solo.push(edit.id);
      } else waiting.push("evidence-approval/" + edit.id);
    }
  }
  const duplicates = records.build?.checks.find((c) => c.check === "duplicates")?.detail;
  const duplicateHits = Array.isArray(duplicates) && duplicates.length > 0;
  const risk = duplicateHits || extra.properties.some((p) => p.raise) ? "High" : maxRisk(a.classes);
  const authorized = new Set(
    edits.filter((e) => e.bucket === "pre-approved" || approved[e.id]).map((e) => e.id),
  );
  const behavior = verifyBehavior(s, c, e, a, records, extra, approval, risk, authorized);
  waiting.push(...behavior.waiting);
  blocked.push(...behavior.blocked);
  manual.push(...behavior.manual);
  if (s.phase === 4)
    for (const item of s.policy.blocking) {
      if (
        item.risk === risk &&
        s.calibrated.includes(item.attempt) &&
        behavior.mutation?.complete &&
        behavior.findings.some((f) => f.split("/")[0] === item.rule)
      )
        blocked.push("calibrated/" + item.rule);
    }
  if (behavior.manual.length) ineligible.push(...behavior.manual);
  if (c.spec.standing) {
    const tag = c.spec.standing.kind;
    const control = s.decoys[tag];
    if (
      s.phase < 3 ||
      s.blockedInventory ||
      !s.policy.standing.includes(b.spec) ||
      !control?.pass ||
      control.version !== digest([s.approved, s.policy.risk.inventory]) ||
      now - control.at >= 7 * 86400000
    )
      waiting.push("trim-controls");
    if (
      !e.build.checks.includes("trim") ||
      !records.build?.checks.some((r) => r.check === "trim" && r.status === "pass")
    )
      blocked.push("missing-trim-proof");
  }
  const auth = authority(s, a.classes, risk, manual, now);
  const draw =
    auth.level === 1 && c.draw < 0.2
      ? s.policy.sample
      : auth.level === 2 && c.draw < 0.05
        ? "audit"
        : "none";
  // A later level or policy can add a stricter review, never erase one.
  // Preserve earlier L2 audits independently of the current review hold.
  const sample: Frozen["sample"] =
    (["pre-merge", "pre-release", "audit"] as const).find((kind) => kind === c.sampled || kind === draw) ??
    "none";
  const audits = stage === "merge" ? auditPlan(s, c, now, draw === "audit" ? a.classes : []) : [];
  const proposed: Frozen["proposed"] = blocked.length
    ? "blocked"
    : waiting.length
      ? "awaiting-evidence"
      : "would-merge";
  const frozen = c.frozen.find((f) => f.execution === e.id);
  const review = frozen?.review;
  const signedSolo =
    !!solo.length &&
    !gate &&
    !c.agent &&
    review?.solo &&
    review.by === c.author &&
    c.author === s.policy.authority.maintainer &&
    frozen?.level === 0 &&
    !frozen.assigned;
  const mergeBy = signedSolo ? c.author : approval("merge", false, frozen?.assigned);
  const routine =
    auth.level === 0 ||
    frozen?.level === 0 ||
    sample === "pre-merge" ||
    (stage === "release" && sample === "pre-release") ||
    s.controls.some((control) => control.host === c.id && control.mode === "review");
  const actual = [...blocked, ...waiting];
  if (audits.some((a) => !a.reviewer)) actual.push("audit-reviewer-unavailable");
  if (stage !== "freeze") {
    if (
      !frozen ||
      frozen.invalid ||
      frozen.proposed !== "would-merge" ||
      digest(frozen.binding) !== digest(b)
    )
      actual.push("no-current-freeze");
    const signedRelease =
      stage === "release" &&
      c.merged &&
      frozen?.proposed === "would-merge" &&
      !frozen.invalid &&
      c.releaseReview &&
      humans(s).includes(c.releaseReview.by) &&
      c.releaseReview.packet === releasePacket(s, b, e.id);
    if (
      routine &&
      !signedRelease &&
      (!review ||
        !mergeBy ||
        review.by !== mergeBy ||
        review.diff !== b.diff ||
        review.packet !== reviewPacket(s, b, "merge") ||
        c.takeover?.by === review.by ||
        (c.repair && !review.independent) ||
        (!c.agent && review.by === c.author && !signedSolo))
    )
      actual.push("routine-human-approval");
    if (
      currentReviews(reviews).some(
        (r) => r.state === "CHANGES_REQUESTED" && humans(s).includes(r.user.id) && r.commit_id === b.head,
      )
    )
      actual.push("changes-requested");
    if (pendingControls(s, c.id).length || dueFor(s, c.id)) actual.push("review-outstanding");
    if (stage === "release" && !c.merged) actual.push("unmerged");
    if (stage === "release" && (c.released !== undefined || currentDecision(c)?.invalid))
      actual.push("invalid-release");
    if (stage === "merge" && c.merged) actual.push("already-merged");
  }
  const eligible =
    proposed === "would-merge" &&
    !ineligible.length &&
    !c.material &&
    !gate &&
    !s.pauses.length &&
    s.phase === 4 &&
    risk !== "High" &&
    !manual.length &&
    !auth.classes.some((t) => t.cap);
  const findings = [
    ...a.warnings,
    ...behavior.findings,
    ...(duplicateHits ? ["duplicate"] : []),
    ...extra.properties.map((p) => p.rule),
  ];
  return {
    execution: e.id,
    binding: b,
    at: now,
    stage,
    classes: a.classes,
    surface: a.surface,
    risk,
    auth,
    sample,
    audits,
    eligible,
    proposed,
    blocked,
    waiting,
    routine,
    mergeBy,
    actual: unique(actual),
    success: stage !== "freeze" && !actual.length,
    findings,
    session,
    edits,
    approved,
    solo,
    behavior,
    limits: auth.limits,
  };
}
export type Decision = ReturnType<typeof decide>;
export function bundle(s: State, ctx: Context, decision: Decision) {
  const c = changeById(s, ctx.execution.binding.change);
  requireThat(decision.execution === ctx.execution.id, "wrong-decision");
  return structuredClone({
    version: 1,
    identity: ctx.execution,
    producers: ctx.records,
    spec: c.spec,
    intent: c.intent,
    history: c.sessions,
    soloConsents: c.soloConsents,
    analysis: ctx.analysis,
    evidence: ctx.extra,
    decision,
    reviews: ctx.reviews.map((r) => ({ id: r.id, actor: r.user.id, state: r.state, head: r.commit_id })),
    draw: c.draw,
    rounds: c.rounds,
    costs: c.costs,
    frozen: c.frozen,
    defects: c.defects,
    holds: s.holds.filter((h) => decision.classes.includes(h.class)),
    controlIds: s.controls.filter((control) => control.host === c.id).map((control) => control.id),
    audits: s.audits.filter((a) => a.change === c.id),
    check: ctx.verification,
    epoch: s.epoch,
    generation: s.generation,
    inventory: s.policy.risk.inventory.version,
    release: c.released,
    releaseReview: c.releaseReview,
    merge: c.merged,
  });
}
