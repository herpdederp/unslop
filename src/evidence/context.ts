import { posix } from "node:path";
import { z } from "zod";
import type { Change } from "../analysis/evidence.js";
import { hookModulePaths } from "../analysis/hook-setup.js";
import { imported, isSource, isTest, parseSource } from "../analysis/syntax.js";
import { filePath, LineError } from "../core.js";
import { git } from "../source.js";
import { workingChanges } from "./worktree.js";

// A named-file scan may see just the source of a split. Reconcile a possible
// loss against changed tests and their local setup before reporting it. Keep
// the extra paths out of the requested inventory, log and blocking policy.
export function relatedChanges(root: string, base: string, selected: Change[]) {
  const tests = selected.filter((c) => isTest(c.path));
  if (!tests.length) return [];
  try {
    const names = (...args: string[]) =>
      git(root, ["--no-lazy-fetch", "-c", "core.fsmonitor=false", ...args])
        .toString()
        .split("\0");
    const changed = new Set(
      [
        ...names(
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--no-relative",
          "--name-only",
          "-z",
          base,
          "--",
        ),
        ...names("ls-files", "-z", "--others", "--exclude-standard"),
      ].filter(isSource),
    );
    const seen = new Set(selected.map((c) => c.path));
    const related: Change[] = [];
    function load(paths: Iterable<string>) {
      const wanted = [...paths].filter((p) => changed.has(p) && !seen.has(p)).map((p) => filePath.parse(p));
      if (!wanted.length) return [];
      const fresh = workingChanges(root, base, wanted).changes.filter((c) => !seen.has(c.path));
      for (const change of fresh) seen.add(change.path);
      related.push(...fresh);
      return fresh;
    }
    // Include competing registrations. Reading just the first plausible
    // destination could make two identical copies look like a unique move.
    const other = load([...changed].filter(isTest));
    let sources = [...tests, ...other];
    // One hop for the installer and one for changed dependencies that can
    // invalidate it. Never execute target modules or read unchanged files.
    for (let depth = 0; depth < 2 && sources.length; depth++) {
      const modules = new Set<string>();
      for (const { path, before, after } of sources) {
        for (const text of [before, after]) {
          if (!text) continue;
          for (const target of imported(parseSource(path, text)).targets) {
            if (!/^\.\.?\//.test(target)) continue;
            for (const candidate of hookModulePaths(posix.join(posix.dirname(path), target)))
              modules.add(candidate);
          }
        }
      }
      sources = load(modules);
    }
    return related;
  } catch (error) {
    // Unsafe, missing or unreadable context cannot prove a move. Keep the
    // original scoped findings. Errors on selected files still fail the scan.
    if (
      error instanceof LineError ||
      error instanceof z.ZodError ||
      (error instanceof Error && "code" in error)
    )
      return [];
    throw error;
  }
}
