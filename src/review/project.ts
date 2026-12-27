import ts from "typescript";
import { posix, resolve } from "node:path";
import { digest, filePath, gitSha, requireThat, sha256, unique, validTree, type Tree } from "../core.js";
import { git, readBlobs } from "../source.js";
import { workingChanges } from "../evidence/worktree.js";
import { gitTests } from "../evidence/test-context.js";
import { checkEvidence } from "../evidence/check.js";
import { supportShape, treeTests, type TestLookup } from "../analysis/test-support.js";
import { aliasConfig, moduleResolver } from "../analysis/support-modules.js";
import { imported, isSource, isTest, parseSource, resolveFrom } from "../analysis/syntax.js";
import type { Change } from "../analysis/evidence.js";

const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
const maxBytes = 64 * 1024 * 1024;
const maxFile = 4 * 1024 * 1024;
const text = (s: string) => !s.startsWith("\u241fbase64:") && !s.includes("\0");
export const testFile = (p: string) =>
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$)/i.test(p) &&
  !/\.d\.ts$/i.test(p);
// Fixtures and mocks are part of the observing suite. Moving them with the
// implementation instead can turn a harmless fixture edit into a regression.
export const testAsset = (p: string) =>
  isTest(p) ||
  /(?:^|\/)(?:__fixtures__|__mocks__|__snapshots__|__tests__|tests?|specs?)\/|\.snap$/i.test(p);
const allowed = (p: string) =>
  filePath.safeParse(p).success &&
  !/(?:^|\/)(?:node_modules|\.env(?:\..*)?|\.unslop[^/]*)(?:\/|$)/i.test(p) &&
  !/\.(?:pem|key|pfx)$/i.test(p);

type Entry = { id: string; size: number; value?: string; regular: boolean };
export type Revision = { version: string; entries: Map<string, Entry> };

export function revision(repo: string, ref: string): Revision {
  requireThat(ref && !/^[-]|\0|[\r\n]/.test(ref), "invalid-revision");
  const version = gitSha.parse(
    git(repo, [...offline, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])
      .toString()
      .trim(),
  );
  const listing = git(repo, [...offline, "ls-tree", "-r", "-l", "-z", "--full-tree", version]);
  const entries = new Map<string, Entry>();
  for (const row of new TextDecoder("utf-8", { fatal: true }).decode(listing).split("\0").filter(Boolean)) {
    const [, mode, sha, bytes, path] = /^(\d+) \w+ ([a-f0-9]{40}) +(\d+|-)\t(.+)$/s.exec(row) ?? [];
    requireThat(mode && sha && path, "invalid-git-entry");
    entries.set(path, { id: sha, size: Number(bytes), regular: mode === "100644" || mode === "100755" });
  }
  return { version, entries };
}

const readable = (entry: Entry) => entry.regular && entry.size <= maxFile;
// A project snapshot describes pinned inputs. Batch loads never populate the
// Revision entries: those retain only the diff and explicitly selected files.
export type Snapshot = {
  ids: Map<string, string>;
  unreadable: string[];
  batches: (paths: string[]) => Iterable<Tree>;
  read: (path: string) => string;
};

export function snapshot(repo: string, version: Revision, include: (path: string) => boolean): Snapshot {
  const ids = new Map<string, string>();
  const unreadable: string[] = [];
  for (const [path, entry] of version.entries) {
    if (!include(path)) continue;
    if (allowed(path) && readable(entry)) ids.set(path, entry.id);
    else unreadable.push(path);
  }

  function* batches(paths: string[]) {
    for (let i = 0; i < paths.length;) {
      const start = i;
      let bytes = 0;
      const needed: string[] = [];
      while (i < paths.length && i - start < 1024) {
        const path = paths[i]!;
        requireThat(ids.has(path), "unrelated-scanner-path");
        const entry = version.entries.get(path)!;
        if (bytes + entry.size > 16 * 1024 * 1024) break;
        bytes += entry.size;
        if (entry.value === undefined) needed.push(entry.id);
        i++;
      }
      const blobs = readBlobs(repo, needed, true);
      const batch: Tree = Object.create(null);
      for (let j = start; j < i; j++) {
        const path = paths[j]!;
        const entry = version.entries.get(path)!;
        const value = entry.value ?? blobs.get(entry.id)!;
        if (text(value)) batch[path] = value.replaceAll("\r\n", "\n");
      }
      yield batch;
    }
  }
  function read(path: string) {
    requireThat(ids.has(path), "unrelated-scanner-path");
    const entry = version.entries.get(path)!;
    const value = entry.value ?? readBlobs(repo, [entry.id], true).get(entry.id)!;
    return value.replaceAll("\r\n", "\n");
  }
  return { ids, unreadable, batches, read };
}

