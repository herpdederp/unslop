import type { TestLookup } from "../analysis/test-support.js";
import { digest, gitSha } from "../core.js";
import { gitTests } from "../evidence/test-context.js";
import { git } from "../source.js";
import { maxBlob } from "./history.js";

// One checksummed cache file per immutable parent. The recursive tree walk
// is common to all requests, but each request needs its own set of blobs.
export type Manifest = { trees: string[]; requests: Record<string, string[]> };
type Store = {
  read: (key: string) => Manifest | undefined;
  save: (key: string, data: Manifest) => void;
};
export type CacheLookup = TestLookup & {
  available?: (...args: Parameters<TestLookup>) => boolean;
};
export type ValidationStats = {
  batches: number;
  objects: number;
  manifestHits: number;
  memoHits: number;
  lookups: number;
};

function valid(data: Manifest | undefined): data is Manifest {
  const ids = (values: string[]) =>
    Array.isArray(values) && values.every((id) => typeof id === "string" && /^[a-f0-9]{40}$/.test(id));
  return (
    !!data &&
    ids(data.trees) &&
    !!data.requests &&
    typeof data.requests === "object" &&
    !Array.isArray(data.requests) &&
    Object.entries(data.requests).every(([key, blobs]) => /^[a-f0-9]{64}$/.test(key) && ids(blobs))
  );
}

// Check each distinct object once in this audit, including root and nested
// trees. A missing object requires the normal lookup, which can recover
// partial evidence or report an unreadable tree. Never fetch missing data.
function validate(
  repo: string,
  parents: readonly { parent: string | null }[],
  load: (parent: string) => Manifest | undefined,
  stats: ValidationStats,
) {
  const ready = new Set<string>();
  const available = new Map<string, "tree" | "blob" | "missing">();
  const pending = new Set<string>();
  const group = new Map<string, Manifest>();
  function flush() {
    const ids = [...pending];
    for (let i = 0; i < ids.length; i += 4096) {
      const batch = ids.slice(i, i + 4096);
      const lines = git(
        repo,
        ["--no-lazy-fetch", "-c", "core.fsmonitor=false", "cat-file", "--batch-check"],
        Buffer.from(batch.join("\n") + "\n"),
      )
        .toString()
        .split("\n");
      stats.batches++;
      stats.objects += batch.length;
      for (const [n, id] of batch.entries()) {
        const [sha, kind, size] = lines[n]?.split(" ") ?? [];
        const matches = id.endsWith("^{tree}") ? gitSha.safeParse(sha).success : sha === id;
        const length = Number(size);
        const blob = kind === "blob" && Number.isSafeInteger(length) && length >= 0 && length <= maxBlob;
        available.set(id, matches && (kind === "tree" || blob) ? kind : "missing");
      }
    }
    for (const [parent, data] of group) {
      if (
        available.get(parent + "^{tree}") !== "tree" ||
        !data.trees.every((id) => available.get(id) === "tree")
      )
        continue;
      for (const [key, blobs] of Object.entries(data.requests))
        if (blobs.every((id) => available.get(id) === "blob")) ready.add(key);
    }
    group.clear();
    pending.clear();
  }
  let references = 0;
  for (const { parent } of parents) {
    if (!parent) continue;
    const data = load(parent);
    if (!data) continue;
    group.set(parent, data);
    pending.add(gitSha.parse(parent) + "^{tree}");
    for (const ids of [data.trees, ...Object.values(data.requests)]) {
      references += ids.length;
      for (const id of ids) if (!available.has(id)) pending.add(id);
    }
    // Bound even groups whose parents share nearly all their objects.
    if (references >= 100_000 || group.size >= 64) {
      flush();
      references = 0;
    }
  }
  flush();
  return ready;
}

export function cachedTests(
  repo: string,
  namespace: string,
  parents: readonly { parent: string | null }[],
  store: Store,
  stats: ValidationStats,
) {
  const file = (parent: string) => digest([namespace, parent]);
  function load(parent: string) {
    const data = store.read(file(parent));
    return valid(data) ? data : undefined;
  }
  const ready = validate(repo, parents, load, stats);
  // Neither successful nor failed availability checks survive this audit.
  // Rechecks must refer to the introducing parent, not the later revision.
  const memo = new Map<string, boolean>();
  const key = (parent: string, targets: ReadonlySet<string>, purpose: Parameters<TestLookup>[1]) =>
    digest([parent, purpose, [...targets].sort()]);
  const tests = gitTests(repo, (parent, targets, purpose, trees, blobs) => {
    const id = key(parent, targets, purpose);
    if (ready.has(id) || memo.get(id)) return;
    const data = load(parent) ?? { trees: [...trees], requests: {} };
    data.requests[id] = [...blobs];
    store.save(file(parent), data);
    memo.set(id, true);
  });
  return (parent: string | null, scoped = false): CacheLookup => {
    const lookup = tests(parent, scoped);
    if (!parent || scoped) return lookup;
    return Object.assign(lookup, {
      available(...args: Parameters<TestLookup>) {
        const id = key(parent, ...args);
        const previous = memo.get(id);
        if (previous !== undefined) {
          stats.memoHits++;
          return previous;
        }
        let complete = ready.has(id);
        if (complete) stats.manifestHits++;
        else {
          stats.lookups++;
          complete = !lookup(...args).incomplete;
        }
        memo.set(id, complete);
        return complete;
      },
    });
  };
}
