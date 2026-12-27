import { isBuiltin } from "node:module";
import { posix } from "node:path";
import ts from "typescript";
import { minimatch } from "minimatch";
import { z } from "zod";
import { covers, parseManifest, type Tree } from "../core.js";
import { hookModuleIndex } from "../analysis/hook-setup.js";
import { aliasConfig, moduleResolver } from "../analysis/support-modules.js";
import { packageDependencies } from "../analysis/surface.js";
import { ownsPackage } from "../analysis/counts.js";
import { lexicalBinding, productionSource, visit } from "../analysis/syntax.js";
import type { Issue, Site } from "./findings.js";

type Link = {
  spec: string;
  names: string[];
  line: number;
  runtime: boolean;
  guarded: boolean;
  // Only named TypeScript bindings can qualify for the @types exception.
  elidable: boolean;
};

// JSX factories and decorator metadata can read an import without a value
// reference in the source. Check the isolated emit only for candidate files.
// Do not load the project's compiler, plugins, declarations or filesystem.
function emittedImports(path: string, source: string, opts: Config["compilerOptions"]) {
  const jsx =
    opts?.jsx === "react-jsx" || opts?.jsx === "react-jsxdev"
      ? ts.JsxEmit.ReactJSX
      : opts?.jsx === "preserve" || opts?.jsx === "react-native"
        ? ts.JsxEmit.Preserve
        : ts.JsxEmit.React;
  const { outputText } = ts.transpileModule(source, {
    fileName: path,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx,
      jsxImportSource: typeof opts?.jsxImportSource === "string" ? opts.jsxImportSource : undefined,
      jsxFactory: typeof opts?.jsxFactory === "string" ? opts.jsxFactory : undefined,
      jsxFragmentFactory:
        typeof opts?.jsxFragmentFactory === "string" ? opts.jsxFragmentFactory : undefined,
      experimentalDecorators: opts?.experimentalDecorators === true,
      emitDecoratorMetadata: opts?.emitDecoratorMetadata === true,
    },
  });
  const emitted = ts.createSourceFile("output.jsx", outputText, ts.ScriptTarget.Latest, true);
  const packages = new Set<string>();
  function record(specifier: ts.Expression | undefined) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const name = packageName(specifier.text);
    if (name) packages.add(name);
  }
  // A .cts import becomes a top-level initializer, sometimes wrapped by
  // an interop helper. Deferred and guarded loads have their own source sites.
  function initializer(node: ts.Node) {
    if (ts.isFunctionLike(node)) return;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      !lexicalBinding(node.expression)
    )
      record(node.arguments[0]);
    node.forEachChild(initializer);
  }
  for (const node of emitted.statements) {
    if (ts.isImportDeclaration(node)) record(node.moduleSpecifier);
    else if (/\.cts$/i.test(path) && ts.isVariableStatement(node)) initializer(node);
  }
  return packages;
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
  function add(spec: ts.Expression | undefined, names: string[], runtime: boolean, elidable = false) {
    if (!spec || !ts.isStringLiteralLike(spec)) {
      dynamic = true;
      return;
    }
    imports.push({
      spec: spec.text,
      names,
      runtime,
      guarded: guardedLoad(spec),
      elidable,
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
      add(
        n.moduleSpecifier,
        names,
        runtime && !c?.isTypeOnly,
        !!names.length && /\.[cm]?tsx?$/i.test(file.fileName),
      );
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

export function readManifest(body: string) {
  try {
    const raw = parseManifest(body);
    const pkg = manifest.parse(raw);
    const declared = new Set(packageDependencies(body));
    // The editor supplies this module to every extension.
    if (pkg.engines && typeof pkg.engines === "object" && "vscode" in pkg.engines) declared.add("vscode");
    // A nested file can set only the module format or an entry point. Package
    // lookup continues in the parent directory, as it does in Node.
    return { pkg, declared, owns: ownsPackage(raw) };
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
  return {
    packages,
    invalid,
    entryPoints,
    owners: new Set([...packages.keys()].filter((dir) => dir !== "." && !markers.has(dir))),
  };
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

type Config = {
  compilerOptions?: Record<string, unknown>;
  extends?: unknown;
  references?: unknown;
  files?: unknown;
  include?: unknown;
  exclude?: unknown;
};
function readConfig(path: string, text: string): Config | undefined {
  const parsed = ts.parseConfigFileTextToJson(path, text);
  return parsed.error || !parsed.config || typeof parsed.config !== "object" ? undefined : parsed.config;
}

// A referenced config can inherit its aliases, often from the file that lists
// it. Follow extends to other configs in the snapshot. A package or a file
// outside it stays unknown, and any extends still makes a missing import advisory.
function inheritedOptions(tree: Tree, path: string, config: Config) {
  // TypeScript resolves paths from baseUrl, or else from the file defining them.
  let pathsDir: string | undefined;
  function collect(from: string, { compilerOptions, extends: parents }: Config, seen: string[]) {
    const dir = posix.dirname(from);
    const options: Record<string, unknown> = {};
    for (const parent of Array.isArray(parents) ? parents : [parents]) {
      if (typeof parent !== "string" || !/^\.\.?\//.test(parent)) continue;
      const target = posix.join(dir, parent.endsWith(".json") ? parent : parent + ".json");
      if (seen.includes(target) || !Object.hasOwn(tree, target)) continue;
      const base = readConfig(target, tree[target]!);
      if (base) Object.assign(options, collect(target, base, [...seen, target]));
    }
    Object.assign(options, compilerOptions);
    if (typeof compilerOptions?.baseUrl === "string")
      options.baseUrl = posix.join(dir, compilerOptions.baseUrl);
    if (compilerOptions?.paths) pathsDir = dir;
    return options;
  }
  const options = collect(path, config, [path]);
  const home = posix.dirname(path);
  const relative = (target: string) => posix.relative(home, target) || ".";
  if (typeof options.baseUrl === "string") options.baseUrl = relative(options.baseUrl);
  else if (
    pathsDir !== undefined &&
    pathsDir !== home &&
    options.paths &&
    typeof options.paths === "object"
  )
    options.paths = Object.fromEntries(
      Object.entries(options.paths).map(([key, values]: [string, unknown]) => [
        key,
        Array.isArray(values)
          ? values.map((v: unknown) => (typeof v === "string" ? relative(posix.join(pathsDir!, v)) : v))
          : values,
      ]),
    );
  return options;
}

// A solution file can leave its aliases to sibling configs, such as
// tsconfig.app.json. A reference to another directory covers other sources.
function siblings(files: ReadonlySet<string>, path: string, config: Config) {
  const dir = posix.dirname(path);
  if (!Array.isArray(config.references)) return [];
  return config.references.flatMap((ref: unknown) => {
    if (!ref || typeof ref !== "object" || !("path" in ref) || typeof ref.path !== "string") return [];
    const target = posix.join(dir, ref.path);
    return target !== path && posix.dirname(target) === dir && projectConfig(target) && files.has(target)
      ? [target]
      : [];
  });
}

// References select separate projects. Do not give application sources the
// build scripts' aliases, baseUrl or emit settings. An explicit file wins
// over exclude, which filters only include patterns.
function includesFile(config: Config, relative: string) {
  if (
    Array.isArray(config.files) &&
    config.files.some((f) => typeof f === "string" && posix.normalize(f) === relative)
  )
    return true;
  function matches(patterns: unknown) {
    return (
      Array.isArray(patterns) &&
      patterns.some((pattern) => {
        if (typeof pattern !== "string" || !pattern) return false;
        const normalized = posix.normalize(pattern.replaceAll("\\", "/"));
        const glob = /[.*?]/.test(posix.basename(normalized)) ? normalized : posix.join(normalized, "**/*");
        return minimatch(relative, glob, {
          nobrace: true,
          noext: true,
          nonegate: true,
          nocomment: true,
          platform: "linux",
        });
      })
    );
  }
  const included = config.include === undefined ? !Array.isArray(config.files) : matches(config.include);
  return included && !matches(config.exclude);
}

function configs(
  tree: Tree,
  paths: Set<string>,
  index: ReturnType<typeof hookModuleIndex>,
  unreadable: string[],
) {
  const files = new Set([...Object.keys(tree), ...unreadable]);
  const invalid = new Map<string, string>();
  function settings(path: string, config: Config) {
    const dir = posix.dirname(path);
    const opts = config.compilerOptions;
    const base = typeof opts?.baseUrl === "string" ? posix.join(dir, opts.baseUrl) : undefined;
    const keys = opts?.paths && typeof opts.paths === "object" ? Object.keys(opts.paths) : [];
    const resolve = moduleResolver(paths, [{ path, before: JSON.stringify(config) }], "before", index);
    return { dir, config, base, keys, resolve };
  }
  const aliases = new Map<string, ReturnType<typeof settings>[]>();
  // An unreadable config matters only if it governs sources by its name or
  // through a reference. Any other, such as an unused base config, does not.
  for (const path of files) {
    if (!aliasConfig(path)) continue;
    const dir = posix.dirname(path);
    if (path.endsWith("jsconfig.json") && files.has(posix.join(dir, "tsconfig.json"))) continue;
    const config = Object.hasOwn(tree, path) ? readConfig(path, tree[path]!) : undefined;
    if (!config) {
      invalid.set(dir, path);
      continue;
    }
    const parts = [settings(path, config)];
    for (const target of siblings(files, path, config)) {
      const part = Object.hasOwn(tree, target) ? readConfig(target, tree[target]!) : undefined;
      if (part)
        parts.push(settings(path, { ...part, compilerOptions: inheritedOptions(tree, target, part) }));
      else invalid.set(dir, target);
    }
    aliases.set(dir, parts);
  }
  const fallback = settings("tsconfig.json", {});
  function forSource(path: string) {
    const [root, ...others] = nearest(aliases, path) ?? [fallback];
    const selected = others.filter((p) => includesFile(p.config, posix.relative(p.dir, path)));
    return selected.length ? selected : [root!];
  }
  return { aliases, invalid, forSource };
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
  read: (path: string) => string = (path) => tree[path]!,
) {
  const issues: Issue[] = [];
  const roots = new Set<string>(),
    paths = new Set(modules.keys());
  const index = hookModuleIndex(paths);
  const { packages: manifests, invalid: badManifests, entryPoints, owners } = packages(tree),
    { aliases, invalid: badConfigs, forSource } = configs(tree, paths, index, unreadable);
  for (const path of unreadable) if (packageFile(path)) badManifests.set(posix.dirname(path), path);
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
      configs = forSource(path);
    let emitted: Set<string>[] | undefined;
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
    for (const { spec, names, line, runtime, guarded, elidable } of file.imports) {
      const targets = [
        ...new Set(
          configs.flatMap(({ resolve, base }) => {
            const found = resolve(path, spec);
            return !found.length && base && !spec.startsWith(".") ? index(posix.join(base, spec)) : found;
          }),
        ),
      ];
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
      const alias = configs.some((c) => c.keys.some((key) => matchesModule(key, spec)));
      if (alias) continue;
      reference(packagesUsed, pkg.path + "#" + dep, { path, line });
      if (pkg.declared.has(dep) || !runtime || !productionSource(path)) continue;
      // The types package supplies everything this import needs. A value from
      // the same package still requires the package itself.
      const types = "@types/" + dep.replace(/^@([^/]+)\//, "$1__");
      if (
        elidable &&
        pkg.declared.has(types) &&
        configs.every(({ config }) => !config.extends && !config.compilerOptions?.verbatimModuleSyntax)
      ) {
        if (!emitted) {
          const source = read(path);
          emitted = configs.map(({ config }) => emittedImports(path, source, config.compilerOptions));
        }
        if (emitted.every((imports) => !imports.has(dep))) continue;
      }
      const uncertain =
        guarded ||
        workspace.has(dep) ||
        configs.some((c) => !!c.config.extends || !!c.base) ||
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
      // TypeScript supplies the tsc and tsserver binaries under different names.
      if (
        dep === "typescript" &&
        /(?:^|[\s;&|/\\])(?:tsc|tsserver)(?:\.cmd)?(?=$|[\s;&|])/i.test(pkg.scripts)
      )
        continue;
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
    owners,
    dynamic,
    entries: [...roots].filter(productionSource),
    invalid: [...badManifests.values(), ...badConfigs.values()],
    ungoverned: [...ungoverned],
  };
}
