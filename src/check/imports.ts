import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { covers, parseManifest, requireThat, type Tree } from "../core.js";
import { hookModuleIndex } from "../analysis/hook-setup.js";
import { aliasConfig, moduleResolver } from "../analysis/support-modules.js";
import { packageDependencies } from "../analysis/surface.js";
import { lexicalBinding, productionSource, visit } from "../analysis/syntax.js";
import type { Issue, Site } from "./findings.js";

type Link = { spec: string; names: string[]; line: number; runtime: boolean; guarded: boolean };
function guardedLoad(spec: ts.Node) {
  const call = spec.parent;
  if (!ts.isCallExpression(call)) return false;
  const access = call.parent;
  if (
    ts.isPropertyAccessExpression(access) &&
    access.name.text === "catch" &&
    ts.isCallExpression(access.parent) &&
    access.parent.arguments.length > 0
  )
    return true;
  for (let p: ts.Node | undefined = call; p && !ts.isFunctionLike(p); p = p.parent) {
    if (ts.isBlock(p) && ts.isTryStatement(p.parent) && p.parent.tryBlock === p && p.parent.catchClause)
      return true;
  }
  return false;
}
export function links(file: ts.SourceFile) {
  const imports: Link[] = [];
  const ambient: string[] = [];
  let dynamic = false;
  function add(spec: ts.Expression | undefined, names: string[], runtime: boolean) {
    if (!spec || !ts.isStringLiteralLike(spec)) {
      dynamic = true;
      return;
    }
    imports.push({
      spec: spec.text,
      names,
      runtime,
      guarded: guardedLoad(spec),
      line: file.getLineAndCharacterOfPosition(spec.getStart(file)).line + 1,
    });
  }
  visit(file, (n) => {
    if (ts.isModuleDeclaration(n) && ts.isStringLiteral(n.name)) {
      ambient.push(n.name.text);
    } else if (ts.isImportDeclaration(n)) {
      const c = n.importClause,
        bindings = c?.namedBindings;
      const names = c?.name ? ["default"] : [];
      let runtime = !c || !!c.name;
      if (bindings && ts.isNamespaceImport(bindings)) {
        names.push("*");
        runtime = true;
      } else if (bindings) {
        runtime ||= !bindings.elements.length || bindings.elements.some((e) => !e.isTypeOnly);
        for (const e of bindings.elements) names.push((e.propertyName ?? e.name).text);
      }
      add(n.moduleSpecifier, names, runtime && !c?.isTypeOnly);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      const named =
        n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements : undefined;
      add(
        n.moduleSpecifier,
        named?.map((e) => (e.propertyName ?? e.name).text) ?? ["*"],
        !n.isTypeOnly && (!named?.length || named.some((e) => !e.isTypeOnly)),
      );
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      add(n.moduleReference.expression, ["*"], !n.isTypeOnly);
    } else if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument)) {
      add(n.argument.literal, ["*"], false);
    } else if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require" && !lexicalBinding(n.expression)))
    ) {
      add(n.arguments[0], ["*"], true);
    }
  });
  return { imports, dynamic, ambient };
}

const manifest = z
  .object({
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.unknown()).optional(),
    devDependencies: z.record(z.string(), z.unknown()).optional(),
    scripts: z.record(z.string(), z.string()).optional(),
    main: z.unknown(),
    module: z.unknown(),
    exports: z.unknown(),
    bin: z.unknown(),
    types: z.unknown(),
  })
  .partial();
export const packageFile = (p: string) => /(^|\/)package\.json$/.test(p);

function packages(tree: Tree) {
  const packages = new Map<
    string,
    {
      path: string;
      name?: string;
      declared: Set<string>;
      candidates: Set<string>;
      entries: Set<string>;
      scripts: string;
    }
  >();
  for (const [path, body] of Object.entries(tree)) {
    if (!packageFile(path)) continue;
    const pkg = manifest.parse(parseManifest(body));
    const dir = posix.dirname(path);
    const entries = new Set<string>();
    function entry(value: unknown) {
      if (typeof value === "string" && !value.includes("*")) {
        const stem = value.replace(/^\.\//, "").replace(/\.[cm]?[jt]sx?$/, "");
        entries.add(posix.join(dir, stem));
        const fromBuild = stem.replace(/^(?:dist|lib|build)\//, "");
        entries.add(posix.join(dir, fromBuild));
        entries.add(posix.join(dir, "src", fromBuild));
      } else if (value && typeof value === "object") {
        for (const name of Object.values(value)) entry(name);
      }
    }
    for (const key of ["main", "module", "exports", "bin", "types"] as const) entry(pkg[key]);
    packages.set(dir, {
      path,
      name: pkg.name,
      entries,
      scripts: Object.values(pkg.scripts ?? {}).join("\n"),
      declared: new Set(packageDependencies(body)),
      candidates: new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]),
    });
  }
  return packages;
}

function nearest<T>(items: Map<string, T>, path: string) {
  for (let dir = posix.dirname(path); ;) {
    const item = items.get(dir);
    if (item || dir === "." || dir === "/") return item;
    dir = posix.dirname(dir);
  }
}

