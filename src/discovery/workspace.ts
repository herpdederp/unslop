import { posix } from "node:path";
import ts from "typescript";
import { digest, filePath, type Tree } from "../core.js";
import { isSource } from "../analysis/syntax.js";
import { resolveFrom } from "../analysis/syntax.js";
import { readBlobs } from "../source.js";
import { testAsset, type Revision } from "../review/project.js";
import type { Receipt } from "./model.js";

export type Resolve = (path: string, specifier: string) => string | undefined;
type Json = Record<string, unknown>;
const object = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
const paths = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const forbidden =
  /(?:^|\/)(?:node_modules|dist|coverage|vendor|build|\.next|\.git|\.env[^/]*|\.unslop[^/]*)(?:\/|$)|(?:\.min\.js|\.generated\.[cm]?[jt]sx?)$/i;
const safe = (p: string) => filePath.safeParse(p).success && !forbidden.test(p);
function relative(dir: string, part: string) {
  if (!part || /^[\\/]|[:\\\x00]/.test(part)) return;
  const p = posix.join(dir, part);
  if (p === ".." || p.startsWith("../") || p.startsWith("/")) return;
  return p;
}
function match(key: string, name: string) {
  const i = key.indexOf("*");
  if (i < 0) return key === name ? "" : undefined;
  if (
    key.lastIndexOf("*") !== i ||
    !name.startsWith(key.slice(0, i)) ||
    !name.endsWith(key.slice(i + 1)) ||
    name.length < key.length - 1
  )
    return;
  return name.slice(i, name.length - (key.length - i - 1));
}
function mappings(keys: string[], name: string) {
  return keys
    .filter((k) => match(k, name) !== undefined)
    .sort((a, b) => Number(b === name) - Number(a === name) || b.length - a.length);
}
type Aliases = { base?: string; targets?: Map<string, string[]> };
function exportPaths(v: unknown, depth = 0): string[] {
  if (depth > 6) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap((t) => exportPaths(t, depth + 1));
  const map = object(v);
  if (!map) return [];
  return ["source", "import", "default", "require", "types"].flatMap((k) =>
    Object.hasOwn(map, k) ? exportPaths(map[k], depth + 1) : [],
  );
}

