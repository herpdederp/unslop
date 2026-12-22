import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { covers, parseManifest, type Tree } from "../core.js";
import { hookModuleIndex } from "../analysis/hook-setup.js";
import { aliasConfig, moduleResolver } from "../analysis/support-modules.js";
import { packageDependencies } from "../analysis/surface.js";
import { lexicalBinding, productionSource, visit } from "../analysis/syntax.js";
import type { Issue, Site } from "./findings.js";

type Link = {
  spec: string;
  names: string[];
  line: number;
  runtime: boolean;
  guarded: boolean;
  // No binding is used as a value, so TypeScript drops the import on emit.
  erased: boolean;
};
// Treat every unrecognized position as a value. Only a use inside a type can
// be erased. The base class in an extends clause is a value.
function valueUse(id: ts.Identifier) {
  const p = id.parent;
  if (
    ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p) || ts.isPropertySignature(p)) &&
      p.name === id) ||
    (ts.isQualifiedName(p) && p.right === id)
  )
    return false;
  for (let n: ts.Node = p; !ts.isSourceFile(n); n = n.parent) {
    if (!ts.isExpressionWithTypeArguments(n)) {
      if (ts.isTypeNode(n)) return false;
      continue;
    }
    const clause = n.parent;
    return (
      !ts.isHeritageClause(clause) ||
      (clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent))
    );
  }
  return true;
}
function usedImports(file: ts.SourceFile) {
  const used = new Set<ts.Node>();
  visit(file, (n) => {
    if (!ts.isIdentifier(n) || ts.findAncestor(n, ts.isImportDeclaration)) return;
    const decl = lexicalBinding(n);
    if (decl && !used.has(decl) && valueUse(n)) used.add(decl);
  });
  return used;
}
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
  let used: Set<ts.Node> | undefined;
  function erased(clause: ts.ImportClause | undefined) {
    if (!clause || !/\.[cm]?tsx?$/i.test(file.fileName)) return false;
    const group = clause.namedBindings;
    const bindings: ts.Node[] = clause.name ? [clause] : [];
    if (group) bindings.push(...(ts.isNamespaceImport(group) ? [group] : group.elements));
    if (!bindings.length) return false;
    const values = (used ??= usedImports(file));
    return !bindings.some((b) => values.has(b));
  }
  function add(spec: ts.Expression | undefined, names: string[], runtime: boolean, unused = false) {
    if (!spec || !ts.isStringLiteralLike(spec)) {
      dynamic = true;
      return;
    }
    imports.push({
      spec: spec.text,
      names,
      runtime,
      guarded: guardedLoad(spec),
      erased: unused,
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
      add(n.moduleSpecifier, names, runtime && !c?.isTypeOnly, erased(c));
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
    engines: z.unknown(),
  })
  .partial();
export const projectConfig = (p: string) => aliasConfig(p) || /(^|\/)tsconfig\.[^/]+\.json$/.test(p);
export const packageFile = (p: string) => /(^|\/)package\.json$/.test(p);

const groups = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "devDependencies",
  "bundledDependencies",
  "bundleDependencies",
];
export function readManifest(body: string) {
  try {
    const raw = parseManifest(body);
    const pkg = manifest.parse(raw);
    const declared = new Set(packageDependencies(body));
    // The editor supplies this module to every extension.
    if (pkg.engines && typeof pkg.engines === "object" && "vscode" in pkg.engines) declared.add("vscode");
    // A nested file can set only the module format or an entry point. Package
    // lookup continues in the parent directory, as it does in Node.
    return { pkg, declared, owns: pkg.name !== undefined || groups.some((key) => Object.hasOwn(raw, key)) };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError || error instanceof TypeError) return;
    throw error;
  }
}

function packages(tree: Tree) {
  const invalid = new Map<string, string>(),
    entryPoints = new Set<string>(),
    markers = new Set<string>();
  const packages = new Map<
    string,
    {
      path: string;
      name?: string;
      declared: Set<string>;
      candidates: Set<string>;
      scripts: string;
    }
  >();
  for (const [path, body] of Object.entries(tree)) {
    if (!packageFile(path)) continue;
    const dir = posix.dirname(path);
    const data = readManifest(body);
    if (!data) {
      invalid.set(dir, path);
      continue;
    }
    const { pkg, declared, owns } = data;
    if (!owns) markers.add(dir);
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
    for (const name of entries) entryPoints.add(name);
    packages.set(dir, {
      path,
      name: pkg.name,
      scripts: Object.values(pkg.scripts ?? {}).join("\n"),
      declared,
      candidates: new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]),
    });
  }
  for (const dir of markers) if (dir !== "." && nearest(packages, dir)) packages.delete(dir);
  return { packages, invalid, entryPoints };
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

type Config = { compilerOptions?: Record<string, unknown>; extends?: unknown; references?: unknown };
function readConfig(path: string, text: string): Config | undefined {
  const parsed = ts.parseConfigFileTextToJson(path, text);
  return parsed.error || !parsed.config || typeof parsed.config !== "object" ? undefined : parsed.config;
}

// A solution file can leave its aliases to sibling configs, such as
// tsconfig.app.json. A reference to another directory covers other sources.
function siblings(tree: Tree, path: string, config: Config) {
  const dir = posix.dirname(path);
  if (!Array.isArray(config.references)) return [];
  return config.references.flatMap((ref: unknown) => {
    if (!ref || typeof ref !== "object" || !("path" in ref) || typeof ref.path !== "string") return [];
    const target = posix.join(dir, ref.path);
    return target !== path &&
      posix.dirname(target) === dir &&
      projectConfig(target) &&
      Object.hasOwn(tree, target)
      ? [target]
      : [];
  });
}