function packageName(spec: string) {
  if (isBuiltin(spec) || /[\\:?#\s]/.test(spec)) return;
  const name = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?=\/|$)/i.exec(spec)?.[0];
  return name && !isBuiltin(name) ? name : undefined;
}

function matchesModule(pattern: string, spec: string) {
  const [left = "", right] = pattern.split("*");
  return right === undefined
    ? pattern === spec
    : spec.startsWith(left) && spec.endsWith(right) && spec.length >= left.length + right.length;
}

function configs(tree: Tree) {
  const aliases = new Map<string, { base?: string; keys: string[]; inherited: boolean }>();
  for (const [path, text] of Object.entries(tree)) {
    if (!aliasConfig(path)) continue;
    const parsed = ts.parseConfigFileTextToJson(path, text);
    requireThat(!parsed.error && parsed.config, "invalid-project-config");
    const opts = parsed.config.compilerOptions,
      dir = posix.dirname(path);
    if (aliases.has(dir) && path.endsWith("jsconfig.json")) continue;
    aliases.set(dir, {
      base: typeof opts?.baseUrl === "string" ? posix.join(dir, opts.baseUrl) : undefined,
      keys: Object.keys(opts?.paths ?? {}),
      inherited: !!parsed.config.extends,
    });
  }
  return aliases;
}

type Module = ReturnType<typeof links> & { exports: { name: string; line: number }[] };
function reference(files: Map<string, Site[]>, path: string, from: Site) {
  const sites = files.get(path) ?? [];
  sites.push(from);
  files.set(path, sites);
}

// Index every source in the snapshot. A deletion in one file can orphan an
// unchanged module, export or package elsewhere. Absence is review evidence.
export function inventory(tree: Tree, modules: Map<string, Module>, entries: string[]) {
  const issues: Issue[] = [];
  const roots = new Set<string>(),
    paths = new Set(modules.keys());
  const index = hookModuleIndex(paths);
  const resolve = moduleResolver(
    paths,
    Object.entries(tree)
      .filter(([p]) => aliasConfig(p))
      .map(([path, before]) => ({ path, before })),
    "before",
    index,
  );
  const manifests = packages(tree),
    aliases = configs(tree);
  const workspace = new Set([...manifests.values()].map((pkg) => pkg.name));
  const ambient = new Set([...modules.values()].flatMap((m) => m.ambient));
  const wildcards = [...ambient].filter((name) => name.includes("*"));
  const incoming = new Map<string, Site[]>(),
    edges = new Map<string, Set<string>>();
  const packagesUsed = new Map<string, Site[]>();
  const imports = new Map<string, Issue>();
  let dynamic = 0;
  for (const [path, file] of modules) {
    const pkg = nearest(manifests, path),
      config = nearest(aliases, path);
    const stem = path.replace(/\.[cm]?[jt]sx?$/, "");
    const local = posix.relative(posix.dirname(pkg?.path ?? "package.json"), path);
    if (
      !productionSource(path) ||
      covers(path, entries) ||
      pkg?.entries.has(stem) ||
      /^(?:src\/)?(?:index|main|app|server|worker|cli|entry|client)\.[cm]?[jt]sx?$/i.test(local) ||
      pkg?.scripts.includes(local)
    )
      roots.add(path);
    if (file.dynamic) dynamic++;
    const outgoing = new Set<string>();
    edges.set(path, outgoing);
    for (const { spec, names, line, runtime, guarded } of file.imports) {
      const targets = resolve(path, spec);
      if (!targets.length && config?.base && !spec.startsWith(".")) {
        targets.push(...index(posix.join(config.base, spec)));
      }
      if (targets.length) {
        for (const target of targets) {
          if (path === target) continue;
          outgoing.add(target);
          for (const name of targets.length !== 1 ? ["*"] : names.length ? names : [""])
            reference(incoming, target, { path, line, name });
        }
        continue;
      }
      const dep = packageName(spec);
      if (!dep || !pkg || dep === pkg.name) continue;
      const alias = config?.keys.some((key) => matchesModule(key, spec));
      if (alias) continue;
      reference(packagesUsed, pkg.path + "#" + dep, { path, line });
      if (pkg.declared.has(dep) || !runtime || !productionSource(path)) continue;
      const uncertain =
        guarded ||
        workspace.has(dep) ||
        !!config?.inherited ||
        !!config?.base ||
        ambient.has(spec) ||
        wildcards.some((key) => matchesModule(key, spec));
      const key = path + "#" + dep;
      if (!imports.has(key) || (imports.get(key)?.uncertain && !uncertain))
        imports.set(key, {
          kind: "undeclared-import",
          path,
          line,
          output: dep,
          manifest: pkg.path,
          uncertain,
          reason:
            "A runtime import is absent from " +
            pkg.path +
            "." +
            (uncertain ? " Check optional loading, ambient declarations or workspace resolution." : ""),
        });
    }
  }
  issues.push(...imports.values());
  const reachable = new Set(roots);
  for (const path of reachable) for (const target of edges.get(path) ?? []) reachable.add(target);
  const hasRoot = [...roots].some(productionSource);
  for (const [path, file] of modules) {
    if (roots.has(path)) continue;
    const callers = incoming.get(path) ?? [];
    if (!callers.length || (hasRoot && !reachable.has(path))) {
      issues.push({
        kind: "unused-file",
        path,
        output: path,
        uncertain: true,
        reason: callers.length
          ? "No static path from a recognized entry point reaches this file."
          : "No static local import or recognized entry point references this file.",
      });
      continue;
    }
    const used = new Set(callers.map((c) => c.name));
    if (used.has("*")) continue;
    for (const { name, line } of file.exports) {
      if (!name || used.has(name) || name.startsWith("* from ")) continue;
      issues.push({
        kind: "unused-export",
        path,
        line,
        output: name,
        uncertain: true,
        reason: "No named import or re-export in the project uses this export.",
      });
      used.add(name);
    }
  }
  for (const pkg of manifests.values())
    for (const dep of pkg.candidates) {
      if (packagesUsed.has(pkg.path + "#" + dep) || pkg.scripts.includes(dep)) continue;
      issues.push({
        kind: "unused-dependency",
        path: pkg.path,
        output: dep,
        uncertain: true,
        reason: "No literal import or package script in this package references the dependency.",
      });
    }
  return { issues, incoming, packagesUsed, dynamic, entries: [...roots].filter(productionSource) };
}
