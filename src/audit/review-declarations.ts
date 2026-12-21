import { readFileSync, realpathSync, statSync } from "node:fs";
import { z } from "zod";
import { digest, distinct, gitSha, hash, id, LineError, reason, requireThat } from "../core.js";
import { requireExternal } from "../evidence/profile.js";
import type { audit } from "./report.js";

const declarations = z
  .array(z.strictObject({ commit: gitSha, edit: hash, reviewer: id, reason }))
  .refine((rows) => distinct(rows.map((r) => r.commit + r.edit)));
export type ReviewDeclarations = z.infer<typeof declarations>;

export function loadReviewDeclarations(repo: string, file: string): ReviewDeclarations {
  const path = realpathSync.native(file);
  requireExternal(repo, path, "review-declarations-must-be-outside-repository");
  const stat = statSync(path);
  requireThat(stat.isFile() && stat.size <= 4 * 1024 * 1024, "invalid-review-declarations");
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  try {
    return declarations.parse(JSON.parse(text));
  } catch {
    throw new LineError("invalid-review-declarations");
  }
}

type Commit = ReturnType<typeof audit>["commits"][number];

// Match the scoped current window. An edit ID can recur after a restoration,
// so a declaration must also name the exact landing that introduced it.
export function matchDeclarations(commits: Commit[], rows: ReviewDeclarations) {
  const requested = new Map(rows.map((row) => [row.commit + row.edit, row]));
  const applied: (ReviewDeclarations[number] & {
    kind: string;
    path: string;
    test: string;
    line?: number;
  })[] = [];
  const byCommit = new Map<string, Set<string>>();
  for (const { commit, findings } of commits) {
    for (const f of findings) {
      if (
        (f.kind !== "test-deletion" && f.kind !== "assertion-removed") ||
        f.status !== "outstanding" ||
        f.severity !== "blocking"
      )
        continue;
      const row = requested.get(commit + f.id);
      if (!row) continue;
      const ids = byCommit.get(commit) ?? new Set<string>();
      ids.add(f.id);
      byCommit.set(commit, ids);
      applied.push({ ...row, kind: f.kind, path: f.path, test: f.output, line: f.line });
    }
  }
  const unmatched = rows.length - applied.length;
  return {
    byCommit,
    details: {
      digest: digest(rows),
      applied,
      unmatched,
      notice:
        "Review declarations · " +
        applied.length +
        (applied.length === 1 ? " intentional loss" : " intentional losses") +
        " omitted from priorities · " +
        unmatched +
        " unmatched. Audit totals and exit status stay unchanged.",
    },
  };
}

// Keep the before/after measurements as observed. A declared loss should
// contribute neither a concentration bonus nor a tie-breaking assertion.
export function priorityEvidence(c: Commit, declared?: Set<string>) {
  const outstanding = c.findings.filter(
    (f) => f.severity === "blocking" && f.status === "outstanding" && !declared?.has(f.id),
  );
  const concentrated = new Set(c.counts.concentrated);
  let assertionLoss = -c.counts.net.assertions;
  if (declared) {
    const remaining = new Map<string, number>();
    for (const f of c.findings) {
      if (declared.has(f.id)) {
        if (f.kind === "assertion-removed") assertionLoss--;
      } else if (f.kind === "test-deletion") {
        remaining.set(f.path, (remaining.get(f.path) ?? 0) + 1);
      }
    }
    for (const file of c.counts.files)
      if ((remaining.get(file.path) ?? 0) * 2 < file.before.tests) concentrated.delete(file.path);
  }
  return { outstanding, concentrated, assertionLoss: Math.max(0, assertionLoss) };
}
