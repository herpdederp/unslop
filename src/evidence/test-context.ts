import ts from "typescript";
import type { Change } from "../analysis/evidence.js";
import { hookModuleIndex } from "../analysis/hook-setup.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { aliasConfig, moduleResolver, runnerConfig, mayForward } from "../analysis/support-modules.js";
import type { TestLookup } from "../analysis/test-support.js";
import { filePath, gitSha, LineError } from "../core.js";
import { git, readBlobs } from "../source.js";
import { workingChanges } from "./worktree.js";

const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
type Blob = { size: number; imports?: string[]; forwards?: string[] };

// Static named imports and re-exports have a "from" clause. Shortlist plain
// specifiers without tokenizing every test in the project. Unusual quoting,
// escapes and comments between tokens go through the compiler scanner.
// Only the parser proves a binding. Cache specifiers by immutable blob.
function references(text: string) {
  const names = new Set<string>();
  // Do not consume the quoted string. A quote inside a comment can appear
  // before a real import on the same line.
  for (const match of text.matchAll(/\bfrom\s*(?="([^"\\\r\n]*)"|'([^'\\\r\n]*)'|(["'/]))/g)) {
    if (match[3])
      return [...new Set(ts.preProcessFile(text, true, false).importedFiles.map((f) => f.fileName))];
    names.add((match[1] ?? match[2])!);
  }
  return [...names];
}

export type DependencyRecorder = (
  parent: string,
  targets: ReadonlySet<string>,
  purpose: Parameters<TestLookup>[1],
  trees: ReadonlySet<string>,
  blobs: ReadonlySet<string>,
) => void;