function load(repo: string, entries: Entry[]) {
  const needed = entries.filter((e) => e.value === undefined);
  requireThat(
    needed.every(readable) && needed.reduce((sum, e) => sum + e.size, 0) <= maxBytes,
    "oversized-review-input",
  );
  const blobs = readBlobs(
    repo,
    needed.map((e) => e.id),
    true,
  );
  for (const entry of needed) entry.value = blobs.get(entry.id)!;
}

export type Project = {
  repo: string;
  base: Revision;
  head: Revision;
  changes: Change[];
  omitted: string[];
  lookup?: TestLookup;
};

export function projectEvidence(p: Project) {
  // Git-backed projects read unchanged callers from the pinned parent. An
  // in-memory project supplies them directly alongside the changed inputs.
  function values(r: Revision) {
    return Object.fromEntries(
      [...r.entries].flatMap(([path, entry]) =>
        entry.regular && entry.value !== undefined ? [[path, entry.value]] : [],
      ),
    );
  }
  const lookup = p.lookup ?? treeTests(values(p.base), values(p.head));
  const callers = new Set<string>(),
    support = new Set<string>(),
    mixed = new Set<string>();
  const evidence = checkEvidence(p.changes, [], !!p.omitted.length, [], {
    lookup,
    caller: (path) => callers.add(path),
    support: ({ path, before, after }, inputs) => {
      if (testAsset(path)) return;
      const prior = supportShape(inputs.before, path, before, true);
      const current = supportShape(inputs.after, path, after, true);
      if (prior !== undefined && prior === current) support.add(path);
      else mixed.add(path);
    },
  });
  return { evidence, callers, support, mixed };
}
export function sourceFiles(p: Project, paths: string[]): Tree {
  const entries = paths.map((path) => {
    const entry = p.head.entries.get(path);
    requireThat(
      entry && isSource(path) && !testAsset(path) && allowed(path) && readable(entry),
      "invalid-production-target",
    );
    return entry;
  });
  load(p.repo, entries);
  requireThat(
    entries.every((e) => text(e.value!)),
    "binary-production-target",
  );
  return validTree(Object.fromEntries(paths.map((path, i) => [path, entries[i]!.value!])));
}
export function project(directory: string, from: string, to?: string): Project {
  const repo = git(resolve(directory), [...offline, "rev-parse", "--show-toplevel"])
    .toString()
    .trimEnd();
  const base = revision(repo, from);
  let head: Revision;
  if (to !== undefined) head = revision(repo, to);
  else {
    const { changes } = workingChanges(repo, base.version);
    const entries = new Map(base.entries);
    for (const { path, after } of changes) {
      if (after === undefined) entries.delete(path);
      else
        entries.set(path, {
          id: sha256(after),
          size: Buffer.byteLength(after),
          value: after,
          regular: true,
        });
    }
    head = {
      version: "worktree-" + digest([base.version, changes.map((c) => [c.path, entries.get(c.path)?.id])]),
      entries,
    };
  }
  const omitted: string[] = [];
  const changed = unique([...base.entries.keys(), ...head.entries.keys()])
    .sort()
    .filter((path) => {
      const a = base.entries.get(path),
        b = head.entries.get(path);
      if (a?.id === b?.id && a?.regular === b?.regular) return false;
      if (!allowed(path) || (a && !readable(a)) || (b && !readable(b))) {
        omitted.push(path);
        return false;
      }
      return true;
    });
  requireThat(changed.length <= 2000, "too-many-changes");
  load(
    repo,
    changed.flatMap((p) => [base.entries.get(p), head.entries.get(p)].filter((e) => e !== undefined)),
  );
  const changes: Change[] = [];
  for (const path of changed) {
    const before = base.entries.get(path)?.value,
      after = head.entries.get(path)?.value;
    if (!text(before ?? "") || !text(after ?? "")) omitted.push(path);
    else changes.push({ path, before, after });
  }
  return { repo, base, head, changes, omitted, lookup: gitTests(repo)(base.version) };
}

