import {
  classes,
  digest,
  draw,
  id,
  nonce,
  requireThat,
  type Class,
  type History,
  type Level,
  type Phase,
  type Risk,
} from "../core.js";
import type { Policy, Spec } from "../policy.js";
import type { Binding } from "../records/contract.js";
import type { target } from "./statistics.js";

export type SessionRecord = {
  id: string;
  base: string;
  change: string;
  history: History;
  inputs: string;
  spec: string;
  epoch: number;
  policy?: string;
  at: number;
  head?: string;
  tree?: string;
  output?: string;
  pull?: number;
};
export type DecisionKind = "would-merge" | "blocked" | "awaiting-evidence";
export type Frozen = {
  execution: string;
  at: number;
  binding: Binding;
  classes: Class[];
  risk: Risk;
  level: Level;
  proposed: DecisionKind;
  limits: string[];
  eligible: boolean;
  sample: "none" | "pre-merge" | "pre-release" | "audit";
  history?: History;
  result: string;
  assigned?: string;
  review?: { by: string; at: number; diff: string; independent: boolean; packet?: string; solo?: boolean };
  invalid?: string;
};
export type Expense = {
  at: number;
  tokens: number;
  minutes: number;
  human: number;
  model: string;
  prompt: string;
  step: string;
  bounced: boolean;
};
export type Defect = {
  kind: "escape" | "intervention" | "revert" | "bad-deletion" | "shortcut";
  at: number;
  reason: string;
  by: string;
  classes: Class[];
  source: string;
  regression?: string;
};
export type Change = {
  id: string;
  spec: Spec;
  author: string;
  sponsor: string;
  agent: boolean;
  intent: { hash: string; by: string; at: number; epoch: number };
  created: number;
  draw: number;
  rounds: number;
  costs: Expense[];
  sessions: SessionRecord[];
  holds: string[];
  failures: { binding: Binding; tests: string[]; id: string }[];
  frozen: Frozen[];
  defects: Defect[];
  pulls: number[];
  advice: string[];
  merged?: { sha: string; at: number; execution: string };
  released?: number;
  abandoned?: number;
  sampled?: Frozen["sample"];
  soloConsents?: {
    execution: string;
    by: string;
    edit: string;
    packet: string;
    unavailability: string;
    at: number;
  }[];
  recheck?: string;
  releaseReview?: { by: string; at: number; packet: string };
  pending?: string;
  previous?: string;
  repair?: string;
  material: boolean;
  takeover?: { by: string; reason: string; at: number };
};
export type GateRequest = {
  change: string;
  authors: string[];
  sponsor: string;
  binding: Binding;
  packet: string;
  submitted: number;
  state: "open" | "withdrawn" | "rejected" | "landed";
  next?: Policy;
  reviewer?: string;
  review?: string;
  escalated?: number;
};
export type Objection = {
  id: string;
  change: string;
  by: string;
  diff: string;
  at: number;
  resolution?: { by: string; reason: string; diff: string };
};
export type Track = {
  earned: Level;
  generation: number;
  reviewer?: string;
  activeSince?: number;
  window?: Window;
  lastReal?: number;
  lastSample?: number;
  lastExtra?: number;
  scheduled?: number;
  reviewCount: number;
  position?: number;
};
export type Window = { start: number; reserved: number; hosted: boolean };
export type AttemptStatus = "open" | "failed" | "incomplete" | "passed";
export type Attempt = {
  id: string;
  key: string;
  k: number;
  at: number;
  policy: string;
  kind: "graduation" | "advisory";
  class?: Class;
  level?: 0 | 1;
  rule?: string;
  risk?: Risk;
  reviewer?: string;
  sample?: "pre-merge" | "pre-release";
  size: ReturnType<typeof target>;
  positions: number[];
  members: Member[];
  eligible: string[];
  controls: string[];
  status: AttemptStatus;
  reason?: string;
  closed?: number;
  by?: string;
  evidence?: string;
};
export type Member = {
  change: string;
  execution: string;
  at: number;
  judgments?: { id: string; wrong?: boolean; by?: string }[];
};
export type Seed = {
  id: string;
  class: Class;
  reviewer: string;
  source: "escape" | "mutant";
  fault: string;
  key: string;
  host: string;
  tree: string;
  variant: string;
  proof: string;
  registered: number;
  commitment: string;
};
export type Kind = "attempt" | "cohort" | "recurring" | "extra" | "cap" | "restoration";
export type Obligation = {
  id: string;
  kind: Kind;
  class: Class;
  reviewer: string;
  created: number;
  remaining: number;
  reserved?: number;
  attempt?: string;
  cohort?: string;
  causes?: string[];
  assigned?: string;
  waiting?: boolean;
  host?: string;
};
export type Control = {
  id: string;
  seed: string;
  obligation: string;
  host: string;
  execution: string;
  class: Class;
  reviewer: string;
  at: number;
  due: number;
  commitment: string;
  mode: "audit" | "review";
  forced: boolean;
  submission?: {
    at: number;
    choice: "approve" | "fix" | "reject";
    reason: string;
    reviewer: string;
    digest: string;
  };
  outcome?: "catch" | "miss" | "void";
  reproduction?: string;
};
export type Audit = {
  id: string;
  change: string;
  execution: string;
  class: Class;
  reviewer: string;
  at: number;
  due: number;
  completed?: number;
};
export type Hold = {
  id: string;
  class: Class;
  cause: string;
  reviewer: string;
  at: number;
  remediation?: { reason: string; at: number };
  fresh?: string;
  replacement?: string;
  clearance?: { by: string; reason: string; at: number; id: string };
};
export type Absence = { reviewer: string; from: number; until: number; started?: boolean; ended?: boolean };
export type Cohort = {
  id: string;
  reviewer: string;
  classes: Class[];
  from: number;
  until: number;
  every: number;
  n: number;
  floor: number;
  uncertainty: "exact" | "point";
  alpha: number;
  retest: "none" | "spending";
  k: number;
  voids: "replace";
  placement: "random-per-block";
  reviews: string[];
  positions: number[];
  controls: string[];
  policy: string;
  registered: number;
};
export type Pause = "emergency" | "policy-drift" | "landing-mismatch" | "schedule";
export type Incident = {
  id: string;
  source: string;
  repair?: string;
  check?: string;
  approver?: string;
  sweep?: string;
  queue: Record<string, { tree: string; passed: boolean }>;
  closed?: number;
};
export type State = {
  policy: Policy;
  approved: string;
  enrolled?: { by: string; at: number };
  phase: Phase;
  epoch: number;
  generation: number;
  gates: Record<string, GateRequest>;
  objections: Objection[];
  recoveries: string[];
  pauses: Pause[];
  tracks: Partial<Record<Class, Track>>;
  changes: Record<string, Change>;
  attempts: Attempt[];
  cohorts: Cohort[];
  seeds: Seed[];
  obligations: Obligation[];
  controls: Control[];
  audits: Audit[];
  holds: Hold[];
  absences: Absence[];
  incidents: Incident[];
  notices: { at: number; reason: string; recipients: string[]; reference: string }[];
  invalidations: { at: number; reason: string; classes: Class[] }[];
  decoys: Partial<Record<Class, { at: number; version: string; pass: boolean; streak: number }>>;
  blockedInventory: boolean;
  inventoryIncident?: { at: number; inventory: string };
  calibrated: string[];
  replays: { ref: string; policy: string; enabled: string[]; original: string[]; by: string; at: number }[];
  delegations: Record<string, string>;
  offers: string[];
};
export function initialize(policy: Policy): State {
  return {
    policy: structuredClone(policy),
    approved: digest(policy),
    phase: 0,
    epoch: 0,
    generation: 0,
    gates: {},
    objections: [],
    recoveries: [],
    pauses: [],
    tracks: Object.fromEntries(classes.map((c) => [c, { earned: 0, generation: 0, reviewCount: 0 }])),
    changes: {},
    attempts: [],
    cohorts: [],
    seeds: [],
    obligations: [],
    controls: [],
    audits: [],
    holds: [],
    absences: [],
    incidents: [],
    notices: [],
    invalidations: [],
    decoys: {},
    blockedInventory: false,
    calibrated: [],
    replays: [],
    delegations: {},
    offers: [],
  };
}
export function humans(s: State) {
  return [s.policy.authority.maintainer, ...s.policy.authority.reviewers];
}
export function authors(c: Change) {
  return [...new Set([c.author, c.sponsor, ...(c.takeover ? [c.takeover.by] : [])])];
}
export function changeById(s: State, change: string) {
  const c = s.changes[id.parse(change)];
  requireThat(c, "unknown-change", 404);
  return c;
}
export function registerChange(
  s: State,
  who: string,
  request: { spec: Spec; author: string; agent: boolean; sponsor: string; repair?: string },
  key: string,
  at: number,
) {
  requireThat(humans(s).includes(who) && humans(s).includes(request.sponsor), "intent-authority");
  requireThat(
    !request.spec.standing || s.policy.standing.includes(digest(request.spec)),
    "unapproved-standing-spec",
  );
  requireThat(
    !request.repair || s.incidents.some((i) => !i.closed && i.id === request.repair),
    "unknown-incident",
  );
  const change = "C-" + nonce();
  const c: Change = {
    ...structuredClone(request),
    id: change,
    created: at,
    intent: { by: who, at, hash: digest(request.spec), epoch: s.epoch },
    draw: draw(key, "change/" + change),
    rounds: 0,
    sessions: [],
    costs: [],
    holds: [],
    failures: [],
    frozen: [],
    defects: [],
    pulls: [],
    advice: [],
    material: false,
  };
  s.changes[change] = c;
  return c;
}
export function invalidation(s: State, targets: Class[], reason: string, at: number) {
  s.generation++;
  for (const tag of targets) if (s.tracks[tag]) s.tracks[tag]!.generation++;
  s.invalidations.push({ at, classes: [...targets], reason });
}
export function invalidateAll(s: State, reason: string, at: number) {
  s.epoch++;
  for (const g of Object.values(s.gates))
    if (g.state === "open") {
      delete g.reviewer;
      delete g.review;
    }
  invalidation(s, classes, reason, at);
}
export function seal(a: Attempt, status: Exclude<AttemptStatus, "open">, reason: string, at: number) {
  if (a.status !== "open") return;
  a.status = status;
  a.reason = reason;
  a.closed = at;
}
export function failAttempts(s: State, affected: Class[], reason: string, at: number) {
  for (const a of s.attempts) if (a.class && affected.includes(a.class)) seal(a, "failed", reason, at);
}
export function demote(s: State, affected: Class[], reason: string, at: number) {
  failAttempts(s, affected, reason, at);
  for (const tag of affected) {
    const track = s.tracks[tag];
    if (track) {
      track.earned = 0;
      delete track.window;
      delete track.activeSince;
    }
  }
  invalidation(s, affected, reason, at);
}
export function pendingControls(s: State, change: string) {
  return s.controls.filter((c) => c.host === change && !c.outcome);
}
export function currentDecision(c: Change) {
  return c.frozen.findLast((f) => f.execution === (c.merged?.execution ?? c.pending));
}
export function activeHolds(s: State, tag: Class) {
  return s.holds.filter((h) => h.class === tag && !h.clearance);
}
export function priorAttempts(s: State, key: string) {
  return s.attempts.filter((a) => a.key === key);
}
export function materialChange(s: State, reason: string, at: number, affected: Class[] = classes) {
  for (const a of s.attempts) if (!a.class || affected.includes(a.class)) seal(a, "incomplete", reason, at);
  invalidation(s, affected, reason, at);
}
export function booked(s: State, reviewer: string, at: number) {
  return s.absences.some((a) => a.reviewer === reviewer && at >= a.from && at < a.until);
}
export function pendingObligation(s: State, o: Obligation) {
  return !o.assigned || !s.controls.find((c) => c.id === o.assigned)?.outcome;
}
export function gateFreeze(s: State) {
  return (
    !s.enrolled ||
    s.pauses.length > 0 ||
    s.approved !== digest(s.policy) ||
    Object.values(s.gates).some((g) => g.state === "open" && !g.reviewer)
  );
}
