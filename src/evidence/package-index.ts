import {
  manifestOwner,
  manifestSuffix as manifest,
  packageArea,
  packageChanges,
} from "../analysis/counts.js";
import type { Change } from "../analysis/evidence.js";
import { isSource } from "../analysis/syntax.js";
import { blobSizes, maxBlob, type Revision } from "../audit/history.js";
import { gitSha } from "../core.js";
import { git, readBlobs } from "../source.js";

const regular = (id?: string): id is string => !!id && !id.includes(":");

// Read immutable Git objects only. A manifest that just sets the module
// format is not a separate owner. Group aliases and bound the content reads.
function owningBlobs(repo: string, ids: Set<string>) {
  const owners = new Set<string>();
  let batch: string[] = [],
    bytes = 0;
  function flush() {
    for (const [id, text] of readBlobs(repo, batch, true)) if (manifestOwner(text)) owners.add(id);
    batch = [];
    bytes = 0;
  }
  for (const [id, size] of blobSizes(repo, [...ids])) {
    if (size > maxBlob) continue;
    if (bytes + size > maxBlob || batch.length >= 1024) flush();
    batch.push(id);
    bytes += size;
  }
  flush();
  return owners;
}

// A worktree check only needs the ancestor manifests of selected files.
// Keep path arguments literal and use a full listing if they would exceed
// the platform command-line budget.
export function workingAreas(repo: string, parent: string, changes: Change[]) {
  const candidates = new Set<string>();
  for (const { path } of changes) {
    for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1))
      candidates.add(path.slice(0, i) + manifest);
  }
  if (!candidates.size) return packageArea;
  const paths = [...candidates];
  const selection = paths.join(" ").length < 12000 ? paths : [];
  const { initial } = packageIndex(repo, parent, [], selection);
  return packageChanges(changes, initial).areaOf;
}

export function packageIndex(
  repo: string,
  parent: string | null,
  revisions: Revision[] = [],
  selected: string[] = [],
) {
  const manifests = new Map<string, string>();
  const paths = new Set<string>();
  if (parent) {
    const listing = git(repo, [
      "--no-lazy-fetch",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      gitSha.parse(parent),
      "--",
      ...selected,
    ]);
    for (const entry of listing.toString().split("\0")) {
      const tab = entry.indexOf("\t");
      if (tab < 0) continue;
      const path = entry.slice(tab + 1);
      if (isSource(path) || path.endsWith(".json")) paths.add(path);
      if (!path.endsWith(manifest) || !/^100(?:644|755) blob /.test(entry)) continue;
      manifests.set(path.slice(0, -manifest.length), entry.slice(12, tab));
    }
  }
  const ids = new Set(manifests.values());
  for (const row of revisions)
    for (const file of row.files)
      if (file.path.endsWith(manifest) && regular(file.after)) ids.add(file.after);
  const owners = owningBlobs(repo, ids);
  const initial = new Set([...manifests].filter(([, id]) => owners.has(id)).map(([dir]) => dir));
  let current = initial;
  // Walk the first-parent deltas. No new Git process is needed per landing.
  function advance(files: Revision["files"]) {
    const prior = current;
    const changed = new Map(files.map((f) => [f.path, f]));
    for (const { path, after } of files) {
      if (isSource(path) || path.endsWith(".json")) {
        if (after) paths.add(path);
        else paths.delete(path);
      }
      if (!path.endsWith(manifest)) continue;
      if (current === prior) current = new Set(prior);
      const dir = path.slice(0, -manifest.length);
      if (after && owners.has(after)) current.add(dir);
      else current.delete(dir);
    }
    const next = current;
    return {
      areaOf: (path: string) =>
        packageArea(path, changed.has(path) && !changed.get(path)?.after ? prior : next),
      exists: (path: string, side: "before" | "after") =>
        changed.has(path) ? !!changed.get(path)?.[side] : paths.has(path),
    };
  }
  return {
    initial,
    get current() {
      return current;
    },
    advance,
  };
}
