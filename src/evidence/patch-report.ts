import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Change } from "../analysis/evidence.js";
import { changedRanges } from "../analysis/mutation.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { filePath, gitSha } from "../core.js";
import { realPath, workingChanges } from "./worktree.js";
import { git } from "../source.js";

// Paths in an untrusted report are labels only. Never open them, follow
// links, or use a basename match to assign hits to another package.
export function reportPath(root: string, label: string) {
  const path = label.replaceAll("\\", "/");
  if (!path || path.split("/").includes("..") || (/^[A-Za-z]:/.test(path) && !isAbsolute(path))) return;
  const name = relative(root, resolve(root, path)).split(sep).join("/");
  const parsed = filePath.safeParse(name);
  return parsed.success ? parsed.data : undefined;
}

export function measuredSources(changes: Change[]) {
  return changes.filter(
    (c) => c.after !== undefined && isSource(c.path) && !isTest(c.path) && !/\.d\.[cm]?ts$/i.test(c.path),
  );
}

export function addedRanges(root: string, base: string, { path, before }: Change, count: number) {
  return before === undefined
    ? [{ first: 1, last: count }]
    : changedRanges(
        path,
        git(root, [
          "--no-lazy-fetch",
          "--literal-pathspecs",
          "-c",
          "core.fsmonitor=false",
          "diff",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--unified=0",
          "--inter-hunk-context=0",
          base,
          "--",
          path,
        ]).toString(),
      );
}

export function readPatchReport(
  kind: "Coverage" | "Mutation",
  root: string,
  repo: string,
  changes: Change[],
  file: string,
  revision?: string,
) {
  const unknown = (reason: string) => ({ reason });
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return unknown(kind + " report missing or not a regular file.");
  if (stat.size > 64 * 1024 * 1024) return unknown(kind + " report exceeds 64 MiB.");
  if (revision !== undefined) {
    if (
      !gitSha.safeParse(revision).success ||
      git(root, ["--no-lazy-fetch", "rev-parse", "--verify", "HEAD"]).toString().trim() !== revision ||
      workingChanges(root, revision).changes.some((c) => isSource(c.path))
    )
      return unknown(kind + " revision does not match the current source checkout.");
  }
  if (
    changes.some(
      (c) =>
        c.after !== undefined && isSource(c.path) && lstatSync(join(root, c.path)).mtimeMs > stat.mtimeMs,
    )
  )
    return unknown(kind + " report predates a changed source or test file.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)).trim();
  // A Windows caller can use an 8.3 spelling for --repo and SF: while
  // Git returns the long spelling. Verify only the caller-supplied root.
  const roots = [root],
    given = resolve(repo);
  if (given !== root && realPath(given) === root) roots.push(given);

  return { roots, text };
}