export function gitTests(repo: string, recordDependencies?: DependencyRecorder) {
  const index = new Map<string, Blob | null>();
  return (base: string | null, scoped = false): TestLookup =>
    (targets, purpose) => {
      const tests: Change[] = [];
      const paths = new Set<string>(targets);
      if (!base) return { tests, paths };
      const recording = !scoped && recordDependencies;
      const trees = recording ? new Set<string>() : undefined;
      const blobs = recording ? new Set<string>() : undefined;
      const entries = new Map<string, string>();
      let incomplete = false;
      // Exact requests need no import graph. Keep full tree receipts for
      // cache validation, and never interpret a filename as a pathspec.
      const wanted =
        purpose === "files" && !recording ? [...targets].filter((p) => filePath.safeParse(p).success) : [];
      const selection = wanted.join(" ").length < 12000 ? wanted : [];
      const records = git(repo, [
        ...offline,
        "--literal-pathspecs",
        "ls-tree",
        recording ? "-rt" : "-r",
        "-z",
        "--full-tree",
        gitSha.parse(base),
        "--",
        ...selection,
      ])
        .toString()
        .split("\0");
      for (const record of records) {
        const i = record.indexOf("\t");
        if (i < 0) continue;
        // Recursive ls-tree also needs unchanged subtrees. Never treat their
        // names as files (even a directory can have a .ts suffix).
        if (trees && record.startsWith("040000 tree ")) {
          trees.add(record.slice(12, i));
          continue;
        }
        const path = record.slice(i + 1);
        if (!isSource(path) && !aliasConfig(path) && !runnerConfig(path)) continue;
        if (isSource(path)) paths.add(path);
        const [mode, kind, id] = record.slice(0, i).split(" ");
        if (
          (mode !== "100644" && mode !== "100755") ||
          kind !== "blob" ||
          !id ||
          !filePath.safeParse(path).success
        ) {
          if (purpose === "files" && targets.has(path)) incomplete = true;
          continue;
        }
        entries.set(path, id);
      }
      function read(selected: Iterable<string>, visit: (path: string, text: string, info: Blob) => void) {
        const names = new Map<string, string[]>();
        for (const path of selected) {
          const id = entries.get(path);
          if (!id) continue;
          blobs?.add(id);
          const list = names.get(id) ?? [];
          list.push(path);
          names.set(id, list);
        }
        const fresh = [...names.keys()].filter((id) => !index.has(id));
        if (fresh.length) {
          const sizes = git(
            repo,
            [...offline, "cat-file", "--batch-check"],
            Buffer.from(fresh.join("\n") + "\n"),
          )
            .toString()
            .split("\n");
          for (const [i, id] of fresh.entries()) {
            const [object, type, length] = sizes[i]?.split(" ") ?? [];
            const size = Number(length);
            index.set(
              id,
              object === id &&
                type === "blob" &&
                Number.isSafeInteger(size) &&
                size >= 0 &&
                size <= 16 * 1024 * 1024
                ? { size }
                : null,
            );
          }
        }
        let batch: string[] = [],
          bytes = 0;
        function flush() {
          if (!batch.length) return;
          for (const [id, text] of readBlobs(repo, batch, true)) {
            if (text.startsWith("\u241fbase64:")) {
              index.set(id, null);
              incomplete = true;
              continue;
            }
            const info = index.get(id)!;
            for (const path of names.get(id)!) visit(path, text, info);
          }
          batch = [];
          bytes = 0;
        }
        for (const id of names.keys()) {
          const info = index.get(id);
          if (!info) {
            incomplete = true;
            continue;
          }
          if (bytes + info.size > 24 * 1024 * 1024) flush();
          batch.push(id);
          bytes += info.size;
        }
        flush();
      }
      const include = (path: string, text: string) => tests.push({ path, before: text, after: text });
      const all = [...entries.keys()];
      if (purpose === "setup") read(all.filter(runnerConfig), include);
      if (purpose === "files") read(targets, include);
      else if (purpose !== "setup") {
        read(all.filter(aliasConfig), include);
        const resolve = moduleResolver(paths, tests, "before", hookModuleIndex(paths));
        const links = new Map<string, Set<string>>();
        const callers = all.filter(isTest);
        const imports = (path: string, kind: "imports" | "forwards") =>
          index.get(entries.get(path)!)?.[kind];
        function edges(files: string[], kind: "imports" | "forwards") {
          read(
            files.filter((p) => !imports(p, kind)),
            (_p, body, info) => {
              info[kind] ??= kind === "forwards" && !mayForward(body) ? [] : references(body);
            },
          );
          const next = new Set<string>();
          for (const path of files) {
            // A cached specifier list still depends on its original blob.
            blobs?.add(entries.get(path)!);
            const refs = imports(path, kind);
            if (!refs) {
              incomplete = true;
              continue;
            }
            for (const spec of refs) {
              for (const target of resolve(path, spec)) {
                if (!entries.has(target) && !targets.has(target)) continue;
                const list = links.get(target) ?? new Set<string>();
                list.add(path);
                links.set(target, list);
                if (!targets.has(target) && entries.has(target)) next.add(target);
              }
            }
          }
          return next;
        }
        let pending = edges(callers, "imports");
        const visited = new Set<string>();
        for (let i = 0; i < 4 && pending.size; i++) {
          const batch = [...pending].filter((p) => !visited.has(p));
          for (const p of batch) visited.add(p);
          pending = edges(batch, "forwards");
        }
        const wanted = new Set(targets);
        for (const path of wanted) for (const parent of links.get(path) ?? []) wanted.add(parent);
        read(
          [...wanted].filter((path) => !targets.has(path)),
          include,
        );
      }
      // A named-file scan can omit a simultaneously edited consumer. Use
      // the guarded diff reader for these paths only, even for deleted files.
      if (scoped) {
        const map = new Map(tests.map((c) => [c.path, c]));
        const refresh = (selected: string[]) => {
          try {
            for (const change of workingChanges(repo, base, selected).changes) {
              if (!map.has(change.path)) continue;
              if (change.after?.startsWith("\u241fbase64:")) {
                incomplete = true;
                map.delete(change.path);
              } else map.set(change.path, change);
            }
          } catch (error) {
            if (!(error instanceof LineError) && !(error instanceof Error && "code" in error)) throw error;
            // Isolate an unreadable consumer without losing the evidence
            // from the rest of the batch.
            if (selected.length === 1) {
              incomplete = true;
              map.delete(selected[0]!);
              return;
            }
            const middle = Math.floor(selected.length / 2);
            refresh(selected.slice(0, middle));
            refresh(selected.slice(middle));
          }
        };
        for (let i = 0; i < tests.length; i += 12) refresh(tests.slice(i, i + 12).map((t) => t.path));
        return { tests: [...map.values()], paths, incomplete };
      }
      if (recording && trees && blobs && !incomplete) recording(base, targets, purpose, trees, blobs);
      return { tests, paths, incomplete };
    };
}