// Only read plain configuration from the pinned Git tree. The compiler never
// follows plugins, executes configs, walks node_modules or invokes a package manager.
export function resolver(
  available: Set<string>,
  metadata: Tree,
  counts: Record<string, number> = {},
): Resolve {
  const configs = new Map<string, Json>(),
    packages = new Map<string, { dir: string; pkg: Json } | null>();
  for (const [path, text] of Object.entries(metadata)) {
    const parsed = ts.parseConfigFileTextToJson(path, text);
    const pkg = object(parsed.config);
    if (parsed.error || !pkg) continue;
    if (posix.basename(path) !== "package.json") {
      configs.set(path, pkg);
      continue;
    }
    const name = pkg.name;
    if (typeof name === "string" && /^(?:@[\w.-]+\/)?[\w.-]+$/.test(name))
      packages.set(name, packages.has(name) ? null : { dir: posix.dirname(path), pkg });
  }
  const cache = new Map<string, Aliases>();
  function read(path: string, seen: Set<string>): Aliases {
    const prev = cache.get(path);
    if (prev) return prev;
    const config = configs.get(path);
    if (!config || seen.size > 10 || seen.has(path)) return {};
    seen.add(path);
    const dir = posix.dirname(path);
    let aliases: Aliases = {};
    for (const parent of typeof config.extends === "string" ? [config.extends] : paths(config.extends)) {
      if (!parent.startsWith(".")) continue;
      const target = relative(dir, parent);
      if (target)
        aliases = { ...aliases, ...read(target.endsWith(".json") ? target : target + ".json", seen) };
    }
    const options = object(config.compilerOptions);
    if (typeof options?.baseUrl === "string") aliases.base = relative(dir, options.baseUrl);
    const map = object(options?.paths);
    if (map) {
      aliases.targets = new Map();
      for (const [k, v] of Object.entries(map))
        aliases.targets.set(
          k,
          paths(v).flatMap((p) => relative(aliases.base ?? dir, p) ?? []),
        );
    }
    cache.set(path, aliases);
    return aliases;
  }
  function nearest(dir: string) {
    for (;;) {
      for (const name of ["tsconfig.json", "jsconfig.json"]) {
        const path = posix.join(dir, name);
        if (configs.has(path)) return read(path, new Set());
      }
      if (dir === ".") return {};
      dir = posix.dirname(dir);
    }
  }
  function file(path?: string) {
    if (!path) return;
    if (available.has(path)) return path;
    const stem = path.replace(/\.[cm]?jsx?$/, "");
    for (const base of [stem, posix.join(stem, "index")]) {
      for (const ext of [
        ".ts",
        ".tsx",
        ".mts",
        ".cts",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".d.ts",
        ".d.mts",
        ".d.cts",
      ]) {
        if (available.has(base + ext)) return base + ext;
      }
    }
    return;
  }
  function lookup(dir: string, spec: string): [string, string] | undefined {
    if (!spec || spec.length > 1024 || /^[\\/]|[:\\\0]/.test(spec)) return;
    if (spec.startsWith(".")) {
      const found = file(relative(dir, spec));
      return found ? ["relative", found] : undefined;
    }
    const aliases = nearest(dir);
    if (aliases.targets) {
      const key = mappings([...aliases.targets.keys()], spec)[0];
      if (key) {
        for (const pattern of aliases.targets.get(key)!) {
          const path = file(
            relative(
              ".",
              pattern.replace("*", () => match(key, spec)!),
            ),
          );
          if (path) return ["paths", path];
        }
        return;
      }
    }
    if (aliases.base) {
      const path = file(relative(aliases.base, spec));
      if (path) return ["baseUrl", path];
    }
    if (spec.startsWith("@/")) {
      const path = file(relative("src", spec.slice(2)));
      if (path) return ["conventional", path];
    }
    const name = spec
      .split("/")
      .slice(0, spec.startsWith("@") ? 2 : 1)
      .join("/");
    const workspace = packages.get(name);
    if (!workspace) return;
    const { dir: base, pkg } = workspace;
    const sub = "." + spec.slice(name.length);
    const map = object(pkg.exports);
    let entries: string[] = [];
    if (map && Object.keys(map).some((k) => k.startsWith("."))) {
      const key = mappings(Object.keys(map), sub)[0];
      if (!key) return;
      entries = exportPaths(map[key]).map((path) => path.replace("*", () => match(key, sub)!));
    } else if (sub === ".") {
      entries = exportPaths(pkg.exports);
    }
    if (sub === ".") {
      if (typeof pkg.source === "string") entries.unshift(pkg.source);
      if (pkg.exports === undefined)
        entries.push(
          ...[pkg.module, pkg.main, "./index", pkg.types, pkg.typings].flatMap((x) =>
            typeof x === "string" ? [x] : [],
          ),
        );
    } else if (pkg.exports === undefined) entries.push(sub);
    for (const e of entries) {
      const p = relative(base, e);
      if (!p || (base !== "." && !p.startsWith(base + "/"))) continue;
      const path = file(p);
      if (path) return ["workspace", path];
    }
    return;
  }
  const memo = new Map<string, string | undefined>();
  return (from, spec) => {
    const dir = posix.dirname(from),
      key = dir + "\0" + spec;
    if (memo.has(key)) return memo.get(key);
    const found = lookup(dir, spec),
      kind = found?.[0] ?? "unresolved";
    counts[kind] = (counts[kind] ?? 0) + 1;
    memo.set(key, found?.[1]);
    return found?.[1];
  };
}

