import { resolve, dirname, basename } from "node:path";
import ts from "typescript";
import { digest, filePath, requireThat, type Tree } from "../core.js";
import { git, readBlobs } from "../source.js";
import { isSource, parseSource, resolveFrom } from "../analysis/syntax.js";
import { revision, testAsset, testFile } from "../review/project.js";
import type { Receipt } from "./model.js";
import { workspace, resolver } from "./workspace.js";

const ignore =
  /(?:^|\/)(?:node_modules|dist|coverage|vendor|build|\.next|\.git|\.env[^/]*|\.unslop[^/]*)(?:\/|$)|(?:\.d\.[cm]?ts|\.min\.js|\.generated\.[cm]?[jt]sx?)$/i;
const helper =
  /(?:^|[./_-])(?:tests?|specs?)[._-]?(?:helpers?|support|utils?|fixtures?|mocks?|doubles?|harness(?:es)?)(?:[./_-]|$)/i;

// Restrict traversal to conventional helper names. A public entry point can
// legitimately have only test callers. Even a helper stays in the scan if
// there is no test path to it, or a non-test consumer also reaches it.
function testHelpers(tree: Tree, tests: Tree) {
  const candidates = new Set(Object.keys(tree).filter((p) => helper.test(p)));
  const links = new Map<string, string[]>();
  for (const sources of [tree, tests]) {
    for (const [path, text] of Object.entries(sources)) {
      const targets: string[] = [];
      for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
        const target = fileName.startsWith("@/")
          ? resolveFrom(tree, "index.ts", "./src/" + fileName.slice(2))
          : resolveFrom(tree, path, fileName);
        if (target && candidates.has(target)) targets.push(target);
      }
      if (targets.length) links.set(path, targets);
    }
  }
  function reachable(roots: string[]) {
    const seen = new Set(roots);
    for (const p of seen) for (const next of links.get(p) ?? []) seen.add(next);
    return seen;
  }
  const testing = reachable(Object.keys(tests));
  const production = reachable(Object.keys(tree).filter((p) => !testing.has(p)));
  return [...candidates].filter((p) => testing.has(p) && !production.has(p));
}

export function snapshot(dir: string, ref: string, scope: string[], examples = false, crossScope = false) {
  const repo = git(resolve(dir), [
    "--no-lazy-fetch",
    "-c",
    "core.fsmonitor=false",
    "rev-parse",
    "--show-toplevel",
  ])
    .toString()
    .trimEnd();
  const { version, entries } = revision(repo, ref);
  const include = (p: string) => !scope.length || scope.some((s) => s === p || p.startsWith(s + "/"));
  const tree: Tree = Object.create(null);
  const tests: Tree = Object.create(null);
  let exampleBytes = 0;
  const exampleOmissions: string[] = [];
  const omitted: string[] = [];
  let ignored = 0,
    bytes = 0;
  const sources: string[] = [],
    suites: string[] = [];
  for (const [p, e] of entries) {
    if (!include(p) || !isSource(p) || (testAsset(p) && !testFile(p)) || ignore.test(p)) {
      ignored++;
      continue;
    }
    const suite = testAsset(p);
    if (suite && !examples) ignored++;
    if (
      !filePath.safeParse(p).success ||
      !e.regular ||
      e.size > 2_000_000 ||
      Object.hasOwn(Object.prototype, p)
    ) {
      (suite ? exampleOmissions : omitted).push(p);
      continue;
    }
    if (suite) exampleBytes += e.size;
    else bytes += e.size;
    (suite ? suites : sources).push(p);
  }
  requireThat(sources.length > 0, "no-production-source");
  const classify = sources.some((p) => helper.test(p));
  const fits = (count: number, size: number) => count <= 15000 && size <= 128 * 1024 * 1024;
  const combined = fits(sources.length + suites.length, bytes + exampleBytes);
  requireThat(examples ? combined : fits(sources.length, bytes), "narrow-discovery-scope");
  // Without examples, test imports can still establish helper ownership.
  // Never expand the size limit or drop an uncertain helper to do so.
  const selected = examples || (classify && combined) ? sources.concat(suites) : sources;
  for (let i = 0; i < selected.length; i += 100) {
    const part = selected.slice(i, i + 100);
    const blobs = readBlobs(
      repo,
      part.map((p) => entries.get(p)!.id),
      true,
    );
    for (const path of part) {
      const value = blobs.get(entries.get(path)!.id)!;
      const isExample = testAsset(path);
      if (value.startsWith("\u241fbase64:")) (isExample ? exampleOmissions : omitted).push(path);
      else (isExample ? tests : tree)[path] = value;
    }
  }
  const hash = (paths: string[]) => digest(paths.map((p) => [p, entries.get(p)!.id]));
  const excluded = classify && combined && suites.length ? testHelpers(tree, tests) : [];
  for (const path of excluded) {
    delete tree[path];
    bytes -= entries.get(path)!.size;
    ignored++;
  }
  const info: Receipt["scope"] = {
    files: Object.keys(tree).length,
    bytes,
    ignored,
    omitted,
    parseErrors: [],
    sourceHash: hash(Object.keys(tree)),
  };
  requireThat(info.files, "no-readable-source");
  if (classify)
    info.classification = {
      testFiles: Object.keys(tests).length,
      testBytes: combined ? exampleBytes : 0,
      sourceHash: hash(selected),
      excluded,
      ...(!combined ? { skipped: "scope-limit" as const } : {}),
    };
  if (examples)
    info.examples = {
      files: Object.keys(tests).length,
      bytes: exampleBytes,
      omitted: exampleOmissions,
      inputs: 0,
      assertions: 0,
      sourceHash: hash(Object.keys(tests)),
    };
  const suitesForInputs = examples ? tests : (Object.create(null) as Tree);
  const index = workspace(repo, { version, entries }, tree, suitesForInputs, include, crossScope, excluded);
  info.workspace = index.info;
  return { tree, tests: suitesForInputs, index, info, head: version };
}

