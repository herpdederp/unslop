import { classes, digest, nonce, requireThat, type Tree } from "../core.js";
import {
  changeById,
  currentDecision,
  demote,
  failAttempts,
  humans,
  invalidation,
  type Change,
  type Defect,
  type Incident,
  type State,
} from "./state.js";

export function recordDefect(
  s: State,
  c: Change,
  event: {
    kind: "defect" | "shortcut" | "bad-deletion" | "revert";
    by: string;
    reason: string;
    source: string;
  },
  at: number,
) {
  const previous = c.defects.find((d) => d.source === event.source);
  if (previous) return previous;
  const f = currentDecision(c);
  requireThat(
    f &&
      f.proposed === "would-merge" &&
      event.reason.trim() &&
      (humans(s).includes(event.by) || event.by === s.policy.owners.defects),
    "no-real-decision",
  );
  const kind =
    event.kind === "shortcut" && c.merged
      ? "shortcut"
      : event.kind === "revert"
        ? "revert"
        : event.kind === "bad-deletion"
          ? "bad-deletion"
          : c.released !== undefined
            ? "escape"
            : "intervention";
  const d: Defect = { ...event, kind, at, classes: [...f.classes] };
  c.defects.push(d);
  c.material = true;
  f.invalid = kind;
  failAttempts(s, d.classes, kind, at);
  if (["shortcut", "bad-deletion", "escape"].includes(kind)) {
    demote(s, d.classes, kind, at);
    s.notices.push({
      at,
      reason: "permanent regression coverage required",
      recipients: [s.policy.owners.defects],
      reference: event.source,
    });
  }
  if (kind === "shortcut") {
    if (!s.incidents.some((i) => i.source === c.id && !i.closed)) {
      s.incidents.push({ id: nonce(), source: c.id, queue: {} });
      invalidation(s, classes, "merged-shortcut", at);
    }
  }
  return d;
}
export function registerRepair(s: State, incident: Incident, repair: string, gate: string, check: string) {
  const c = changeById(s, repair),
    approval = s.gates[gate];
  const rule = s.policy.regressions.find((r) => r.id === check);
  requireThat(
    !incident.closed &&
      c.repair === incident.id &&
      c.merged &&
      currentDecision(c)?.review &&
      approval?.state === "landed" &&
      approval.reviewer &&
      rule &&
      approval.next?.regressions.some((r) => r.id === check && digest(r) === digest(rule)) &&
      ![c.author, c.sponsor].includes(approval.reviewer),
    "reviewed-repair-required",
  );
  incident.repair = repair;
  incident.check = check;
  incident.approver = approval.reviewer;
  for (const defect of changeById(s, incident.source).defects)
    if (defect.kind === "shortcut") defect.regression = rule.id;
}
export type Scan = { tree: string; files: Tree };
export type Queued = Scan & { execution: string; base: string };
export function sweep(
  s: State,
  incident: Incident,
  base: Scan & { commit: string },
  queue: Record<string, Queued>,
  detect: (files: Tree) => string[],
  owner: (path: string) => string,
  now: number,
  excluded: ReadonlySet<string> = new Set(),
) {
  requireThat(
    !incident.closed && incident.repair && incident.check && incident.approver,
    "unapproved-regression",
  );
  const findings = detect(base.files);
  const known = new Set(s.incidents.filter((i) => !i.closed).map((i) => i.source));
  for (const path of findings) {
    const c = changeById(s, owner(path));
    requireThat(c.merged, "unattributed-copy");
    if (known.has(c.id)) continue;
    known.add(c.id);
    recordDefect(
      s,
      c,
      {
        kind: "shortcut",
        by: s.policy.owners.defects,
        reason: "merged copy at " + path,
        source: digest(["copy", incident.id, path, c.id]),
      },
      now,
    );
  }
  if (findings.length) {
    delete incident.sweep;
    return { findings, queue: {} };
  }
  incident.sweep = base.tree;
  const pending = Object.values(s.changes).filter(
    (c) => !c.merged && !c.abandoned && c.pending && !excluded.has(c.id),
  );
  for (const c of pending) {
    const candidate = queue[c.id];
    requireThat(
      candidate && candidate.base === base.commit && candidate.execution === c.pending,
      "incomplete-queue-sweep",
    );
    const passed = !detect(candidate.files).length;
    incident.queue[c.id] = { tree: candidate.tree, passed };
  }
  incident.closed = now;
  invalidation(s, classes, "regression-sweep", now);
  return { findings, queue: incident.queue };
}
export function checkRepairQueue(s: State, c: Change, tree: string) {
  if (s.incidents.some((i) => i.queue[c.id]?.tree === tree && !i.queue[c.id]?.passed)) return false;
  const open = s.incidents.filter((i) => !i.closed);
  return !open.length || open.some((i) => i.id === c.repair);
}
