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
const verdict = z.strictObject({
  event: z.literal("judgment"),
  at: z.string(),
  id: hash,
  verdict: z.enum(["right", "wrong"]),
  note: reason.optional(),
});
const record = z.discriminatedUnion("event", [finding, verdict]);
type Observation = z.infer<typeof finding>;

function ledger(file: string, root?: string) {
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
  const text = stat ? readFileSync(path, "utf8") : "";
  requireThat(!text || text.endsWith("\n"), "incomplete-log");
  const seen = new Map<string, Observation>(),
    judged = new Map<string, "right" | "wrong">();
  for (const line of text.split("\n").filter(Boolean)) {
    const entry = record.parse(JSON.parse(line));
    if (entry.event === "finding") seen.set(entry.id, entry);
    else {
      requireThat(seen.has(entry.id) && !judged.has(entry.id), "invalid-judgment");
      judged.set(entry.id, entry.verdict);
    }
  }
  function append(row: z.infer<typeof record>) {
    appendFileSync(path, JSON.stringify(record.parse(row)) + "\n", { mode: 0o600 });
  }
  return { seen, judged, append };
}

// A repeat scan of the same edit on the same task counts once. Keep source,
// test titles, declaration reasons and absolute working directories out of the log.
export function logFindings(file: string, root: string, base: string, report: Report, task?: string) {
  const { seen, judged, append } = ledger(file, root);
  if (judged.size >= 50) return { recorded: 0, judged: judged.size };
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

export function review(file: string, decision?: { id: string; verdict: string; note?: string }) {
  const { seen, judged, append } = ledger(file);
  if (decision) {
    const entry = verdict.parse({ event: "judgment", at: new Date().toISOString(), ...decision });
    requireThat(seen.has(entry.id) && !judged.has(entry.id), "unknown-or-judged-finding");
    append(entry);
    judged.set(entry.id, entry.verdict);
  }
  const right = [...judged.values()].filter((v) => v === "right").length;
  return {
    judged: judged.size,
    right,
    wrong: judged.size - right,
    target: 50,
    pending: [...seen.values()].filter((f) => !judged.has(f.id)),
  };
}
