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
import { digest, requireThat, sha256 } from "../core.js";
import type { TestLookup } from "../analysis/test-support.js";
import type { Report } from "../evidence/check.js";
import { requireExternal } from "../evidence/profile.js";
import { cachedTests, type CacheLookup, type Manifest, type ValidationStats } from "./dependencies.js";

type Checks = Pick<Report, "counts" | "findings">;
type Signal = { kind: string; signal: string };
type Request = { paths: string[]; purpose?: Parameters<TestLookup>[1] };
type Entry<T> = { value: T; requests: Request[] };
type Stored = { checks: Entry<Checks>; revisits: Record<string, Entry<Signal[]>> };
const limit = 32 * 1024 * 1024;

// Unchanged callers come from an immutable parent, but a partial clone
// may gain or lose their blobs. Recheck the original requests, including
// exact setup and snapshot paths. Never cache partial caller evidence.
function reusable<T>(entry: Entry<T> | undefined, lookup: CacheLookup) {
  return entry?.requests?.every((r) => {
    const paths = new Set(r.paths);
    return lookup.available ? lookup.available(paths, r.purpose) : !lookup(paths, r.purpose).incomplete;
  })
    ? entry.value
    : undefined;
}

function capture<T>(
  lookup: TestLookup,
  compute: (lookup: TestLookup) => T,
  save: (entry: Entry<T>) => void,
) {
  const requests: Request[] = [];
  let partial = false;
  const value = compute((targets, purpose) => {
    requests.push({ paths: [...targets], purpose });
    const result = lookup(targets, purpose);
    partial ||= !!result.incomplete;
    return result;
  });
  if (!partial) save({ value, requests });
  return value;
}

// Only derived evidence goes on disk. Git supplies the current file
// identities and content, so a partial clone still has to meet the same
// completeness checks, and later changes can close earlier findings.
export function auditCache(repo: string, directory: string) {
  requireThat(directory.trim(), "invalid-audit-cache");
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
  function read<T>(path: string, key: string) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat) {
      requireThat(stat.isFile() && stat.nlink === 1, "unsafe-audit-cache-entry");
      if (stat.size <= limit) {
        const text = readFileSync(path, "utf8");
        // A checksum detects accidental damage. As with a profile, the
        // directory itself must be controlled by the person running the audit.
        try {
          const parsed = JSON.parse(text) as { checksum: string; data: T };
          if (parsed.checksum === sha256(key + JSON.stringify(parsed.data))) return parsed.data;
        } catch {
          // Treat damaged entries as cold and replace them on completion.
        }
      }
    }
    return undefined;
  }
  function save(path: string, key: string, data: unknown) {
    const text = JSON.stringify({ checksum: sha256(key + JSON.stringify(data)), data });
    if (Buffer.byteLength(text) > limit) return;
    const tmp = join(root, ".unslop-" + randomUUID() + ".tmp");
    writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    try {
      renameSync(tmp, path);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
  }
  function derived<T>(inputs: unknown, compute: () => T) {
    const key = digest(inputs);
    const path = join(root, "unslop-flow-" + key + ".json");
    const stored = read<T>(path, key);
    if (stored !== undefined) return stored;
    const result = compute();
    save(path, key, result);
    return result;
  }
  const stats = { hits: 0, misses: 0, rechecks: 0 };
  const validation: ValidationStats = { batches: 0, objects: 0, manifestHits: 0, memoHits: 0, lookups: 0 };
  function tests(repository: string, namespace: string, rows: readonly { parent: string | null }[]) {
    const path = (key: string) => join(root, "unslop-dependencies-" + key + ".json");
    return cachedTests(
      repository,
      namespace,
      rows,
      {
        read: (key) => read<Manifest>(path(key), key),
        save: (key, data) => save(path(key), key, data),
      },
      validation,
    );
  }
  function open(commit: string, namespace: string, inputs: unknown) {
    const key = digest([namespace, commit, inputs]);
    const path = join(root, "unslop-" + commit + "-" + key + ".json");
    const data = read<Stored>(path, key);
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
        const value = capture(lookup, compute, ({ value, requests }) => {
          checks = { value: { counts: value.counts, findings: value.findings }, requests };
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
        save(path, key, { checks, revisits });
      },
    };
  }
  return Object.assign(open, { derived, stats, tests, validation });
}

export type AuditCache = ReturnType<typeof auditCache>;
