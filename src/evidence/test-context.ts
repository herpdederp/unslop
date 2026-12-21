import type { Change } from "../analysis/evidence.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { possibleImporter, relativeSpecifiers, type TestLookup } from "../analysis/test-support.js";
import { filePath, gitSha, LineError } from "../core.js";
import { git, readBlobs } from "../source.js";
import { workingChanges } from "./worktree.js";

const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
type Blob = { size: number; imports?: string[] };

// Keep only relative specifiers by blob across a history window. Paths
// (including ambiguous module names) come from the exact parent tree.
// This prefilter can admit comments and strings. Only the AST pass can
// establish a dependency, and no worktree module is loaded or executed.
export function gitTests(repo: string) {
  const index = new Map<string, Blob | null>();
  return (base: string | null, scoped = false): TestLookup =>
    (targets) => {
      const tests: Change[] = [];
      const paths = new Set<string>();
      if (!base) return { tests, paths };
      const names = new Map<string, string[]>();
      let incomplete = false;
      const records = git(repo, [...offline, "ls-tree", "-r", "-z", "--full-tree", gitSha.parse(base)])
        .toString()
        .split("\0");
      for (const record of records) {
        const i = record.indexOf("\t");
        if (i < 0) continue;
        const path = record.slice(i + 1);
        if (isSource(path)) paths.add(path);
        if (!isTest(path) || !filePath.safeParse(path).success) continue;
        const [mode, kind, id] = record.slice(0, i).split(" ");
        if ((mode !== "100644" && mode !== "100755") || kind !== "blob" || !id) continue;
        const entries = names.get(id) ?? [];
        entries.push(path);
        names.set(id, entries);
      }
      // A partial clone can have every changed blob but lack some unchanged
      // tests. Never fetch them implicitly or silently claim complete context.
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
      const matches = possibleImporter(targets);
      let batch: string[] = [],
        bytes = 0;
      function flush() {
        for (const [id, text] of readBlobs(repo, batch, true)) {
          if (text.startsWith("\u241fbase64:")) {
            index.set(id, null);
            incomplete = true;
            continue;
          }
          const info = index.get(id)!;
          info.imports ??= relativeSpecifiers(text);
          for (const path of names.get(id)!) {
            if (matches(path, info.imports)) tests.push({ path, before: text, after: text });
          }
        }
        batch = [];
        bytes = 0;
      }
      for (const [id, files] of names) {
        const info = index.get(id);
        if (!info) {
          incomplete = true;
          continue;
        }
        const imports = info.imports;
        if (imports && !files.some((path) => matches(path, imports))) continue;
        if (bytes + info.size > 24 * 1024 * 1024) flush();
        batch.push(id);
        bytes += info.size;
      }
      flush();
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
      return { tests, paths, incomplete };
    };
}
