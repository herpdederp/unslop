import { appendFileSync, lstatSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { digest, gitSha, hash, reason, requireThat } from "../core.js";
import type { Report } from "./check.js";
import { realPath } from "./worktree.js";

const finding = z.strictObject({
  event: z.literal("finding"),
  at: z.string(),
  id: hash,
  edit: hash,
  base: gitSha,
  path: z.string(),
  line: z.number().optional(),
  side: z.enum(["before", "after"]).optional(),
  kind: z.string(),
  severity: z.enum(["blocking", "info"]),
  declared: z.boolean(),
});
const verdict = z
  .strictObject({
    event: z.literal("judgment"),
    at: z.string(),
    id: hash,
    verdict: z.enum(["right", "wrong"]),
    outcome: z.enum(["fixed", "kept", "false-alarm"]).optional(),
    note: reason.optional(),
  })
  .refine((v) => v.outcome !== "fixed" || v.verdict === "right")
  .refine((v) => v.outcome !== "false-alarm" || v.verdict === "wrong");
const check = z.strictObject({
  event: z.literal("check"),
  at: z.string(),
  status: z.enum(["pass", "fail", "incomplete"]),
});
const stop = z.strictObject({
  event: z.literal("stop"),
  at: z.string(),
  session: hash.optional(),
  status: z.enum(["completed", "incomplete", "guarded"]),
  rules: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)),
  checks: z.enum(["project", "evidence", "unchanged", "unavailable"]),
});
const record = z.discriminatedUnion("event", [finding, verdict, stop, check]);
type Observation = z.infer<typeof finding>;