function indexOf(tests: Revision, implementation: Revision, asset = testAsset): Tree {
  const paths = new Set([...tests.entries.keys()].filter(asset));
  for (const path of implementation.entries.keys()) if (!asset(path)) paths.add(path);
  return Object.fromEntries([...paths].map((p) => [p, ""]));
}
// Read literal path mappings from the revision that owns the importing
// file. Never load a target's Vite plugins or execute a compiler config.
function resolution(repo: string, version: Revision, index: Tree) {
  const configs = [...version.entries].filter(
    ([path, e]) => aliasConfig(path) && allowed(path) && readable(e),
  );
  load(
    repo,
    configs.map(([, e]) => e),
  );
  const resolveAlias = moduleResolver(
    new Set(Object.keys(index)),
    configs.map(([path, e]) => ({ path, before: e.value })),
    "before",
  );
  return (path: string, name: string) => {
    const mapped = resolveAlias(path, name);
    if (mapped.length > 1) return null;
    if (name.startsWith(".")) return mapped[0] ?? resolveFrom(index, path, name);
    return (
      mapped[0] ??
      (name.startsWith("@/") ? resolveFrom(index, "index.ts", "./src/" + name.slice(2)) : undefined)
    );
  };
}

export type Graph = {
  files: Tree;
  tests: string[];
  links: Record<string, string[]>;
  aliases?: [from: string, name: string, target: string][];
  ambiguous?: string[];
  support?: string[];
  unresolved: string[];
  dynamic: string[];
};
export function graphHash(g: Graph) {
  return digest(
    g.aliases?.length || g.ambiguous?.length ? [g.files, g.aliases ?? [], g.ambiguous ?? []] : g.files,
  );
}

export function graph(
  repo: string,
  suite: Revision,
  source: Revision,
  selected: string[],
  generated: Tree = {},
  support: ReadonlySet<string> = new Set(),
): Graph {
  const asset = (path: string) => testAsset(path) || support.has(path);
  const index = indexOf(suite, source, asset);
  const suiteTarget = resolution(repo, suite, index);
  const productTarget = source === suite ? suiteTarget : resolution(repo, source, index);
  const aliases: NonNullable<Graph["aliases"]> = [],
    ambiguous: string[] = [];
  const tests = [...selected.filter((p) => suite.entries.has(p)), ...Object.keys(generated)];
  const files: Tree = Object.create(null);
  const links: Record<string, string[]> = Object.create(null);
  const dynamic = new Set<string>(),
    unresolved = new Set<string>();
  let pending = unique(tests),
    bytes = 0;
  while (pending.length) {
    const entries = pending.map((path) => {
      requireThat(allowed(path), "unsafe-suite-path");
      if (Object.hasOwn(generated, path)) {
        requireThat(!Object.hasOwn(index, path), "generated-test-collision");
        return {
          id: "generated",
          regular: true,
          size: Buffer.byteLength(generated[path]!),
          value: generated[path]!,
        };
      }
      const entry = (asset(path) ? suite : source).entries.get(path);
      requireThat(entry && readable(entry), "unsupported-suite-file");
      return entry;
    });
    bytes += entries.reduce((sum, e) => sum + e.size, 0);
    requireThat(bytes <= maxBytes && pending.length + Object.keys(files).length <= 2000, "suite-too-large");
    load(repo, entries);
    const next = new Set<string>();
    for (const [i, path] of pending.entries()) {
      const value = entries[i]!.value!;
      requireThat(text(value), "binary-suite-file");
      files[path] = value;
      if (!isSource(path)) continue;
      const imports = imported(parseSource(path, value));
      if (imports.dynamic) dynamic.add(path);
      const resolved: string[] = [];
      for (const name of imports.targets) {
        const p = (asset(path) ? suiteTarget : productTarget)(path, name);
        if (p) {
          if (!name.startsWith(".")) aliases.push([path, name, p]);
          next.add(p);
          resolved.push(p);
        } else if (p === null) {
          ambiguous.push(path + " → " + name);
          unresolved.add(path + " → " + name);
        } else if (name.startsWith(".") || name.startsWith("@/") || name.startsWith("/"))
          unresolved.add(path + " → " + name);
      }
      links[path] = unique(resolved).sort();
      const snapshot = posix.join(posix.dirname(path), "__snapshots__", posix.basename(path) + ".snap");
      if (isTest(path) && suite.entries.has(snapshot)) next.add(snapshot);
    }
    pending = [...next].filter((p) => !Object.hasOwn(files, p));
  }
  return {
    files: validTree(files),
    tests,
    links,
    ...(support.size && { support: [...support].filter((path) => Object.hasOwn(files, path)) }),
    ...(aliases.length && { aliases }),
    ...(ambiguous.length && { ambiguous }),
    unresolved: [...unresolved],
    dynamic: [...dynamic],
  };
}

