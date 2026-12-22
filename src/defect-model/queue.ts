import { history, resolveHead, revisionWindow } from "../audit/history.js";
import { git } from "../source.js";
import { endpoints, patches, type Patch } from "./diff.js";
import { contributions, patternScores, profile } from "./roles.js";
import { operationProfile } from "./operations.js";
import { activity, editPriority } from "./review.js";

export const methods = ["patterns", "incomingPatterns", "scope", "mass", "shapes"] as const;
export type Method = (typeof methods)[number];

export function rankActivity(
  repo: string,
  head: string,
  after?: string,
  base?: string,
  method: "activity" | "priority" = "activity",
) {
  return queue(
    repo,
    head,
    after,
    (files) => {
      const p = operationProfile(files),
        values = activity(p),
        lines = files.reduce((s, f) => s + (f.binary || f.nonRegular ? 0 : f.added + f.removed), 0),
        priority = editPriority(p, lines);
      return {
        ...values,
        ...priority,
        score: method === "priority" ? priority.editPriority : values.activity,
        operationFiles: p.kinds,
        testNames: p.changes.testNames,
        addedPatterns: p.changes.added,
        removedPatterns: p.changes.removed,
        replacements: p.changes.replaced,
        lines,
        supported: p.size.primary > 0,
        clipped: p.clipped,
        files: files.length,
        skippedFiles: files.length - p.size.files,
      };
    },
    base,
  );
}

export function patternMetrics(files: Patch[], method: Method = "patterns") {
  const text = files.filter((f) => !f.binary && !f.nonRegular);
  const p = profile(text);
  const counts = contributions(p, "patterns", method === "incomingPatterns" ? 0 : 0.2);
  return {
    ...patternScores(p),
    contributions: counts,
    supported: !!p.fingerprint,
    addedPatterns: counts.reduce((n, c) => n + c.added, 0),
    removedPatterns: counts.reduce((n, c) => n + c.removed, 0),
    lines: text.reduce((n, f) => n + f.added + f.removed, 0),
    files: files.length,
    binaryFiles: files.filter((f) => f.binary).length,
    skippedFiles: files.length - text.length,
    clipped: p.clipped,
  };
}

export function single(repo: string, head: string) {
  const sha = resolveHead(repo, head);
  // Git --root also treats the shallow boundary as the initial commit.
  // Check the actual object before allowing a whole-tree diff.
  const header = git(repo, ["--no-lazy-fetch", "cat-file", "commit", sha]).toString().split("\n\n", 1)[0]!;
  const parent = /^parent ([a-f0-9]{40})$/m.exec(header)?.[1];
  if (parent) {
    const listed = git(repo, ["--no-lazy-fetch", "rev-list", "-1", "--parents", sha, "--"])
      .toString()
      .trim()
      .split(" ");
    if (listed[1] !== parent)
      throw new Error("First parent unavailable. Fetch the missing Git history before scoring.");
  }
  return { commit: sha, parent: parent ?? null };
}

// Score individual landings just as in the historical evaluation. A range
// is a queue of independent first-parent diffs, never a cumulative patch.
export function queue<T extends { score: number }>(
  repo: string,
  head: string,
  after: string | undefined,
  measure: (files: Patch[]) => T,
  base?: string,
) {
  function range(base: string) {
    const { tip, window } = revisionWindow(repo, head, base);
    if (tip === base) return [];
    return history(repo, tip, window).rows.map((r) => r.commit);
  }
  if (base !== undefined && after !== undefined) throw new Error("Choose either --base or --after");
  const diffs =
    base !== undefined
      ? [endpoints(repo, base, head)]
      : patches(repo, after === undefined ? [single(repo, head).commit] : range(after), "queue");
  const rows = [];
  for (const diff of diffs) {
    rows.push({
      commit: diff.commit,
      ...("base" in diff ? { base: diff.base } : {}),
      ...measure(diff.files),
    });
  }
  return rows.sort((a, b) => b.score - a.score || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0));
}

// The default queue needs no label set, fitted model, or BPE vocabulary.
export function rankPatterns(
  repo: string,
  head: string,
  after: string | undefined,
  method: "patterns" | "incomingPatterns",
  base?: string,
) {
  return queue(
    repo,
    head,
    after,
    (files) => {
      const metrics = patternMetrics(files, method);
      return { ...metrics, score: metrics[method] };
    },
    base,
  );
}
