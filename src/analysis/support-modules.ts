import { posix } from "node:path";
import ts from "typescript";
import { hookModulePaths } from "./hook-setup.js";
import { exportNames, parseSource } from "./syntax.js";
import type { Change } from "./evidence.js";

export const aliasConfig = (path: string) => /(^|\/)(ts|js)config\.json$/.test(path);
export const mayForward = (body: string) => /\bexport\s*(?:\{|\/)/.test(body) && /\bfrom\b/.test(body);
export const runnerConfig = (path: string) =>
  /(^|\/)(?:package\.json|(?:jest|vitest|vite|rstest)\.config\.(?:[cm]?[jt]s|json))$/i.test(path);

type Mapping = { prefix: string; suffix: string; wildcard: boolean; paths: string[] };
function plainPath(value: string) {
  return value.length > 0 && value.length <= 1024 && !/^[\\/]|[:\\\0]/.test(value);
}

// Only accept literal, repository-local TypeScript path mappings. Do not guess
// a conventional alias or consult the machine's compiler plugins / node_modules.
function mappings(path: string, text: string): Mapping[] {
  const parsed = ts.parseConfigFileTextToJson(path, text);
  const options = parsed.config?.compilerOptions;
  if (parsed.error || !options?.paths || typeof options.paths !== "object") return [];
  const base = options.baseUrl ?? ".";
  if (typeof base !== "string" || !plainPath(base)) return [];
  const dir = posix.join(posix.dirname(path), base);
  const result: Mapping[] = [];
  for (const [key, values] of Object.entries(options.paths)) {
    if (!plainPath(key) || !Array.isArray(values) || !values.length) continue;
    const [prefix, suffix, more] = key.split("*");
    if (
      more !== undefined ||
      values.some((v) => typeof v !== "string" || !plainPath(v) || v.split("*").length > 2)
    )
      continue;
    result.push({
      prefix: prefix!,
      suffix: suffix ?? "",
      wildcard: suffix !== undefined,
      paths: values.map((v) => posix.join(dir, v)),
    });
  }
  return result.sort(
    (a, b) => Number(a.wildcard) - Number(b.wildcard) || b.prefix.length - a.prefix.length,
  );
}

export function moduleResolver(
  paths: ReadonlySet<string>,
  files: Change[],
  side: "before" | "after",
  candidates: (base: string) => Iterable<string> = hookModulePaths,
) {
  const configs = new Map<string, Mapping[]>();
  for (const file of files) {
    if (aliasConfig(file.path) && file[side] !== undefined)
      configs.set(file.path, mappings(file.path, file[side]));
  }
  const cache = new Map<string, Mapping[]>();
  function nearest(dir: string): Mapping[] {
    const saved = cache.get(dir);
    if (saved) return saved;
    let current = dir;
    for (;;) {
      const found =
        configs.get(posix.join(current, "tsconfig.json")) ??
        configs.get(posix.join(current, "jsconfig.json"));
      if (found || current === "." || current === "/" || current === "..") {
        cache.set(dir, found ?? []);
        return found ?? [];
      }
      current = posix.dirname(current);
    }
  }
  function bases(path: string, name: string) {
    if (!plainPath(name)) return [];
    const dir = posix.dirname(path);
    if (/^\.\.?\//.test(name)) return [posix.join(dir, name)];
    if (!configs.size) return [];
    const match = nearest(dir).find((m) =>
      m.wildcard
        ? name.startsWith(m.prefix) &&
          name.endsWith(m.suffix) &&
          name.length >= m.prefix.length + m.suffix.length
        : m.prefix === name,
    );
    if (!match) return [];
    const capture = name.slice(match.prefix.length, name.length - match.suffix.length);
    return match.paths.map((p) => posix.normalize(p.replace("*", () => capture)));
  }
  return (path: string, name: string) => {
    const found = new Set<string>();
    for (const base of bases(path, name)) {
      if (base === ".." || base.startsWith("../") || /(^|\/)node_modules\//.test(base)) continue;
      for (const item of candidates(base)) if (paths.has(item)) found.add(item);
    }
    return [...found];
  };
}

type Link = { specifier: string; name: string };
// Read explicit value re-exports only. Star exports, conflicting definitions
// and type-only declarations cannot establish an unambiguous value binding.
function forwards(path: string, text: string) {
  const source = parseSource(path, text);
  const names = new Map<string, Link | null>();
  for (const statement of source.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.isTypeOnly ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    )
      continue;
    for (const item of statement.exportClause.elements) {
      if (item.isTypeOnly) continue;
      const name = item.name.text;
      names.set(
        name,
        names.has(name)
          ? null
          : { specifier: statement.moduleSpecifier.text, name: (item.propertyName ?? item.name).text },
      );
    }
  }
  if (names.size) {
    const seen = new Set<string>();
    for (const { name, node } of exportNames(source)) {
      // Only collisions with a forwarded value can disqualify that link.
      // Ordinary functions can legally have several overload signatures.
      if (
        !names.has(name) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        (ts.isExportDeclaration(node) && node.isTypeOnly)
      )
        continue;
      if (seen.has(name)) names.set(name, null);
      seen.add(name);
    }
  }
  return names;
}

export function importedValue<T>(
  targets: Map<string, Map<string, T>>,
  paths: ReadonlySet<string>,
  files: Change[],
  side: "before" | "after",
  uncertain?: (path: string) => void,
) {
  const resolve = moduleResolver(paths, files, side);
  const sources = new Map(files.map((f) => [f.path, f[side]]));
  const barrels = new Map<string, ReturnType<typeof forwards>>();
  function forwarding(source: string, name: string) {
    const body = sources.get(source);
    if (!body || !mayForward(body)) return;
    let links = barrels.get(source);
    if (!links) barrels.set(source, (links = forwards(source, body)));
    return links.get(name);
  }
  function get(path: string, specifier: string, name: string, seen = new Set<string>()): T | undefined {
    const candidates = resolve(path, specifier);
    if (candidates.length !== 1) {
      for (const item of candidates) {
        if (targets.get(item)?.has(name)) uncertain?.(item);
        else if (forwarding(item, name) !== undefined) {
          for (const target of targets.keys()) uncertain?.(target);
          break;
        }
      }
      return;
    }
    const source = candidates[0]!;
    const value = targets.get(source)?.get(name);
    if (value) return value;
    const link = forwarding(source, name);
    if (link === undefined) return;
    if (!link || seen.has(source) || seen.size >= 4) {
      for (const item of targets.keys()) uncertain?.(item);
      return;
    }
    seen.add(source);
    return get(source, link.specifier, link.name, seen);
  }
  return get;
}