export function reachable(g: Graph, roots: string[]) {
  const paths = new Set(roots);
  for (const p of paths) for (const dependency of g.links[p] ?? []) paths.add(dependency);
  return [...paths]
    .filter((p) => isSource(p) && !testAsset(p) && !g.support?.includes(p) && !/\.d\.[cm]?ts$/.test(p))
    .sort();
}

// A literal test table might also supply the product. Walk production imports
// through re-exports, allowing a pure barrel between the test and its data.
export function mixedSupport(g: Graph, mixed: ReadonlySet<string>) {
  const uncertain = [...mixed].filter((path) => Object.hasOwn(g.files, path));
  if (!g.support?.length) return uncertain;
  const product = new Set<string>();
  for (const [path, links] of Object.entries(g.links)) {
    if (!links.length || testAsset(path) || g.support.includes(path)) continue;
    const source = parseSource(path, g.files[path]!);
    if (source.statements.every((s) => ts.isExportDeclaration(s) && s.moduleSpecifier)) continue;
    product.add(path);
  }
  for (const path of product) for (const dep of g.links[path] ?? []) if (!testAsset(dep)) product.add(dep);
  return [...uncertain, ...g.support.filter((path) => product.has(path))];
}

// Include replacement checks in other files. A bounded scan of literal imports
// is a lead, never evidence that there are no other tests of this behavior.
export function selectTests(
  p: Project,
  explicit: string[] = [],
  targets: string[] = [],
  limit = 12,
  callers?: ReadonlySet<string>,
) {
  const primary = explicit.length ? unique(explicit) : p.changes.map((c) => c.path).filter(testFile);
  requireThat(
    primary.every((path) => isTest(path) && (p.base.entries.has(path) || p.head.entries.has(path))),
    "invalid-test-selection",
  );
  requireThat(primary.length <= limit, "select-fewer-tests");
  const direct = new Set(targets);
  for (const version of [p.base, p.head]) {
    const g = graph(p.repo, version, version, primary);
    for (const test of primary)
      for (const path of g.links[test] ?? []) if (!testAsset(path) && isSource(path)) direct.add(path);
  }
  if (!direct.size && !primary.length) {
    for (const { path } of p.changes) if (isSource(path) || testAsset(path)) direct.add(path);
  }
  const related = new Set([...(callers ?? [])].filter((path) => testFile(path) && !primary.includes(path)));
  const skipped = new Set<string>();
  if (direct.size)
    for (const version of [p.base, p.head]) {
      const index = indexOf(version, version);
      const target = resolution(p.repo, version, index);
      let bytes = 0;
      const candidates = [...version.entries].filter(([path, entry]) => {
        if (!testFile(path) || primary.includes(path)) return false;
        if (!allowed(path) || !readable(entry) || bytes + entry.size > maxBytes) {
          skipped.add(path);
          return false;
        }
        bytes += entry.size;
        return true;
      });
      load(
        p.repo,
        candidates.map(([, entry]) => entry),
      );
      for (const [path, entry] of candidates) {
        if (!text(entry.value!)) {
          skipped.add(path);
          continue;
        }
        const { importedFiles } = ts.preProcessFile(entry.value!, true, true);
        if (importedFiles.some((item) => direct.has(target(path, item.fileName) ?? ""))) related.add(path);
      }
    }
  const order = [...primary, ...[...related].sort()];
  // A user-specified test list is also an execution boundary. Surface
  // alternative coverage outside that list without running extra files.
  const count = explicit.length ? primary.length : limit;
  return {
    selected: order.slice(0, count),
    primary,
    related: [...related].sort(),
    unselected: order.slice(count),
    unscanned: [...skipped].sort(),
  };
}
