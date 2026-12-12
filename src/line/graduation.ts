import { DAY, distinct, draw, nonce, requireThat, risks, unique, type Class, type Risk } from "../core.js";
import {
  activeHolds,
  authors,
  booked,
  changeById,
  gateFreeze,
  pendingObligation,
  priorAttempts,
  seal,
  type Attempt,
  type Change,
  type Cohort,
  type Frozen,
  type State,
} from "./state.js";
import { alpha, lowerBound, meetsFloor, target } from "./statistics.js";

export type CohortRegistration = Pick<
  Cohort,
  | "reviewer"
  | "classes"
  | "from"
  | "until"
  | "every"
  | "n"
  | "floor"
  | "uncertainty"
  | "retest"
  | "voids"
  | "placement"
>;
export function registerCohort(s: State, settings: CohortRegistration, key: string, now: number) {
  const prior = s.cohorts.filter((c) => c.reviewer === settings.reviewer);
  const { reviewer, classes, from, until, every, n, floor } = settings;
  requireThat(
    s.policy.authority.reviewers.includes(reviewer) &&
      reviewer !== s.policy.owners.controls &&
      classes.length &&
      distinct(classes) &&
      Number.isSafeInteger(n) &&
      n > 0 &&
      n <= 10000 &&
      Number.isInteger(every) &&
      every > 0 &&
      every <= 1000 &&
      floor > 0 &&
      floor < 1 &&
      now <= from &&
      until > from &&
      settings.voids === "replace" &&
      settings.placement === "random-per-block",
    "invalid-catch-registration",
  );
  requireThat(
    !prior.length
      ? !s.controls.some((c) => c.reviewer === reviewer)
      : prior.every((c) => c.retest === "spending" && c.until < now) && settings.retest === "spending",
    "catch-retest-closed",
  );
  const k = prior.length + 1;
  const id = nonce();
  const c: Cohort = {
    ...structuredClone(settings),
    id,
    k,
    alpha: settings.retest === "spending" ? alpha(k) : 0.05,
    reviews: [],
    controls: [],
    positions: Array.from(
      { length: n },
      (_, i) => i * every + 1 + Math.floor(draw(key, id + "/" + i) * every),
    ),
    policy: s.approved,
    registered: now,
  };
  s.cohorts.push(c);
  return c;
}
export function catchDecision(s: State, cohort: Cohort, now: number) {
  const observations = s.controls.filter(
    (control) =>
      cohort.controls.includes(control.id) &&
      control.reviewer === cohort.reviewer &&
      control.submission?.reviewer === cohort.reviewer &&
      control.at >= cohort.from &&
      control.at <= cohort.until &&
      control.submission &&
      control.submission.at <= Math.min(now, cohort.until) &&
      ["catch", "miss"].includes(control.outcome ?? "") &&
      s.obligations.some(
        (o) => o.id === control.obligation && o.kind === "cohort" && o.cohort === cohort.id,
      ),
  );
  const catches = observations.filter((o) => o.outcome === "catch").length,
    n = observations.length;
  const estimate =
    cohort.uncertainty === "point" ? catches / Math.max(n, 1) : lowerBound(catches, n, cohort.alpha);
  return {
    n,
    catches,
    estimate,
    required: cohort.n,
    every: cohort.every,
    passed: n === cohort.n && meetsFloor(estimate, cohort.floor),
  };
}
export function selectedPositions(n: number, count: number, key: string, id: string) {
  requireThat(count <= n, "control-density");
  return Array.from({ length: n }, (_, i) => ({ i: i + 1, weight: draw(key, id + "." + i) }))
    .sort((a, b) => a.weight - b.weight)
    .slice(0, count)
    .map((p) => p.i)
    .sort((a, b) => a - b);
}
export function startGraduation(s: State, tag: Class, reviewer: string, key: string, at: number) {
  const track = s.tracks[tag],
    cohort = s.cohorts.findLast((c) => c.reviewer === reviewer && c.classes.includes(tag));
  requireThat(
    s.phase === 4 &&
      !booked(s, reviewer, at) &&
      !gateFreeze(s) &&
      s.policy.history === "snapshot" &&
      track &&
      track.earned < 2 &&
      track.earned < risks[tag][1] &&
      !activeHolds(s, tag).length &&
      !s.obligations.some((o) => o.class === tag && pendingObligation(s, o)) &&
      !s.attempts.some((a) => a.class === tag && a.status === "open"),
    "graduation-closed",
  );
  requireThat(
    s.policy.authority.reviewers.includes(reviewer) && cohort && catchDecision(s, cohort, at).passed,
    "catch-rate-insufficient",
  );
  const level = track.earned as 0 | 1;
  if (level === 1) requireThat(track.reviewer === reviewer && track.window, "missing-oversight");
  const name = tag + "/L" + level,
    k = priorAttempts(s, name).length + 1;
  const size = target(level, k),
    id = nonce();
  const attempt: Attempt = {
    id,
    key: name,
    k,
    at,
    policy: s.approved,
    kind: "graduation",
    class: tag,
    level,
    reviewer,
    sample: level === 1 ? s.policy.sample : undefined,
    size,
    positions: selectedPositions(size.n, size.controls, key, id),
    members: [],
    eligible: [],
    controls: [],
    status: "open",
  };
  s.attempts.push(attempt);
  if (level === 1) {
    track.lastSample = at;
    track.lastExtra = at;
  }
  return attempt;
}
export function enrollDecision(s: State, c: Change, f: Frozen) {
  if (
    f.proposed !== "would-merge" ||
    !f.eligible ||
    f.history === "full" ||
    c.material ||
    c.frozen.some((p) => p !== f && p.proposed === "would-merge")
  )
    return;
  for (const a of s.attempts) {
    if (
      a.status !== "open" ||
      a.kind !== "graduation" ||
      !a.class ||
      !f.classes.includes(a.class) ||
      !a.reviewer ||
      (f.assigned && f.assigned !== a.reviewer) ||
      booked(s, a.reviewer, f.at) ||
      authors(c).includes(a.reviewer) ||
      f.at < a.at ||
      a.eligible.includes(c.id) ||
      a.members.length >= a.size.n ||
      a.policy !== f.binding.policy ||
      f.level !== a.level ||
      (a.level === 1 && s.policy.sample !== a.sample)
    )
      continue;
    const earlier = s.attempts.some(
      (prev) => prev.key === a.key && prev.id !== a.id && prev.eligible.includes(c.id),
    );
    if (earlier) continue;
    a.eligible.push(c.id);
    if (a.level === 1 && f.sample !== a.sample) continue;
    // First matching registration owns the review. A second class may
    // count this change only if it registered the same reviewer.
    f.assigned ??= a.reviewer;
    a.members.push({ change: c.id, execution: f.execution, at: f.at });
  }
}
export function progress(s: State, a: Attempt, at: number) {
  const controls = s.controls.filter((c) => a.controls.includes(c.id));
  const scheduled = controls.filter((c) =>
    s.obligations.some((o) => o.id === c.obligation && o.kind === "attempt" && o.attempt === a.id),
  );
  const caught = scheduled.filter((c) => c.outcome === "catch").length;
  const missed = controls.filter((c) => c.outcome === "miss").length;
  const backlog = s.obligations.some((o) => o.attempt === a.id && pendingObligation(s, o));
  let reviews = 0,
    mature = 0,
    wrong = 0;
  for (const m of a.members) {
    if (a.kind === "advisory") {
      if (!m.judgments?.length || m.judgments.some((j) => j.wrong === undefined)) continue;
      reviews++;
      if (m.judgments.some((j) => j.wrong)) wrong++;
      mature++;
      continue;
    }
    const c = changeById(s, m.change),
      f = c.frozen.find((p) => p.execution === m.execution);
    if (
      !f?.eligible ||
      !f.review?.independent ||
      f.review.by !== a.reviewer ||
      f.review.diff !== f.binding.diff ||
      f.invalid ||
      c.material ||
      c.abandoned ||
      c.defects.length
    )
      continue;
    reviews++;
    if (c.merged?.execution === m.execution && c.released !== undefined && at >= c.released + 14 * DAY)
      mature++;
  }
  return {
    id: a.id,
    k: a.k,
    n: a.size.n,
    status: a.status,
    eligible: a.eligible.length,
    enrolled: a.members.length,
    reviews,
    mature,
    wrong,
    pending: a.members.length - mature,
    caught,
    missed,
    backlog,
    ready:
      a.status === "open" &&
      mature === a.size.n &&
      wrong <= a.size.maxFailures &&
      caught === a.size.controls &&
      !missed &&
      !backlog,
  };
}
export function registerCalibration(s: State, rule: string, risk: Risk, at: number) {
  const key = "advisory/" + rule + "/" + risk;
  const prior = priorAttempts(s, key);
  requireThat(
    !prior.some((a) => a.status === "open") && s.phase >= 2 && !gateFreeze(s),
    "calibration-closed",
  );
  const k = prior.length + 1;
  const a: Attempt = {
    id: nonce(),
    key,
    k,
    at,
    kind: "advisory",
    policy: s.approved,
    rule,
    risk,
    positions: [],
    size: target("advisory", k),
    members: [],
    eligible: [],
    controls: [],
    status: "open",
  };
  s.attempts.push(a);
  return a;
}
export function flag(
  s: State,
  c: Change,
  execution: string,
  rule: string,
  risk: Risk,
  findings: string[],
  at: number,
) {
  const a = s.attempts.find(
    (a) => a.kind === "advisory" && a.rule === rule && a.risk === risk && a.status === "open",
  );
  if (
    !a ||
    !findings.length ||
    s.attempts.some((prev) => prev.id !== a.id && prev.key === a.key && prev.eligible.includes(c.id))
  )
    return;
  let member = a.members.find((m) => m.change === c.id);
  if (!member) {
    if (a.members.length >= a.size.n) return;
    a.eligible.push(c.id);
    member = { change: c.id, execution, at, judgments: [] };
    a.members.push(member);
  }
  for (const id of unique(findings))
    if (!member.judgments!.some((j) => j.id === id)) member.judgments!.push({ id });
}
export function judge(
  s: State,
  attempt: string,
  change: string,
  finding: string,
  by: string,
  wrong: boolean,
  now: number,
) {
  const c = changeById(s, change);
  const a = s.attempts.find((v) => v.id === attempt && v.status === "open" && v.kind === "advisory");
  const j = a?.members.find((m) => m.change === change)?.judgments?.find((j) => j.id === finding);
  requireThat(
    a &&
      j &&
      j.wrong === undefined &&
      s.policy.authority.reviewers.includes(by) &&
      ![c.author, c.sponsor].includes(by),
    "independent-judgment",
  );
  j.wrong = wrong;
  j.by = by;
  if (a.members.filter((m) => m.judgments?.some((j) => j.wrong)).length > a.size.maxFailures)
    seal(a, "failed", "false-alarms", now);
}
export function finish(s: State, a: Attempt, by: string, evidence: string, now: number, abandon = false) {
  requireThat(
    a.status === "open" && by === s.policy.authority.maintainer && evidence.trim(),
    "signoff-required",
  );
  if (abandon) {
    seal(a, "incomplete", evidence, now);
    return;
  }
  requireThat(
    a.policy === s.approved && !gateFreeze(s) && progress(s, a, now).ready,
    "insufficient-evidence",
  );
  if (a.kind === "graduation") {
    const track = s.tracks[a.class!];
    requireThat(
      s.phase === 4 &&
        a.reviewer &&
        !booked(s, a.reviewer, now) &&
        s.policy.history === "snapshot" &&
        track &&
        track.earned === a.level &&
        track.earned < risks[a.class!][1] &&
        !activeHolds(s, a.class!).length &&
        !s.obligations.some((o) => o.class === a.class && pendingObligation(s, o)) &&
        !s.audits.some((t) => t.class === a.class && !t.completed && now >= t.due),
      "graduation-held",
    );
  }
  a.by = by;
  a.evidence = evidence;
  seal(a, "passed", "human-signoff", now);
}
