import { checkEvidence, protectGlobs, type Report } from "../evidence/check.js";
import type { AttributionMap } from "./attribution.js";
import { calibrate } from "./calibration.js";
import { compareFactories, workCategory } from "./factories.js";
import { history, iso, landings, type Window } from "./history.js";

export type AuditFinding = Pick<
  Report["findings"][number],
  "id" | "kind" | "severity" | "path" | "line" | "side" | "output" | "instruction"
> & {
  status: "outstanding" | "resolved" | "event" | "unknown";
  resolvedBy?: string;
  currentPath?: string;
};
type Open = { signal: string; finding: AuditFinding };
type Baseline = { path: string; before?: string; open: Open[] };
const events = new Set(["file-moved", "test-moved", "test-renamed"]);

// Re-run the same evidence predicate against the introducing parent's file.
// Match occurrences as a multiset, and never infer a fix just from a later touch.
function revisit(baseline: Baseline, after: string | undefined, commit: string, protect: string[]) {
  const counts = new Map<string, number>();
  if (baseline.before !== after && baseline.open.length) {
    const changes = [{ path: baseline.path, before: baseline.before, after }];
    for (const { signal } of checkEvidence(changes, [], false, protect).findings)
      counts.set(signal, (counts.get(signal) ?? 0) + 1);
  }
  baseline.open = baseline.open.filter(({ signal, finding }) => {
    const count = counts.get(signal) ?? 0;
    if (count) {
      counts.set(signal, count - 1);
      return true;
    }
    finding.status = "resolved";
    finding.resolvedBy = commit;
    return false;
  });
}

function totals() {
  return { introduced: 0, outstanding: 0, resolved: 0, event: 0, unknown: 0 };
}
function summarize(commits: { paths: number; skipped: unknown[]; findings: AuditFinding[] }[]) {
  const all = totals(),
    blocking = totals(),
    info = totals();
  const kinds = new Map<string, ReturnType<typeof totals>>();
  let blocked = 0,
    informationalOnly = 0,
    paths = 0,
    skipped = 0;
  for (const c of commits) {
    paths += c.paths;
    skipped += c.skipped.length;
    if (c.findings.some((f) => f.severity === "blocking")) blocked++;
    else if (c.findings.length) informationalOnly++;
    for (const f of c.findings) {
      const bucket = kinds.get(f.kind) ?? totals();
      kinds.set(f.kind, bucket);
      for (const t of [all, bucket, f.severity === "blocking" ? blocking : info]) {
        t.introduced++;
        t[f.status]++;
      }
    }
  }
  return {
    commits: commits.length,
    paths,
    skipped,
    blocked,
    informationalOnly,
    noFindings: commits.length - blocked - informationalOnly,
    all,
    blocking,
    info,
    byKind: Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function audit(
  repo: string,
  head: string,
  window: Window,
  protect: string[] = [],
  factories?: { attribution: AttributionMap; split?: number },
) {
  protectGlobs.parse(protect);
  const { tip, rows } = history(repo, head, window, factories?.attribution);
  const last = new Map<string, string>();
  for (const row of rows) for (const { path } of row.files) last.set(path, row.commit);
  // Only retain the original text for open signals on paths touched again.
  const pending = new Map<string, Baseline[]>();
  const commits = [];
  for (const { changes, ...row } of landings(repo, rows)) {
    const { commit } = row;
    const findings: AuditFinding[] = [];
    const opened = new Map<string, Open[]>();
    const moves = new Map<string, string>();
    for (const item of checkEvidence(changes, [], false, protect).findings) {
      const { id, kind, path, line, side, output, severity, instruction, signal } = item;
      if (kind === "file-moved") moves.set(output, path);
      // A renamed or relocated test has lost its original scope. Do not
      // mistake a change in identity for evidence that a check was restored.
      if (item.movedFrom) {
        const { path: from, scope } = item.movedFrom;
        for (const base of pending.get(from) ?? []) {
          base.open = base.open.filter(({ finding }) => {
            if (finding.output !== scope) return true;
            finding.status = "unknown";
            return false;
          });
        }
      }
      const finding: AuditFinding = {
        id,
        kind,
        path,
        line,
        side,
        output,
        severity,
        instruction,
        status: events.has(kind) ? "event" : "outstanding",
      };
      findings.push(finding);
      if (finding.status === "outstanding" && last.get(path) !== commit) {
        const list = opened.get(path) ?? [];
        list.push({ finding, signal });
        opened.set(path, list);
      }
    }
    for (const { path } of row.skipped) {
      for (const { open } of pending.get(path) ?? [])
        for (const { finding } of open) finding.status = "unknown";
      pending.delete(path);
    }
    const transfers = new Map<string, Baseline[]>();
    for (const { path, before, after } of changes) {
      const prior = pending.get(path) ?? [];
      const destination = moves.get(path);
      for (const base of prior) {
        if (destination) {
          // Follow only unambiguous, identical source files. A protected
          // path has its own significance even if its contents move away.
          const portable = base.open.filter(({ finding }) => finding.kind !== "protected");
          base.open = base.open.filter(({ finding }) => finding.kind === "protected");
          for (const { finding } of portable) finding.currentPath = destination;
          if (portable.length && last.get(destination) !== commit) {
            const list = transfers.get(destination) ?? [];
            list.push({ ...base, open: portable });
            transfers.set(destination, list);
          }
        }
        revisit(base, after, commit, protect);
      }
      const keep = prior.filter((b) => b.open.length);
      const open = opened.get(path);
      if (open) keep.push({ path, before, open });
      if (keep.length && last.get(path) !== commit) pending.set(path, keep);
      else pending.delete(path);
    }
    for (const [path, bases] of transfers) pending.set(path, [...(pending.get(path) ?? []), ...bases]);
    const work = factories && !row.skipped.length && changes.length ? workCategory(changes) : undefined;
    commits.push({ ...row, findings, ...(work && { work, calibration: calibrate(changes, findings) }) });
  }
  return {
    version: 1,
    head: tip,
    from: iso(window.from),
    to: iso(window.to),
    firstParent: true,
    summary: summarize(commits),
    ...(factories && {
      factories: compareFactories(commits, window, protect, factories.split, factories.attribution.markers),
    }),
    commits,
  };
}
export type AuditReport = ReturnType<typeof audit>;
