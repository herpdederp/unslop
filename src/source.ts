import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { diffOf, digest, filePath, gitSha, requireThat, validTree, type Tree } from "./core.js";
import type { Binding } from "./records/contract.js";
import type { Repo } from "./github.js";
import { changedRanges } from "./analysis/mutation.js";

export function git(cwd: string, args: string[], input?: Buffer, authentication?: string) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
    GIT_CONFIG_COUNT: authentication ? "1" : "0",
  };
  if (authentication) {
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 =
      "AUTHORIZATION: basic " + Buffer.from("x-access-token:" + authentication).toString("base64");
  }
  const result = spawnSync(
    "git",
    [
      ...(cwd === "/session" && !authentication ? ["-c", "safe.directory=/session"] : []),
      "-c",
      "core.hooksPath=" + (process.platform === "win32" ? "NUL" : "/dev/null"),
      "-c",
      "core.longpaths=true",
      "-c",
      "core.autocrlf=false",
      "-c",
      "credential.helper=",
      "-c",
      "protocol.file.allow=never",
      ...args,
    ],
    { cwd, input, env, windowsHide: true, timeout: 180_000, maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.status !== 0 && !authentication && process.env.UNSLOP_GIT_DEBUG === "1")
    console.error(result.stderr?.toString().slice(-500));
  // Name the failure after the command. Callers put options such as
  // --no-lazy-fetch or a -c pair in front of it.
  const command = args.find((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-c");
  requireThat(result.status === 0, "git-" + command + "-failed");
  return result.stdout;
}
export function temporary(prefix: string) {
  const parent = resolve(tmpdir());
  const path = mkdtempSync(join(parent, "unslop-" + prefix + "-"));
  return {
    path,
    close: () => {
      requireThat(
        dirname(resolve(path)) === parent && path.startsWith(join(parent, "unslop-" + prefix + "-")),
        "unsafe-cleanup",
      );
      rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
export function fetchExact(gitdir: string, repo: Repo, sha: string, token: string, history = false) {
  requireThat(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo.name), "invalid-repository");
  git(
    gitdir,
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      ...(history ? [] : ["--depth=1"]),
      "https://github.com/" + repo.name + ".git",
      gitSha.parse(sha),
    ],
    undefined,
    token,
  );
  requireThat(
    git(gitdir, ["rev-parse", "--verify", sha + "^{commit}"])
      .toString()
      .trim() === sha,
    "wrong-commit",
  );
}
// PostgreSQL jsonb cannot store U+0000. Escape the marker itself too, so a
// submitted text file cannot turn into different bytes when materialized.
const binaryMarker = "\u241fbase64:";
export function textOf(data: Buffer) {
  const text = data.toString("utf8");
  return !text.includes("\0") && !text.startsWith(binaryMarker) && Buffer.from(text).equals(data)
    ? text
    : binaryMarker + data.toString("base64");
}
export const bytesOf = (content: string) =>
  content.startsWith(binaryMarker)
    ? Buffer.from(content.slice(binaryMarker.length), "base64")
    : Buffer.from(content);
function objectHash(kind: "blob" | "tree", data: Buffer) {
  return createHash("sha1")
    .update(kind + " " + data.length + "\0")
    .update(data)
    .digest();
}
export function gitBlobId(text: string) {
  return objectHash("blob", Buffer.from(text)).toString("hex");
}
// Match Git's byte ordering, including its virtual trailing slash for directories.
// This computes a private control's tree ID without writing it to a Git remote.
export function gitTreeId(tree: Tree, modes: Record<string, string> = {}) {
  type Dir = Map<string, Buffer | Dir>;
  const root: Dir = new Map();
  for (const [path, content] of Object.entries(validTree(tree))) {
    const parts = path.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) {
      if (!dir.has(part)) dir.set(part, new Map());
      const nested = dir.get(part);
      requireThat(nested instanceof Map, "tree-path-collision");
      dir = nested;
    }
    const name = parts.at(-1)!;
    requireThat(!dir.has(name), "tree-path-collision");
    const bytes = bytesOf(content);
    requireThat(textOf(bytes) === content, "noncanonical-bytes");
    dir.set(name, objectHash("blob", bytes));
  }
  function directory(dir: Dir, parent: string): Buffer {
    const entries = [...dir].map(([name, value]) => {
      const path = parent + name,
        folder = value instanceof Map;
      const mode = folder ? "40000" : (modes[path] ?? "100644");
      requireThat(folder || mode === "100644" || mode === "100755", "unsupported-git-entry");
      return {
        key: Buffer.from(name + (folder ? "/" : "")),
        content: Buffer.concat([
          Buffer.from(mode + " " + name + "\0"),
          folder ? directory(value, path + "/") : value,
        ]),
      };
    });
    return objectHash(
      "tree",
      Buffer.concat(entries.sort((a, b) => Buffer.compare(a.key, b.key)).map((e) => e.content)),
    );
  }
  return directory(root, "").toString("hex");
}
export function materialize(root: string, tree: Tree) {
  for (const [path, content] of Object.entries(validTree(tree))) {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytesOf(content), { flag: "wx" });
  }
}
export function readBlobs(cwd: string, ids: string[], offline = false) {
  const objects = [...new Set(ids.map((id) => gitSha.parse(id)))];
  const blobs = new Map<string, string>();
  if (!objects.length) return blobs;
  const data = git(
    cwd,
    [...(offline ? ["--no-lazy-fetch"] : []), "cat-file", "--batch"],
    Buffer.from(objects.join("\n") + "\n"),
  );
  let pos = 0;
  for (const object of objects) {
    const end = data.indexOf(10, pos);
    const [sha, kind, size] = data.toString("ascii", pos, end).split(" ");
    const length = Number(size);
    requireThat(
      sha === object &&
        kind === "blob" &&
        Number.isSafeInteger(length) &&
        length >= 0 &&
        length <= 16_777_216,
      "invalid-blob",
    );
    const bytes = data.subarray(end + 1, end + 1 + length);
    requireThat(bytes.length === length && data[end + 1 + length] === 10, "incomplete-blob");
    blobs.set(object, textOf(bytes));
    pos = end + 2 + length;
  }
  requireThat(pos === data.length, "trailing-git-data");
  return blobs;
}
export function readTree(cwd: string, sha: string) {
  const entries = git(cwd, ["ls-tree", "-r", "-z", "--full-tree", gitSha.parse(sha)])
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [, mode, object, name] = /^(\d+) blob ([a-f0-9]{40})\t(.*)$/.exec(line) ?? [];
      requireThat((mode === "100644" || mode === "100755") && name && object, "unsupported-git-entry");
      return { path: filePath.parse(name), object, mode };
    });
  const files: Tree = Object.create(null),
    modes: Record<string, string> = Object.create(null);
  const blobs = readBlobs(
    cwd,
    entries.map((entry) => entry.object),
  );
  for (const entry of entries) {
    files[entry.path] = blobs.get(entry.object)!;
    modes[entry.path] = entry.mode;
  }
  const tree = git(cwd, ["rev-parse", sha + "^{tree}"])
    .toString()
    .trim();
  requireThat(gitTreeId(files, modes) === tree, "unsupported-tree-encoding");
  return { files: validTree(files), modes, tree: gitSha.parse(tree) };
}
export function checkoutPair(
  repo: Repo,
  binding: Pick<Binding, "base" | "head" | "tree">,
  token: string,
  fetchCommit = fetchExact,
) {
  const temp = temporary("fetch");
  try {
    git(temp.path, ["init", "--bare", "--quiet", "--initial-branch=main", "."]);
    fetchCommit(temp.path, repo, binding.base, token);
    fetchCommit(temp.path, repo, binding.head, token);
    const base = readTree(temp.path, binding.base),
      candidate = readTree(temp.path, binding.head);
    requireThat(candidate.tree === binding.tree, "candidate-tree");
    for (const [p, mode] of Object.entries(candidate.modes))
      requireThat(mode === (base.modes[p] ?? "100644"), "unreviewed-mode-change");
    const before = base.files,
      after = candidate.files;
    const changes = diffOf(before, after);
    const ranges = changes
      .filter((f) => f.after !== null)
      .flatMap(({ file }) =>
        changedRanges(
          file,
          git(temp.path, [
            "--literal-pathspecs",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            binding.base,
            binding.head,
            "--",
            file,
          ]).toString(),
        ),
      );
    return { before, after, modes: candidate.modes, diff: digest(changes), ranges };
  } finally {
    temp.close();
  }
}
