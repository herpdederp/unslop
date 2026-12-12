import { classes, DAY, draw, nonce, requireThat, type Class } from "../core.js";
import {
  activeHolds,
  authors,
  booked,
  failAttempts,
  invalidation,
  pendingObligation,
  type Change,
  type Frozen,
  type Kind,
  type Obligation,
  type State,
  type Track,
} from "./state.js";
import { notifyGates } from "./governance.js";

function position(key: string, domain: string, count: number) {
  return 1 + Math.floor(draw(key, domain) * count);
}
function windowFor(key: string, tag: Class, at: number) {
  return {
    start: at,
    reserved: at + Math.floor(draw(key, "reserve/" + tag + "/" + at) * 21 * DAY),
    hosted: false,
  };
}
export function restart(s: State, tag: Class, reviewer: string, key: string, now: number) {
  const t = s.tracks[tag];
  requireThat(
    t && t.earned > 0 && s.policy.authority.reviewers.includes(reviewer) && !booked(s, reviewer, now),
    "reviewer-required",
  );
  t.activeSince = now;
  t.window = windowFor(key, tag, now);
  t.reviewer = reviewer;
  t.position = position(key, tag + "/review/" + now, 10);
  t.reviewCount = 0;
  t.lastReal = now;
  t.lastSample = now;
  t.lastExtra = now;
  t.scheduled = now;
}
export function obligated(
  s: State,
  tag: Class,
  kind: Kind,
  reviewer: string,
  at: number,
  options: Partial<Obligation> = {},
) {
  const o: Obligation = { id: nonce(), kind, class: tag, reviewer, created: at, remaining: 1, ...options };
  s.obligations.push(o);
  if (o.attempt) {
    const a = s.attempts.find((a) => a.id === o.attempt);
    requireThat(a, "missing-control-owner");
  }
  return o;
}
export function underCap(s: State, tag: Class) {
  return (
    s.obligations.some(
      (o) => o.class === tag && ["cap", "restoration"].includes(o.kind) && pendingObligation(s, o),
    ) || !!activeHolds(s, tag).length
  );
}
export function suspended(s: State, tag: Class, now: number) {
  const track = s.tracks[tag];
  return (
    !track ||
    underCap(s, tag) ||
    (!!track.reviewer && booked(s, track.reviewer, now)) ||
    (!!track.earned &&
      (!track.window ||
        !track.reviewer ||
        !track.activeSince ||
        !track.position ||
        !track.scheduled ||
        !s.policy.authority.reviewers.includes(track.reviewer)))
  );
}
export function suspend(s: State, tag: Class, cause: string, reviewer: string, at: number) {
  const prior = s.holds.find((h) => h.class === tag && h.cause === cause);
  if (prior) return prior;
  const hold = { id: nonce(), class: tag, cause, reviewer, at };
  s.holds.push(hold);
  failAttempts(s, [tag], cause, at);
  invalidation(s, [tag], cause, at);
  s.notices.push({
    at,
    reason: cause,
    recipients: [s.policy.owners.overdue, reviewer],
    reference: hold.id,
  });
  return hold;
}
export function cap(s: State, tag: Class, reviewer: string, key: string, at: number, reason: string) {
  if (s.obligations.some((o) => o.class === tag && o.kind === "cap" && pendingObligation(s, o))) return;
  const o = obligated(s, tag, "cap", reviewer, at, { waiting: true });
  o.remaining = position(key, o.id, s.policy.capReviews);
  invalidation(s, [tag], reason, at);
}
export function absence(s: State, reviewer: string, from: number, until: number, now: number) {
  requireThat(
    s.policy.authority.reviewers.includes(reviewer) &&
      from > now &&
      until > from &&
      !s.absences.some((a) => a.reviewer === reviewer && a.from < until && a.until > from) &&
      !s.audits.some((a) => a.reviewer === reviewer && !a.completed) &&
      !s.controls.some((c) => (s.delegations[c.id] ?? c.reviewer) === reviewer && !c.outcome),
    "outstanding-review",
  );
  s.absences.push({ reviewer, from, until });
}
function checkTrack(s: State, t: Track, tag: Class, key: string, now: number) {
  if (!t.earned) return;
  if (
    !t.reviewer ||
    !t.window ||
    !t.scheduled ||
    !t.lastReal ||
    !t.position ||
    !t.activeSince ||
    !s.policy.authority.reviewers.includes(t.reviewer)
  ) {
    suspend(
      s,
      tag,
      "missing-oversight-" + (t.activeSince ?? 0),
      t.reviewer ?? s.policy.owners.overdue,
      now,
    );
    return;
  }
  if (booked(s, t.reviewer, now) || underCap(s, tag)) return;
  const attempt = s.attempts.find((a) => a.class === tag && a.status === "open" && a.level === 1);
  if (now - t.lastReal >= 30 * DAY) {
    cap(s, tag, t.reviewer, key, now, "idle");
    return;
  }
  if (attempt) {
    let last = Math.max(t.lastExtra ?? attempt.at, t.lastSample ?? attempt.at);
    while (now - last >= 30 * DAY) {
      last += 30 * DAY;
      const o = obligated(s, tag, "extra", t.reviewer, last, { attempt: attempt.id, waiting: true });
      o.reserved = last + Math.floor(draw(key, o.id) * 7 * DAY);
      t.lastExtra = last;
    }
  } else {
    while (now >= t.window.start + 30 * DAY) {
      if (!t.window.hosted) {
        cap(s, tag, t.reviewer, key, now, "reserved-host-unavailable");
        break;
      }
      t.window = windowFor(key, tag, t.window.start + 30 * DAY);
    }
  }
  // Deadlines are checked on every tick. Avoid rewriting a complete ledger
  // snapshot just because the timer fired.
  if (now - t.scheduled >= DAY) t.scheduled = now;
}
export function tick(s: State, key: string, now: number) {
  notifyGates(s, now);
  for (const c of s.controls)
    if (!c.outcome && c.due <= now) suspend(s, c.class, "overdue-control-" + c.id, c.reviewer, now);
  for (const a of s.audits)
    if (!a.completed && a.due <= now) suspend(s, a.class, "overdue-audit-" + a.id, a.reviewer, now);
  for (const a of s.absences)
    if (a.from <= now) {
      for (const tag of classes) {
        const t = s.tracks[tag];
        const covering = s.attempts.some(
          (item) => item.class === tag && item.status === "open" && item.reviewer === a.reviewer,
        );
        if (!t || (t.reviewer !== a.reviewer && !covering)) continue;
        if (!a.started) invalidation(s, [tag], "planned-absence", a.from);
        if (!a.ended && a.until <= now) cap(s, tag, a.reviewer, key, now, "return-from-absence");
      }
      a.started = true;
      if (now >= a.until) a.ended = true;
    }
  for (const tag of classes) if (s.tracks[tag]) checkTrack(s, s.tracks[tag]!, tag, key, now);
}
function recurrent(s: State, t: Track, tag: Class, random: boolean, key: string, at: number) {
  if (!t.earned || !t.reviewer || !t.window || underCap(s, tag) || booked(s, t.reviewer, at)) return;
  let needed = false;
  if (random) {
    t.reviewCount++;
    needed = t.reviewCount === t.position;
    if (t.reviewCount === 10) {
      t.reviewCount = 0;
      t.position = position(key, tag + "/next/" + at + "/" + nonce(), 10);
    }
  }
  if (!t.window.hosted && at >= t.window.reserved) needed = true;
  if (needed) obligated(s, tag, "recurring", t.reviewer, at);
}
export function offerReview(
  s: State,
  c: Change,
  f: Frozen,
  mode: "review" | "audit",
  key: string,
  at: number,
) {
  const token = c.id + "/" + mode;
  if (s.offers.includes(token) || f.proposed !== "would-merge") return;
  s.offers.push(token);
  const random =
    mode === "audit" ? f.sample === "audit" : f.sample === "pre-merge" || f.sample === "pre-release";
  for (const tag of f.classes) {
    const t = s.tracks[tag];
    if (!t) continue;
    t.lastReal = at;
    if ((f.level === 2) !== (mode === "audit")) continue;
    const a = s.attempts.find(
      (item) => item.class === tag && item.status === "open" && item.kind === "graduation",
    );
    if (a && a.reviewer && !booked(s, a.reviewer, at)) {
      const index = a.members.findIndex((m) => m.change === c.id && m.execution === f.execution);
      if (index >= 0 && a.positions.includes(index + 1))
        obligated(s, tag, "attempt", a.reviewer, at, { attempt: a.id });
    } else if (t.earned && f.level > 0) recurrent(s, t, tag, random, key, at);
  }
  if (f.level === 0 && mode === "review" && !f.assigned && !f.limits.includes("solo-evidence"))
    for (const cohort of s.cohorts) {
      const tag = f.classes.find((t) => cohort.classes.includes(t) && !underCap(s, t));
      if (
        !tag ||
        authors(c).includes(cohort.reviewer) ||
        !s.policy.authority.reviewers.includes(cohort.reviewer) ||
        at < cohort.from ||
        at > cohort.until ||
        booked(s, cohort.reviewer, at) ||
        cohort.reviews.includes(c.id) ||
        cohort.reviews.length >= cohort.n * cohort.every ||
        s.attempts.some((a) => a.class === tag && a.status === "open")
      )
        continue;
      f.assigned = cohort.reviewer;
      cohort.reviews.push(c.id);
      if (cohort.positions.includes(cohort.reviews.length))
        obligated(s, tag, "cohort", cohort.reviewer, at, { cohort: cohort.id });
      break;
    }
  let taken = false;
  for (const o of s.obligations) {
    if (
      o.host ||
      o.assigned ||
      !f.classes.includes(o.class) ||
      booked(s, o.reviewer, at) ||
      !s.policy.authority.reviewers.includes(o.reviewer) ||
      authors(c).includes(o.reviewer) ||
      o.reviewer === s.policy.owners.controls ||
      o.created > at
    )
      continue;
    if ((o.kind === "cap" || o.kind === "restoration") && f.level !== 0) continue;
    if (o.kind === "attempt") {
      const attempt = s.attempts.find((a) => a.id === o.attempt);
      if (
        attempt?.status === "open" &&
        (!attempt.members.some((m) => m.execution === f.execution) || f.assigned !== o.reviewer)
      )
        continue;
    }
    if (
      o.kind === "cohort" &&
      (underCap(s, o.class) ||
        f.level !== 0 ||
        authors(c).includes(o.reviewer) ||
        (f.assigned && f.assigned !== o.reviewer) ||
        s.attempts.some((a) => a.class === o.class && a.status === "open"))
    )
      continue;
    if (o.reserved && at < o.reserved && !random) continue;
    if (o.remaining > 0) o.remaining--;
    if (o.remaining === 0 && !taken) {
      o.host = c.id;
      taken = true;
      if (mode === "review" && o.kind === "cohort") f.assigned = o.reviewer;
    }
  }
}
export function auditPlan(s: State, c: Change, at: number, additional: Class[] = []) {
  const tags = new Set([
    ...c.frozen.filter((f) => f.sample === "audit").flatMap((f) => f.classes),
    ...additional,
  ]);
  const eligible = s.policy.authority.reviewers.filter(
    (id) => id !== s.policy.owners.controls && !authors(c).includes(id) && !booked(s, id, at),
  );
  return [...tags].map((tag) => {
    const primary = s.tracks[tag]?.reviewer;
    return { class: tag, reviewer: eligible.find((id) => id === primary) ?? eligible[0] };
  });
}
export function assignAudit(
  s: State,
  c: Change,
  f: Frozen,
  at: number,
  plan = auditPlan(s, c, at, f.classes),
) {
  for (const { class: tag, reviewer } of plan) {
    if (s.audits.some((a) => a.change === c.id && a.class === tag)) continue;
    requireThat(reviewer, "no-auditor");
    s.audits.push({
      id: nonce(),
      change: c.id,
      execution: f.execution,
      class: tag,
      reviewer,
      at,
      due: at + 7 * DAY,
    });
  }
}
