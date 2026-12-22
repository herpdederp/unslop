import { gitSha } from "../core.js";
import { git } from "../source.js";
import { endpoints, patches } from "./diff.js";
import type { Sample } from "./evaluate.js";
import { detect } from "./evidence.js";
import { editIntent, intentEffects, intentScores, messageFeatures } from "./intent.js";
import { operationProfile } from "./operations.js";
import { one, range } from "./rank-context.js";

// Never use the current branch's PR text or edited issue metadata. The
// input to each score must be available as of that landing's Git object.
export function* messages(repo: string, commits: string[]) {
  for (let i = 0; i < commits.length; i += 64) {
    const batch = commits.slice(i, i + 64).map((s) => gitSha.parse(s));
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
    if (fields.pop() !== "" || fields.length !== batch.length * 3) throw new Error("Invalid Git messages");
    for (const [index, commit] of batch.entries()) {
      const at = index * 3;
      if (fields[at] !== commit) throw new Error("Misaligned Git messages");
      yield { commit, features: messageFeatures(fields[at + 1]!, fields[at + 2]!) };
    }
  }
}

// Only the new evaluation cohort needs this extra pass. The rankings
// consume no training data and are fixed before any outcomes are read.
export function prepareIntent(repo: string, rows: Sample[]) {
  const commits = rows.map((row) => row.label.commit);
  const text = messages(repo, commits);
  let i = 0;
  for (const { commit, files } of patches(repo, commits)) {
    const row = rows[i++]!,
      entry = text.next();
    if (!row.review || row.label.commit !== commit || entry.done || entry.value.commit !== commit)
      throw new Error("Misaligned intent features");
    row.editIntent = editIntent(files, entry.value.features);
  }
  if (i !== rows.length) throw new Error("Incomplete intent features");
}

export function rankIntent(
  repo: string,
  head: string,
  after?: string,
  base?: string,
  method: "intent" | "combined" = "intent",
) {
  if (after !== undefined && base !== undefined) throw new Error("Choose either --base or --after");
  const revisions = after === undefined ? [one(repo, head, base)] : range(repo, head, after);
  const commits = revisions.map((r) => r.commit);
  const text = messages(repo, commits);
  const scan = method === "combined" ? detect(repo, revisions) : undefined;
  const diffs =
    base === undefined
      ? patches(repo, commits, "queue")
      : [endpoints(repo, revisions[0]!.parent!, revisions[0]!.commit)];
  const rows = [];
  for (const { files, commit } of diffs) {
    const message = text.next(),
      next = scan?.next();
    if (
      message.done ||
      message.value.commit !== commit ||
      next?.done ||
      (next && next.value.commit !== commit)
    )
      throw new Error("Misaligned intent input");
    const profile = operationProfile(files);
    const data = editIntent(files, message.value.features);
    const flags = next?.value.flags.filter((f) => f === "new-conditional" || f === "protected") ?? [];
    const scores = intentScores(data, profile, flags);
    rows.push({
      commit,
      ...(base === undefined ? {} : { base: revisions[0]!.parent }),
      score: scores[method],
      lines: files.reduce((n, f) => n + (f.binary || f.nonRegular ? 0 : f.added + f.removed), 0),
      files: files.length,
      skippedFiles: files.length - profile.size.files,
      supported: profile.size.primary > 0,
      clipped: profile.clipped || data.clipped,
      ...(next ? { incomplete: next.value.incomplete || next.value.partialImports, flags } : {}),
      addedPatterns: profile.changes.added,
      removedPatterns: profile.changes.removed,
      operationFiles: profile.kinds,
      testNames: profile.changes.testNames,
      effects: intentEffects(data, profile, flags),
      signals: data,
    });
  }
  if (rows.length !== revisions.length) throw new Error("Incomplete intent queue");
  return rows.sort((a, b) => b.score - a.score || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0));
}
