import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { digest, nonce, requireThat, sha256 } from "../core.js";
import type { TestLookup } from "../analysis/test-support.js";
import type { Report } from "../evidence/check.js";
import { requireExternal } from "../evidence/profile.js";

type Checks = Pick<Report, "counts" | "findings">;
type Signal = { kind: string; signal: string };
type Entry<T> = { value: T; imported: boolean };
type Stored = { checks: Entry<Checks>; revisits: Record<string, Entry<Signal[]>> };
const limit = 32 * 1024 * 1024;

// Unchanged callers come from an immutable parent, but a partial clone
// may gain or lose their blobs. An empty target set checks availability
// without returning consumer source. Never cache partial caller evidence.
function reusable<T>(entry: Entry<T> | undefined, lookup: TestLookup) {
  return entry && (!entry.imported || !lookup(new Set()).incomplete) ? entry.value : undefined;
}

function capture<T>(
  lookup: TestLookup,
  compute: (lookup: TestLookup) => T,
  save: (entry: Entry<T>) => void,
) {
  let imported = false,
    partial = false;
  const value = compute((targets) => {
    imported = true;
    const result = lookup(targets);
    partial ||= !!result.incomplete;
    return result;
  });
  if (!partial) save({ value, imported });
  return value;
}

// Only derived evidence goes on disk. Git supplies the current file
// identities and content, so a partial clone still has to meet the same
// completeness checks, and later changes can close earlier findings.
export function auditCache(repo: string, directory: string) {
  requireThat(directory.trim(), "invalid-cache-directory");
  const target = resolve(directory);
  let ancestor = target;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    const next = dirname(ancestor);
    requireThat(next !== ancestor, "invalid-audit-cache");
    ancestor = next;
  }
  const parent = realpathSync.native(ancestor);
  requireExternal(repo, parent, "cache-must-be-outside-repository");
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(target);
  if (root !== parent) requireExternal(repo, root, "cache-must-be-outside-repository");
  const stats = { hits: 0, misses: 0, rechecks: 0 };
  function open(commit: string, namespace: string, inputs: unknown) {
    const key = digest([namespace, commit, inputs]);
    const path = join(root, "unslop-" + commit + "-" + key + ".json");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    let data: Stored | undefined;
    if (stat) {
      requireThat(stat.isFile() && stat.nlink === 1, "unsafe-audit-cache-entry");
      if (stat.size <= limit) {
        const text = readFileSync(path, "utf8");
        // A checksum detects accidental damage. As with a profile, the
        // directory itself must be controlled by the person running the audit.
        try {
          const { checksum, analysis, imported, revisits, data: old } = JSON.parse(text);
          if (analysis && checksum === sha256(key + JSON.stringify({ analysis, imported, revisits })))
            data = { checks: { value: analysis, imported }, revisits };
          else if (old && checksum === sha256(key + JSON.stringify(old))) data = old;
        } catch {
          // Treat damaged entries as cold and replace them on completion.
        }
      }
    }
    let dirty = false;
    let checks = data?.checks;
    const revisits = data?.revisits ?? {};
    return {
      check(lookup: TestLookup, compute: (lookup: TestLookup) => Checks) {
        const hit = reusable(checks, lookup);
        if (hit) {
          stats.hits++;
          return { checks: hit, cached: true };
        }
        stats.misses++;
        const value = capture(lookup, compute, ({ value, imported }) => {
          checks = { value: { counts: value.counts, findings: value.findings }, imported };
          dirty = true;
        });
        return { checks: value, cached: false };
      },
      revisit(
        path: string,
        before: string | undefined,
        after: string | undefined,
        parent: string | null,
        lookup: TestLookup,
        compute: (lookup: TestLookup) => Signal[],
      ) {
        const id = digest([path, before, after, parent]);
        const hit = reusable(revisits[id], lookup);
        if (hit) {
          stats.rechecks++;
          return hit;
        }
        return capture(lookup, compute, (entry) => {
          revisits[id] = entry;
          dirty = true;
        });
      },
      save() {
        if (!dirty || !checks) return;
        const data = { analysis: checks.value, imported: checks.imported, revisits };
        const text = JSON.stringify({ checksum: sha256(key + JSON.stringify(data)), ...data });
        if (Buffer.byteLength(text) > limit) return;
        const tmp = join(root, ".unslop-" + randomUUID() + ".tmp");
        writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
        try {
          renameSync(tmp, path);
        } catch (error) {
          unlinkSync(tmp);
          throw error;
        }
      },
    };
  }
  return Object.assign(open, {
    stats,
    bind(ruleset: string, profileDigest: string) {
      const prefix = digest({ version: 1, ruleset, profileDigest });
      return function cached<T>(kind: "landing" | "recheck", input: unknown, compute: () => T): T {
        const key = digest([prefix, kind, input]);
        const file = join(root, "unslop-" + key + ".json");
        const entry = lstatSync(file, { throwIfNoEntry: false });
        if (entry) {
          requireThat(
            entry.isFile() && entry.nlink === 1 && !entry.isSymbolicLink(),
            "invalid-cache-entry",
          );
          if (entry.size <= 64 * 1024 * 1024) {
            const saved = readFileSync(file, "utf8");
            try {
              const { analysis, checksum } = JSON.parse(saved);
              if (analysis && checksum === sha256(key + JSON.stringify(analysis))) {
                if (kind === "landing") stats.hits++;
                else stats.rechecks++;
                return analysis;
              }
            } catch {
              /* A partial or damaged entry is a miss. */
            }
          }
        }
        if (kind === "landing") stats.misses++;
        const analysis = compute();
        const encoded = JSON.stringify(analysis);
        if (Buffer.byteLength(encoded) < 64 * 1024 * 1024 - 128) {
          const tmp = file + "." + nonce() + ".tmp";
          const checksum = sha256(key + encoded);
          writeFileSync(tmp, JSON.stringify({ analysis, checksum }), { flag: "wx", mode: 0o600 });
          try {
            renameSync(tmp, file);
          } catch (error) {
            unlinkSync(tmp);
            throw error;
          }
        }
        return analysis;
      };
    },
  });
}

export type AuditCache = ReturnType<typeof auditCache>;
export type CachedAnalysis = ReturnType<AuditCache["bind"]>;
