import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { landings } from "../audit/history.js";
import { cachePath } from "./cache.js";
import { cohort, type Project } from "./cohort.js";
import { contextFile, contextProfile } from "./context.js";
import { patches } from "./diff.js";
import type { Sample } from "./evaluate.js";
import { operationProfile } from "./operations.js";
import { intent, type Review } from "./review.js";

// This extra pass is used only by the edit-token study. Reuse earlier BPE
// and detector measurements when experimenting with a new fragment lexer.
export function prepare(
  repo: string,
  pin: Project,
  directory: string,
  rows: Sample[],
  withContext = false,
) {
  const path = cachePath(directory, pin);
  const version = createHash("sha256");
  const sources = ["operations", "review", "prepare"];
  if (withContext) sources.push("context", "lines");
  for (const file of sources) version.update(readFileSync(new URL(file + ".js", import.meta.url)));
  const cache = path + "-" + version.digest("hex") + ".ops";
  const checksum = (s: string) => createHash("sha256").update(s).digest("hex");
  if (existsSync(cache)) {
    const data = readFileSync(cache, "utf8"),
      body = data.slice(65);
    if (data[64] !== "\n" || checksum(body) !== data.slice(0, 64))
      throw new Error("Operation cache checksum mismatch");
    const saved = JSON.parse(body) as [string, Review][];
    if (rows.length !== saved.length) throw new Error("Incomplete operation cache");
    for (const [i, [commit, review]] of saved.entries()) {
      const row = rows[i]!;
      if (commit !== row.label.commit) throw new Error("Operation cache order mismatch");
      if (Boolean(review.context) !== withContext) throw new Error("Wrong operation cache format");
      row.review = review;
    }
    return;
  }
  const { selected } = cohort(repo, pin);
  // Request only pre-change source blobs, in the same first-parent order
  // as the patch stream. Never consult a checkout of the current branch.
  const prior = withContext
    ? landings(
        repo,
        selected.map((rev) => ({
          ...rev,
          files: rev.files
            .filter(
              (f) =>
                f.before && !f.unsupported && contextFile({ path: f.path, added: 0, removed: 0, diff: "" }),
            )
            .map((f) => ({ ...f, after: undefined })),
        })),
      )
    : undefined;
  let i = 0;
  for (const { commit, files } of patches(
    repo,
    rows.map((r) => r.label.commit),
  )) {
    const row = rows[i]!,
      revision = selected[i++]!;
    if (row.label.commit !== commit || revision.commit !== commit)
      throw new Error("Misaligned operation input");
    row.review = { profile: operationProfile(files), title: intent(revision.subject) };
    if (prior) {
      const step = prior.next();
      if (step.done || step.value.commit !== commit || step.value.skipped.length)
        throw new Error("Missing pre-change context for " + commit);
      const before = new Map(step.value.changes.map((f) => [f.path, f.before!]));
      for (const file of files) {
        if (contextFile(file) && file.removed && !before.has(file.path))
          throw new Error("Missing pre-change file for " + commit);
      }
      row.review.context = contextProfile(files, before);
    }
  }
  if (i !== rows.length || i !== selected.length) throw new Error("Incomplete operation input");
  const body = JSON.stringify(rows.map((r) => [r.label.commit, r.review]));
  const tmp = cache + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, checksum(body) + "\n" + body, { flag: "wx" });
  renameSync(tmp, cache);
}
