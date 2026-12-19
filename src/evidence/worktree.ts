import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
// volumes, such as RAM disks and network shares. The JavaScript walk then
// resolves links only, and it cannot start at a \\?\ prefix.
export function realPath(path: string) {
  try {
    return realpathSync.native(path);
  } catch {
    const prefix = /^\\\\\?\\(?:UNC\\|(?=[a-z]:\\))/i;
    return realpathSync(path.replace(prefix, (found) => (found.length > 4 ? "\\\\" : "")));
  }
}
const inTree = (root: string, path: string) => relative(root, path).split(sep).join("/");
function entry(root: string, path: string, maxBytes = 16_777_216) {
  let current = root;
  const segments = filePath.parse(path).split("/");
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    requireThat(!stat.isSymbolicLink(), "unsafe-worktree-link");
    if (i === segments.length - 1) {
      requireThat(stat.isFile() && stat.size <= maxBytes, "unsupported-worktree-file");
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

// Git lists a repository or a linked worktree inside the tree as one untracked
// directory and none of its files, and a submodule as one index entry. It
// reads a directory that holds .git like any other while the index tracks a
// file below it, or when .git names no repository.
function nested(root: string, path: string) {
  const segments = path.split("/");
  for (let i = 1; i < segments.length; i++) {
    const given = segments.slice(0, i).join("/");
    if (!lstatSync(join(root, given, ".git"), { throwIfNoEntry: false })) continue;
    // Git knows the directory by its name on disk. The name as given can be
    // another letter case or a short name.
    const actual = inTree(root, realPath(join(root, given)));
    const dir = isAbsolute(actual) || actual.startsWith("../") ? given : actual;
    const list = (kind: string) =>
      git(root, [...local, "ls-files", "-z", kind, "--", dir])
        .toString()
        .split("\0");
    // Each index entry reads "mode object stage", a tab and the path.
    const tracked = list("--stage");
    if (tracked.some((item) => item.slice(item.indexOf("\t") + 1).startsWith(dir + "/"))) continue;
    if (tracked.some((item) => item.startsWith("160000 ")) || list("--others").includes(dir + "/"))
      return true;
  }
  return false;
}

// The names Git may list a file argument by: the name as given and, for a file
// on disk, its name there. This throws unless the argument is a regular file
// or a missing path inside the tree, with no link on the way and outside any
// repository nested in the tree.
function spellings(root: string, file: string, maxBytes?: number) {
  const absolute = resolve(root, file);
  const target = absolute.startsWith(root + sep) ? absolute : rooted(root, absolute);
  const path = filePath.parse(inTree(root, target)),
    found = entry(root, path, maxBytes);
  requireThat(!nested(root, path), "file-in-nested-repository");
  if (!found) return [path];
  // Git does not know a short name inside the tree. Add the name on disk. A
  // name there that filePath refuses, such as Git's own directory behind its
  // short name, refuses the argument. Where the realpath fallback served only
  // one of the two paths, the name can land outside the tree and adds nothing.
  const actual = inTree(root, realPath(found));
  return isAbsolute(actual) || actual.startsWith("../") ? [path] : [path, filePath.parse(actual)];
}

// Keep named regular files even when too large to read. The scan must report
// the size error even if the same patch also names a smaller file.
export function selectable(repo: string, files: string[]): string[] {
  if (!files.length) return [];
  const top = git(resolve(repo), [...local, "rev-parse", "--show-toplevel"]);
  const root = realPath(top.toString().trimEnd());
  return files.filter((file) => {
    try {
      return !!spellings(root, file, Infinity);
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
  const named = files.map((file) => spellings(root, file));
  const selected = unique(named.flat());
  const ignoresCase = () =>
    git(root, ["config", "--type=bool", "--default=false", "--get", "core.ignorecase"])
      .toString()
      .trim() === "true";
  const fold = selected.length > 0 && ignoresCase();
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
  const deleted = new Set<string>();
  for (let i = 0; i < raw.length; i += 2) {
    const [, mode, id, status] =
      /^:(000000|100644|100755) (?:000000|100644|100755) ([a-f0-9]{40}) [a-f0-9]{40} ([AMD])$/.exec(
        raw[i]!,
      ) ?? [];
    requireThat(mode && id, "unsupported-git-change");
    const path = filePath.parse(raw[i + 1]);
    entries.set(path, mode === "000000" ? undefined : id);
    if (status === "D") deleted.add(path);
  }
  for (const item of list(["ls-files", "-z", "--others", "--exclude-standard"])) {
    // An untracked repository or linked worktree inside the tree is listed as
    // one directory. Its files belong to that checkout.
    if (item.endsWith("/")) continue;
    const path = filePath.parse(item);
    // An unstaged recreation after a staged deletion keeps the base blob.
    deleted.delete(path);
    if (!entries.has(path)) entries.set(path, undefined);
  }
  if (selected.length) {
    // One name for each argument is exact: the name on disk, or the name as
    // given for a missing file.
    const exact = new Set(named.map((names) => names.at(-1)!));
    const others = [...entries.keys()].filter((path) => !exact.has(path));
    const strays = others.filter((path) => wanted.includes(name(path)));
    if (fold && strays.length) {
      // Folding also lists a path that Git tracks apart from the named file. A
      // tree written where letter case counts can hold two names that this
      // checkout stores as one file. A path spelled another way is kept when
      // Git has no exact name for the file, and as the other end of a
      // case-only move.
      const tracked = new Set(
        git(root, [...local, "ls-files", "-z", "--", ...exact])
          .toString()
          .split("\0"),
      );
      const fresh = (path: string) => entries.has(path) && entries.get(path) === undefined;
      for (const stray of strays) {
        const twins = [...exact].filter(
          (path) => name(path) === name(stray) && (entries.has(path) || tracked.has(path)),
        );
        const move = twins.some(
          (path) => (deleted.has(stray) && fresh(path)) || (fresh(stray) && deleted.has(path)),
        );
        if (!twins.length || move) continue;
        entries.delete(stray);
        deleted.delete(stray);
      }
    }
    // The other listed paths lie below a named path. A file that stands there
    // now cannot hold them: the base had a directory of that name, and what it
    // held is not the named file. A missing path still names that directory.
    const present = named.flatMap((names) => (names.length > 1 ? names : [])).map(name);
    for (const path of others.sort()) {
      if (wanted.includes(name(path))) continue;
      requireThat(
        present.some((file) => name(path).startsWith(file + "/")),
        "expected-file-not-directory",
      );
      entries.delete(path);
      deleted.delete(path);
    }
  }
  const blobs = readBlobs(
    root,
    [...entries.values()].filter((id) => id !== undefined),
    true,
  );
  const changes: Change[] = [];
  for (const path of [...entries.keys()].sort()) {
    // Git's deletion stands unless an untracked file that no ignore rule hides
    // recreates the path. A file left on disk behind an ignore rule is not in
    // the next commit. Opening the old spelling after a case-only move would
    // also read the destination a second time.
    const id = entries.get(path),
      target = deleted.has(path) ? undefined : entry(root, path);
    const before = id && blobs.get(id)!.replaceAll("\r\n", "\n");
    const after = target && textOf(readFileSync(target)).replaceAll("\r\n", "\n");
    if (before !== after) changes.push({ path, before, after });
  }
  const caseMoves =
    deleted.size > 0 &&
    changes.some((c) => c.before === undefined) &&
    (selected.length ? fold : ignoresCase());
  return { root, base, changes, caseMoves };
}
