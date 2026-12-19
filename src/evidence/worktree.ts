import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { filePath, gitSha, requireThat, unique } from "../core.js";
import { git, readBlobs, textOf } from "../source.js";
import type { Change } from "../analysis/evidence.js";

const local = ["--no-lazy-fetch", "--literal-pathspecs", "-c", "core.fsmonitor=false"];
// Git compares a literal pathspec by exact case even where the checkout ignores
// case. These flags fold case and still read no glob. No path that filePath
// accepts holds a colon, so none can carry pathspec magic.
const folding = [
  "--no-lazy-fetch",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "-c",
  "core.fsmonitor=false",
];

// The native call returns the spelling Git uses. It fails on some Windows
// volumes, such as RAM disks and network shares.
export function realPath(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    return realpathSync(path);
  }
}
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

// Git can expand a short Windows name or a link that the caller still uses.
// Rebuild the path from its outermost ancestor that resolves into the tree.
// The file may be deleted, and entry() must still inspect every path
// component inside the tree for links.
function rooted(root: string, absolute: string) {
  let target = absolute;
  for (let dir = dirname(absolute), last = absolute; dir !== last; last = dir, dir = dirname(dir)) {
    try {
      const real = realPath(dir);
      if (real === root || real.startsWith(root + sep)) target = join(real, relative(dir, absolute));
    } catch {
      // A missing directory has no other spelling.
    }
  }
  return target;
}

// The names Git may list a file argument by. This throws unless the argument
// is a regular file or a missing path inside the tree with no link on the way.
function spellings(root: string, file: string) {
  const inTree = (path: string) => relative(root, path).split(sep).join("/");
  const absolute = resolve(root, file);
  const target = absolute.startsWith(root + sep) ? absolute : rooted(root, absolute);
  const path = filePath.parse(inTree(target)),
    found = entry(root, path);
  // Git does not know a short name inside the tree. Add the name on disk.
  const actual = found && filePath.safeParse(inTree(realPath(found))).data;
  return actual ? [path, actual] : [path];
}

// The file arguments that a scoped check accepts, as the caller wrote them.
export function selectable(repo: string, files: string[]): string[] {
  if (!files.length) return [];
  const top = git(resolve(repo), [...local, "rev-parse", "--show-toplevel"]);
  const root = realPath(top.toString().trimEnd());
  return files.filter((file) => {
    try {
      return !!spellings(root, file);
    } catch {
      return false;
    }
  });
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
  const root = realPath(top!),
    base = gitSha.parse(resolved);
  const selected = unique(files.flatMap((file) => spellings(root, file)));
  const fold =
    selected.length > 0 &&
    git(root, ["config", "--type=bool", "--default=false", "--get", "core.ignorecase"])
      .toString()
      .trim() === "true";
  const name = (path: string) => (fold ? path.toLowerCase() : path),
    wanted = selected.map(name);
  const list = (args: string[]) =>
    git(root, [...(fold ? folding : local), ...args, "--", ...selected])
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
    requireThat(!wanted.length || wanted.includes(name(path)), "expected-file-not-directory");
    const id = entries.get(path),
      target = entry(root, path);
    const before = id && blobs.get(id)!.replaceAll("\r\n", "\n");
    const after = target && textOf(readFileSync(target)).replaceAll("\r\n", "\n");
    if (before !== after) changes.push({ path, before, after });
  }
  return { root, base, changes };
}
