import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { filePath, gitSha, requireThat, unique } from "../core.js";
import { git, readBlobs, textOf } from "../source.js";
import type { Change } from "../analysis/evidence.js";

const local = ["--no-lazy-fetch", "--literal-pathspecs", "-c", "core.fsmonitor=false"];
function entry(root: string, path: string) {
  let current = root;
  const segments = filePath.parse(path).split("/");
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    requireThat(!stat.isSymbolicLink(), "unsafe-worktree-link");
    if (i === segments.length - 1) {
      requireThat(stat.isFile() && stat.size <= 16_777_216, "unsupported-worktree-file");
      return current;
    }
    requireThat(stat.isDirectory(), "unsafe-worktree-path");
  }
  return;
}

export function workingChanges(repo: string, revision: string, files: string[] = []) {
  requireThat(revision && !revision.startsWith("-") && !/[\0\r\n]/.test(revision), "invalid-base");
  const cwd = resolve(repo);
  const [top, resolved] = git(cwd, [
    ...local,
    "rev-parse",
    "--show-toplevel",
    "--verify",
    "--end-of-options",
    revision + "^{object}",
  ])
    .toString()
    .trimEnd()
    .split(/\r?\n/);
  const root = realpathSync.native(top!),
    base = gitSha.parse(resolved);
  // Git can expand a short Windows checkout path that the hook still uses.
  // Resolve only the checkout directory. The file may be deleted, and entry()
  // must still inspect every path component inside the tree for links.
  const canonical = files.length ? realpathSync.native(cwd) : cwd;
  const selected = unique(
    files.map((file) => {
      const absolute = resolve(root, file);
      const target =
        absolute.startsWith(cwd + sep) && !absolute.startsWith(root + sep)
          ? join(canonical, relative(cwd, absolute))
          : absolute;
      const path = filePath.parse(relative(root, target).split(sep).join("/"));
      entry(root, path);
      return path;
    }),
  );
  const list = (args: string[]) =>
    git(root, [...local, ...args, "--", ...selected])
      .toString()
      .split("\0")
      .filter(Boolean);
  // Raw diff supplies the base blob IDs even for staged edits and deletions.
  // Pair moves in the detector so an untracked destination works too.
  const raw = list([
    "diff",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--raw",
    "--no-abbrev",
    "-z",
    base,
  ]);
  const entries = new Map<string, string | undefined>();
  for (let i = 0; i < raw.length; i += 2) {
    const [, mode, id] =
      /^:(000000|100644|100755) (?:000000|100644|100755) ([a-f0-9]{40}) [a-f0-9]{40} [AMD]$/.exec(
        raw[i]!,
      ) ?? [];
    requireThat(mode && id, "unsupported-git-change");
    entries.set(filePath.parse(raw[i + 1]), mode === "000000" ? undefined : id);
  }
  for (const path of list(["ls-files", "-z", "--others", "--exclude-standard"])) {
    if (!entries.has(path)) entries.set(filePath.parse(path), undefined);
  }
  const blobs = readBlobs(
    root,
    [...entries.values()].filter((id) => id !== undefined),
    true,
  );
  const changes: Change[] = [];
  for (const path of [...entries.keys()].sort()) {
    requireThat(!selected.length || selected.includes(path), "expected-file-not-directory");
    const id = entries.get(path),
      target = entry(root, path);
    const before = id && blobs.get(id)!.replaceAll("\r\n", "\n");
    const after = target && textOf(readFileSync(target)).replaceAll("\r\n", "\n");
    if (before !== after) changes.push({ path, before, after });
  }
  return { root, base, changes };
}