export function logPath(file: string, root?: string) {
  const path = join(realPath(dirname(resolve(file))), basename(file));
  if (root) {
    const rel = relative(root, path);
    requireThat(isAbsolute(rel) || rel.startsWith(".." + sep), "keep-log-outside-repo");
    // The realpath fallback can leave a Windows short name in either path.
    // Check the log directory and its ancestors by identity before opening it.
    // A volume that numbers no files reports zero, and an ancestor can refuse
    // the query. Neither identifies the checkout.
    const identity = (dir: string) => {
      try {
        const { dev, ino } = statSync(dir, { bigint: true });
        return dev && ino ? dev + ":" + ino : undefined;
      } catch {
        return undefined;
      }
    };
    const repo = identity(root);
    for (let dir = dirname(path), child = path; repo && dir !== child; child = dir, dir = dirname(dir))
      requireThat(identity(dir) !== repo, "keep-log-outside-repo");
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireThat(!stat || (stat.isFile() && stat.nlink === 1), "unsafe-log");
  return path;
}

function ledger(file: string, root?: string) {
  const path = logPath(file, root);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  const text = stat ? readFileSync(path, "utf8") : "";
  requireThat(!text || text.endsWith("\n"), "incomplete-log");
  const seen = new Map<string, Observation>(),
    judged = new Map<string, z.infer<typeof verdict>>();
  const checks = { pass: 0, fail: 0, incomplete: 0 };
  const stops: z.infer<typeof stop>[] = [];
  for (const line of text.split("\n").filter(Boolean)) {
    const entry = record.parse(JSON.parse(line));
    if (entry.event === "stop") stops.push(entry);
    else if (entry.event === "check") checks[entry.status]++;
    else if (entry.event === "finding") seen.set(entry.id, entry);
    else {
      requireThat(seen.has(entry.id) && !judged.has(entry.id), "invalid-judgment");
      judged.set(entry.id, entry);
    }
  }
  function append(row: z.infer<typeof record>) {
    appendFileSync(path, JSON.stringify(record.parse(row)) + "\n", { mode: 0o600 });
  }
  return { seen, judged, append, stops, checks };
}

// Findings are deduplicated per task. Stops deliberately are not. Each
// completed hook invocation is one opportunity to interrupt the user.
export function logStop(
  file: string,
  root: string,
  session: string | undefined,
  status: z.infer<typeof stop>["status"],
  checks: z.infer<typeof stop>["checks"],
  rules: string[],
) {
  ledger(file, root).append({
    event: "stop",
    at: new Date().toISOString(),
    session: session ? digest([root, session]) : undefined,
    status,
    checks,
    rules: status === "completed" ? [...new Set(rules)].sort() : [],
  });
}

export function observations(file: string) {
  const { stops } = ledger(file);
  const complete = stops.filter((s) => s.status === "completed");
  const interrupted = complete.filter((s) => s.rules.length);
  const sessions = (list: typeof stops) =>
    new Set(list.flatMap((s) => (s.session ? [s.session] : []))).size;
  const counts = (items: string[]) =>
    Object.fromEntries([...Map.groupBy(items, (s) => s)].map(([k, v]) => [k, v.length]));
  return {
    completed: complete.length,
    wouldBlock: interrupted.length,
    interruptionRate: complete.length ? interrupted.length / complete.length : null,
    sessions: sessions(complete),
    interruptedSessions: sessions(interrupted),
    withoutSession: complete.filter((s) => !s.session).length,
    incomplete: stops.filter((s) => s.status === "incomplete").length,
    guarded: stops.filter((s) => s.status === "guarded").length,
    checks: counts(complete.map((s) => s.checks)),
    rules: counts(complete.flatMap((s) => [...new Set(s.rules)])),
  };
}

// A repeat scan of the same edit on the same task counts once. Keep source,
// test titles, declaration reasons and absolute working directories out of the log.
export function logFindings(
  file: string,
  root: string,
  base: string,
  report: Report,
  task?: string,
  status?: z.infer<typeof check>["status"],
) {
  const { seen, judged, append } = ledger(file, root);
  if (judged.size >= 50) return { recorded: 0, judged: judged.size };
  // Keep the number of runs distinct from the deduplicated findings. Never
  // ask a reviewer to judge the tentative results of an incomplete scan.
  if (status) append({ event: "check", at: new Date().toISOString(), status });
  if (status === "incomplete") return { recorded: 0, judged: judged.size };
  let recorded = 0;
  for (const f of report.findings) {
    const id = digest({ root, base, task, edit: f.id });
    if (seen.has(id)) continue;
    const { path, line, side, kind, severity, declared } = f;
    append({
      event: "finding",
      at: new Date().toISOString(),
      id,
      edit: f.id,
      base,
      path,
      line,
      side,
      kind,
      severity,
      declared,
    });
    recorded++;
  }
  return { recorded, judged: judged.size };
}

export function review(
  file: string,
  decision?: { id: string; verdict: string; outcome?: string; note?: string },
) {
  const { seen, judged, append, checks } = ledger(file);
  if (decision) {
    const entry = verdict.parse({ event: "judgment", at: new Date().toISOString(), ...decision });
    requireThat(seen.has(entry.id) && !judged.has(entry.id), "unknown-or-judged-finding");
    append(entry);
    judged.set(entry.id, entry);
  }
  const right = [...judged.values()].filter((v) => v.verdict === "right").length;
  const byKind = Object.fromEntries(
    [...Map.groupBy(seen.values(), (f) => f.kind)].map(([kind, findings]) => {
      const decisions = findings.flatMap((f) => judged.get(f.id) ?? []);
      const correct = decisions.filter((v) => v.verdict === "right").length;
      return [
        kind,
        {
          pending: findings.length - decisions.length,
          judged: decisions.length,
          right: correct,
          wrong: decisions.length - correct,
          fixed: decisions.filter((v) => v.outcome === "fixed").length,
          kept: decisions.filter((v) => v.outcome === "kept").length,
          falseAlarms: decisions.filter((v) => v.outcome === "false-alarm").length,
          unspecified: decisions.filter((v) => !v.outcome).length,
        },
      ] as const;
    }),
  );
  return {
    judged: judged.size,
    right,
    wrong: judged.size - right,
    target: 50,
    checks,
    byKind,
    pending: [...seen.values()].filter((f) => !judged.has(f.id)),
  };
}
