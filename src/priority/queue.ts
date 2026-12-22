import { readFileSync } from "node:fs";
import { gitSha } from "../core.js";
import { git } from "../source.js";
import { endpoints, patches } from "../defect-model/diff.js";
import { one, range } from "../defect-model/rank-context.js";
import { reviewTokens } from "./tokenizer.js";
import { byEffort, scorer, setupLines } from "./scorer.js";

// Subject and body come from the original immutable commit. Never consult
// a mutable PR description, a later edit or an author profile.
function* messages(repo: string, commits: string[]) {
  for (let start = 0; start < commits.length; start += 64) {
    const batch = commits.slice(start, start + 64).map((h) => gitSha.parse(h));
    const fields = git(
      repo,
      [
        "--no-lazy-fetch",
        "log",
        "--no-walk=unsorted",
        "--stdin",
        "--no-notes",
        "--no-show-signature",
        "--encoding=UTF-8",
        "--format=%H%x00%s%x00%B",
        "-z",
        "--",
      ],
      Buffer.from(batch.join("\n") + "\n"),
    )
      .toString()
      .split("\0");
    if (fields.pop() !== "" || fields.length !== batch.length * 3)
      throw new Error("Invalid Git message batch");
    for (const [i, commit] of batch.entries()) {
      if (fields[i * 3] !== commit) throw new Error("Reordered Git messages");
      yield { commit, subject: fields[3 * i + 1]!, message: fields[3 * i + 2]! };
    }
  }
}

// Training and live review share the very same path from Git to tokens.
export function* observations(repo: string, commits: string[], base?: string) {
  if (base !== undefined && commits.length !== 1) throw new Error("A base requires exactly one head");
  const diffs = base === undefined ? patches(repo, commits, "queue") : [endpoints(repo, base, commits[0]!)];
  const text = messages(repo, commits);
  let n = 0;
  for (const { commit, files } of diffs) {
    const next = text.next();
    if (next.done || next.value.commit !== commit) throw new Error("Message and patch disagree");
    const { subject, message } = next.value;
    n++;
    yield { commit, ...reviewTokens(files, subject, message) };
  }
  if (n !== commits.length) throw new Error("Missing patch");
}

// A fixed count of commits can include tens of thousands of generated
// files, exceeding Git's output limit. Bound the file count too, keeping
// every revision intact. Retry a failed Git read in smaller groups.
type Revision = { commit: string; files: readonly unknown[] };
export function* batches<T extends Revision>(rows: T[]) {
  let start = 0;
  while (start < rows.length) {
    let end = start,
      files = 0;
    while (end < rows.length && end - start < 64) {
      const n = rows[end]!.files.length;
      if (end > start && files + n > 4096) break;
      files += n;
      end++;
    }
    yield rows.slice(start, end);
    start = end;
  }
}

export function* inputs(
  repo: string,
  rows: Revision[],
  base?: string,
): Generator<ReturnType<typeof reviewTokens> & { commit: string }> {
  if (base !== undefined && rows.length !== 1) throw new Error("A base requires exactly one head");
  for (const batch of batches(rows)) {
    let results;
    try {
      results = Array.from(
        observations(
          repo,
          batch.map((r) => r.commit),
          base,
        ),
      );
    } catch (error) {
      if (batch.length < 2 || !(error instanceof Error) || error.message !== "git-log-failed") throw error;
      const mid = Math.floor(batch.length / 2);
      yield* inputs(repo, batch.slice(0, mid));
      yield* inputs(repo, batch.slice(mid));
      continue;
    }
    yield* results;
  }
}

type Item = { commit: string; score: number; lines: number };
export function order<T extends Item>(rows: T[], setup?: number) {
  return rows
    .map((r) => ({ ...r, priority: setup === undefined ? r.score : byEffort(r.score, r.lines, setup) }))
    .sort((a, b) => b.priority - a.priority || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0));
}

// The budget covers a prefix of the ranking, including the cost of opening
// each selected change. Never quietly skip an expensive high-priority PR.
export function spend<T extends Item>(ranking: T[], percent: number, setup?: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new Error("Invalid review percentage");
  if (setup === undefined) return ranking.slice(0, Math.ceil((percent * ranking.length) / 100));
  const allowance =
    ((ranking.reduce((sum, r) => sum + r.lines, 0) + ranking.length * setup) * percent) / 100;
  let lines = 0;
  for (const [i, r] of ranking.entries()) {
    lines += r.lines;
    if (lines + (i + 1) * setup > allowance + Math.max(1, allowance) * Number.EPSILON * 8)
      return ranking.slice(0, i);
  }
  return ranking;
}

export type Options = {
  head: string;
  after?: string;
  base?: string;
  effort?: boolean;
  setup?: number;
  percent?: number;
  top?: number;
};
export function reviewQueue(repo: string, options: Options) {
  if (options.base !== undefined && options.after !== undefined)
    throw new Error("Choose either --after or --base");
  if (options.setup !== undefined && (!Number.isSafeInteger(options.setup) || options.setup < 1))
    throw new Error("Expected a positive integer for --setup-lines");
  if (options.top !== undefined && (!Number.isSafeInteger(options.top) || options.top < 1))
    throw new Error("Expected a positive integer for --top");
  const revisions =
    options.after === undefined
      ? [one(repo, options.head, options.base)]
      : range(repo, options.head, options.after);
  const model = new URL("../../../benchmarks/priority-model.json", import.meta.url);
  const predict = scorer(JSON.parse(readFileSync(model, "utf8")));
  const data = inputs(repo, revisions, options.base === undefined ? undefined : revisions[0]!.parent!);
  const rows = Array.from(data, (r) => {
    const { counts: c, skippedFiles, clipped, commit } = r;
    return {
      commit,
      ...(options.base !== undefined && { base: revisions[0]!.parent }),
      ...predict(r),
      files: c.files!,
      lines: c.lines!,
      skippedFiles,
      clipped,
      sourceFiles: (c["existing.n"] ?? 0) + (c["new.n"] ?? 0),
      introducedAtoms: c.deltaAtoms!,
      introducedOperations: c.deltaOps!,
      introducedShapes: c.deltaShapes!,
      titleMatches: c.inTitle!,
      testMatches: c.inTests!,
    };
  });
  const setup =
    options.setup ?? (options.effort && rows.length ? setupLines(rows.map((r) => r.lines)) : undefined);
  const ranked = order(rows, setup);
  const chosen = spend(ranked, options.percent ?? 100, setup).slice(0, options.top);
  const lines = (list: Item[]) => list.reduce((sum, r) => sum + r.lines, 0);
  const totalLines = lines(rows),
    used = lines(chosen);
  return {
    by: options.effort || options.setup !== undefined ? "effort" : "score",
    setupLines: setup,
    total: rows.length,
    totalLines,
    opened: chosen.length,
    changedLines: used,
    clipped: rows.filter((r) => r.clipped).length,
    skippedFiles: rows.reduce((n, r) => n + r.skippedFiles, 0),
    rows: chosen,
  };
}