// Resolve against the sealed index only. Imported dependencies provide types
// and code to targets without becoming scan roots in their own right.
export function program(tree: Tree, index?: ReturnType<typeof workspace>) {
  const find = index?.resolve ?? resolver(new Set(Object.keys(tree)), {});
  const deps = index?.dependencies ?? (Object.create(null) as Tree);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2024,
    module: ts.ModuleKind.ESNext,
    allowJs: true,
    noEmit: true,
    types: [],
    strict: true,
    skipLibCheck: true,
    jsx: ts.JsxEmit.Preserve,
    lib: ["lib.es2024.d.ts"],
    noLib: false,
  };
  const lib = dirname(resolve(ts.getDefaultLibFilePath(options)));
  const local = (n: string) => n.replaceAll("\\", "/").replace(/^\/+/, "");
  const std = (n: string) => dirname(resolve(n)) === lib && /^lib(?:\.[\w-]+)*\.d\.ts$/.test(basename(n));
  const read = (n: string) =>
    std(n)
      ? ts.sys.readFile(n)
      : Object.hasOwn(tree, local(n))
        ? tree[local(n)]
        : Object.hasOwn(deps, local(n))
          ? deps[local(n)]
          : undefined;
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    readFile: read,
    fileExists: (n) => read(n) !== undefined,
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (p) => p,
    useCaseSensitiveFileNames: () => true,
    realpath: (n) => n,
    directoryExists: () => false,
    getDirectories: () => [],
    readDirectory: () => [],
    getSourceFile(n) {
      const s = read(n);
      return s === undefined ? undefined : parseSource(n, s);
    },
    resolveModuleNames(names, from) {
      return names.map((specifier) => {
        const p = find(local(from), specifier);
        return p ? { resolvedFileName: p, isExternalLibraryImport: false } : undefined;
      });
    },
    writeFile: () => {
      throw new Error("unexpected-emit");
    },
  };
  const root = Object.keys(tree).sort();
  const program = ts.createProgram(root, options, host);
  requireThat(
    program.getSourceFiles().some((f) => basename(f.fileName) === "lib.es5.d.ts" && std(f.fileName)),
    "missing-type-library",
  );
  const files = root.map((p) => program.getSourceFile(p)!);
  requireThat(files.every(Boolean), "unreadable-program");
  const errors = files.filter((f) => program.getSyntacticDiagnostics(f).length).map((f) => f.fileName);
  const valid = files.filter((f) => !errors.includes(f.fileName));
  const supplemental = Object.keys(deps).flatMap((p) => program.getSourceFile(p) ?? []);
  const sources = valid.concat(
    supplemental.filter((s) => !s.isDeclarationFile && !program.getSyntacticDiagnostics(s).length),
  );
  if (index)
    index.info.errors += supplemental.filter((s) => program.getSyntacticDiagnostics(s).length).length;
  return { files: valid, sources, errors, checker: program.getTypeChecker(), resolve: find };
}
export type Program = ReturnType<typeof program>;
