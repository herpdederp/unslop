import { readFileSync } from "node:fs";
import {
  commitTime,
  endpointFiles,
  history,
  iso,
  landings,
  resolveHead,
  revisionWindow,
  type Revision,
} from "../audit/history.js";
import { git } from "../source.js";
import { contextProfile } from "./context.js";
import { endpoints, patches } from "./diff.js";
import { detect } from "./evidence.js";
import { operationProfile } from "./operations.js";
import { single } from "./queue.js";
import { intent, measurements } from "./review.js";
import { scoreReview, weights, type Weights } from "./weights.js";

export function one(repo: string, head: string, base?: string) {
  const { commit, parent } =
    base === undefined
      ? single(repo, head)
      : {
          commit: resolveHead(repo, head),
          parent: resolveHead(repo, base),
        };
  const subject = git(repo, [
    "--no-lazy-fetch",
    "log",
    "-1",
    "--format=%s",
    "--encoding=UTF-8",
    "--no-notes",
    "--no-show-signature",
    commit,
    "--",
  ])
    .toString()
    .trim();
  const row: Revision = {
    commit,
    parent,
    author: "",
    committedAt: iso(commitTime(repo, commit)),
    subject,
    files: [],
  };
  row.files = endpointFiles(repo, row, row);
  return row;
}

export function range(repo: string, head: string, after: string) {
  const { tip, window } = revisionWindow(repo, head, after);
  return tip === after ? [] : history(repo, tip, window).rows;
}

function bundled() {
  const path = new URL("../../../benchmarks/token-model.json", import.meta.url);
  return weights.parse(JSON.parse(readFileSync(path, "utf8")));
}

// The fitted study required analyzable textual changes. Reject incompatible
// inputs here too, instead of scoring them as if every check passed.
export function rankContext(
  repo: string,
  head: string,
  after?: string,
  base?: string,
  model: Weights = bundled(),
) {
  if (after !== undefined && base !== undefined) throw new Error("Choose either --base or --after");
  const revisions = after === undefined ? [one(repo, head, base)] : range(repo, head, after);
  const diffs =
    base === undefined
      ? patches(
          repo,
          revisions.map((r) => r.commit),
        )
      : [endpoints(repo, revisions[0]!.parent!, revisions[0]!.commit)];
  const scan = detect(repo, revisions);
  const source = landings(
    repo,
    revisions.map((r) => ({
      ...r,
      files: r.files.filter((f) => f.before).map((f) => ({ ...f, after: undefined })),
    })),
  );
  const rows = [];
  for (const { files, commit } of diffs) {
    const context = source.next(),
      next = scan.next();
    if (context.done || next.done || context.value.commit !== commit || next.value.commit !== commit)
      throw new Error("Misaligned historical changes");
    const { changes, subject, parent, skipped } = context.value;
    if (skipped.length || files.some((f) => f.binary || f.nonRegular))
      throw new Error(
        "Context scoring requires a complete text change. Use --method activity for a mixed diff.",
      );
    const before = new Map(changes.map((c) => [c.path, c.before ?? ""]));
    const profile = operationProfile(files);
    const surrounding = contextProfile(files, before);
    const review = { profile, context: surrounding, title: intent(subject) };
    const evidence = next.value;
    rows.push({
      commit,
      ...(base === undefined ? {} : { base: parent }),
      ...scoreReview(model, review, evidence),
      lines: files.reduce((s, f) => s + f.added + f.removed, 0),
      files: files.length,
      skippedFiles: 0,
      supported: profile.size.primary > 0,
      clipped: profile.clipped || !!(surrounding.size.capped || surrounding.size.clipped),
      incomplete: evidence.incomplete || evidence.partialImports,
      addedPatterns: profile.changes.added,
      removedPatterns: profile.changes.removed,
      replacements: profile.changes.replaced,
      surroundings: measurements("changeSurroundings", review, evidence),
    });
  }
  if (rows.length !== revisions.length) throw new Error("Incomplete historical changes");
  return rows.sort((a, b) => b.score - a.score || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0));
}