function configs(tree: Tree) {
  const aliases = new Map<
    string,
    { bases: string[]; keys: string[]; inherited: boolean; verbatim: boolean }
  >();
  const invalid = new Map<string, string>();
  const files: { path: string; before: string }[] = [];
  for (const [path, text] of Object.entries(tree)) {
    if (!aliasConfig(path)) continue;
    const dir = posix.dirname(path);
    if (path.endsWith("jsconfig.json") && Object.hasOwn(tree, posix.join(dir, "tsconfig.json"))) continue;
    const config = readConfig(path, text);
    if (!config) {
      invalid.set(dir, path);
      continue;
    }
    const parts = [config];
    for (const target of siblings(tree, path, config)) {
      const part = readConfig(target, tree[target]!);
      if (part) parts.push(part);
      else invalid.set(dir, target);
    }
    const bases: string[] = [],
      paths: Record<string, unknown[]> = {};
    for (const { compilerOptions: opts } of parts) {
      const base = typeof opts?.baseUrl === "string" ? opts.baseUrl : undefined;
      if (base !== undefined) bases.push(posix.join(dir, base));
      if (!opts?.paths || typeof opts.paths !== "object") continue;
      for (const [key, values] of Object.entries(opts.paths))
        (paths[key] ??= []).push(
          ...(Array.isArray(values) ? values : []).map((v) =>
            typeof v === "string" && base !== undefined && !posix.isAbsolute(v) ? posix.join(base, v) : v,
          ),
        );
    }
    aliases.set(dir, {
      bases,
      keys: Object.keys(paths),
      inherited: parts.some((part) => !!part.extends),
      verbatim: parts.some((part) => part.compilerOptions?.verbatimModuleSyntax === true),
    });
    files.push({ path, before: JSON.stringify({ compilerOptions: { paths } }) });
  }
  return { aliases, invalid, files };
}

type Module = ReturnType<typeof links> & { exports: { name: string; line: number }[] };
function reference(files: Map<string, Site[]>, path: string, from: Site) {
  const sites = files.get(path) ?? [];
  sites.push(from);
  files.set(path, sites);
}

// Index every source in the snapshot. A deletion in one file can orphan an
// unchanged module, export or package elsewhere. Absence is review evidence.
export function inventory(
  tree: Tree,
  modules: Map<string, Module>,
  entries: string[],
  unreadable: string[] = [],
) {
  const issues: Issue[] = [];
  const roots = new Set<string>(),
    paths = new Set(modules.keys());
  const index = hookModuleIndex(paths);
  const { packages: manifests, invalid: badManifests, entryPoints } = packages(tree),
    { aliases, invalid: badConfigs, files } = configs(tree);
  const resolve = moduleResolver(paths, files, "before", index);
  for (const path of unreadable) {
    if (packageFile(path)) badManifests.set(posix.dirname(path), path);
    else if (projectConfig(path)) badConfigs.set(posix.dirname(path), path);
  }
  // Settings that nothing in production depends on, such as a malformed
  // fixture, cannot affect a result. Without its own settings a production
  // source has no reliable owner, so the check cannot finish.
  const ungoverned = new Set<string>();
  function invalidOwner<T>(valid: Map<string, T>, bad: Map<string, string>, path: string) {
    for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
      const found = bad.get(dir);
      if (found || valid.has(dir) || dir === "." || dir === "/") return found;
    }
  }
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
    const owners = productionSource(path)
      ? [invalidOwner(manifests, badManifests, path), invalidOwner(aliases, badConfigs, path)]
      : [];
    for (const owner of owners) if (owner) ungoverned.add(owner);
    const stem = path.replace(/\.[cm]?[jt]sx?$/, "");
    const local = posix.relative(posix.dirname(pkg?.path ?? "package.json"), path);
    if (
      !productionSource(path) ||
      covers(path, entries) ||
      entryPoints.has(stem) ||
      /^(?:src\/)?(?:index|main|app|server|worker|cli|entry|client)\.[cm]?[jt]sx?$/i.test(local) ||
      pkg?.scripts.includes(local)
    )
      roots.add(path);
    if (file.dynamic) dynamic++;
    const outgoing = new Set<string>();
    edges.set(path, outgoing);
    for (const { spec, names, line, runtime, guarded, erased } of file.imports) {
      const targets = resolve(path, spec);
      if (!targets.length && config && !spec.startsWith("."))
        for (const base of config.bases) targets.push(...index(posix.join(base, spec)));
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
      // The types package supplies everything this import needs. A value from
      // the same package still requires the package itself.
      const types = "@types/" + dep.replace(/^@([^/]+)\//, "$1__");
      if (erased && !config?.verbatim && pkg.declared.has(types)) continue;
      const uncertain =
        guarded ||
        workspace.has(dep) ||
        !!config?.inherited ||
        !!config?.bases.length ||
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
  return {
    issues,
    incoming,
    packagesUsed,
    dynamic,
    entries: [...roots].filter(productionSource),
    invalid: [...badManifests.values(), ...badConfigs.values()],
    ungoverned: [...ungoverned],
  };
}