export function workspace(
  repo: string,
  rev: Revision,
  tree: Tree,
  tests: Tree,
  include: (path: string) => boolean,
  crossScope: boolean,
  excluded: string[],
) {
  const ids: string[] = [],
    meta: Tree = Object.create(null),
    dependencies: Tree = Object.create(null);
  const roots = new Set(Object.keys(tree)),
    eligible = new Set(roots),
    skip = new Set(excluded);
  let bytes = 0,
    limited = false,
    errors = 0;
  const configs: string[] = [];
  for (const [path, e] of rev.entries) {
    if (!e.regular || !Number.isFinite(e.size) || e.size > 2_000_000 || skip.has(path)) continue;
    if (
      /(?:^|\/)(?:(?:ts|js)config(?:\.[^/]+)?|package)\.json$/.test(path) &&
      safe(path) &&
      !testAsset(path)
    ) {
      if (configs.length >= 4096 || bytes + e.size > 8 * 1024 * 1024) {
        limited = true;
        continue;
      }
      bytes += e.size;
      configs.push(path);
    } else if (
      (crossScope || include(path)) &&
      isSource(path) &&
      !testAsset(path) &&
      safe(path) &&
      (!include(path) || /\.d\.[cm]?ts$/.test(path))
    )
      eligible.add(path);
  }
  function load(paths: string[], dest: Tree) {
    for (let i = 0; i < paths.length; i += 100) {
      const part = paths.slice(i, i + 100);
      const blobs = readBlobs(
        repo,
        part.map((k) => rev.entries.get(k)!.id),
        true,
      );
      for (const k of part) {
        const id = rev.entries.get(k)!.id;
        ids.push(k);
        const value = blobs.get(id)!;
        if (value.startsWith("\u241fbase64:") || value.includes("\0")) {
          errors++;
          continue;
        }
        dest[k] = value;
      }
    }
  }
  load(configs, meta);
  const counts: Record<string, number> = {};
  const find = resolver(eligible, meta, counts);
  // Read only directly imported, bounded fixture data. Never add fixtures to
  // the compiler's runtime graph or substitute them for real dependencies.
  const fixtures: Tree = Object.create(null);
  if (Object.keys(tests).length) {
    const available: Tree = Object.create(null);
    for (const [path, entry] of rev.entries) {
      if (
        entry.regular &&
        entry.size <= 100_000 &&
        include(path) &&
        /(?:^|[./_-])(?:__fixtures__|fixtures?|test-data)(?:[./_-]|$)/i.test(path) &&
        (isSource(path) || path.endsWith(".json")) &&
        safe(path)
      )
        available[path] = "";
    }
    if (Object.keys(available).length) {
      const selected = new Set<string>();
      for (const [path, text] of Object.entries(tests)) {
        for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
          const k = resolveFrom(available, path, fileName);
          if (!k || selected.has(k)) continue;
          const size = rev.entries.get(k)!.size;
          if (selected.size >= 512 || bytes + size > 10 * 1024 * 1024) {
            limited = true;
            continue;
          }
          bytes += size;
          selected.add(k);
        }
      }
      load([...selected], fixtures);
    }
  }
  if (eligible.size > roots.size) {
    const seen = new Set(roots);
    let queue = [...roots, ...Object.keys(tests)];
    for (let depth = 0; queue.length; depth++) {
      const loaded = Object.keys(dependencies).length;
      const next: string[] = [];
      for (const path of queue) {
        const source = tree[path] ?? tests[path] ?? dependencies[path];
        if (!source) continue;
        for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
          const target = find(path, fileName);
          if (!target || seen.has(target)) continue;
          seen.add(target);
          const size = rev.entries.get(target)!.size;
          if (depth >= 12 || next.length + loaded >= 2000 || bytes + size > 24 * 1024 * 1024) {
            limited = true;
            continue;
          }
          bytes += size;
          next.push(target);
        }
      }
      load(next, dependencies);
      queue = next;
    }
  }
  const info: NonNullable<Receipt["scope"]["workspace"]> = {
    metadata: Object.keys(meta).length,
    dependencies: Object.keys(dependencies).length,
    bytes,
    limited,
    errors,
    resolutions: counts,
    sourceHash: digest(ids.map((k) => [k, rev.entries.get(k)!.id])),
  };
  const resolve: Resolve = (from, spec) => {
    const p = find(from, spec);
    return p && (roots.has(p) || Object.hasOwn(dependencies, p)) ? p : undefined;
  };
  return { info, dependencies, resolve, fixtures };
}
