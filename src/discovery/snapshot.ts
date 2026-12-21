import { resolve, dirname, basename } from "node:path";
import ts from "typescript";
import { digest, filePath, requireThat, type Tree } from "../core.js";
import { git, readBlobs } from "../source.js";
import { isSource, parseSource, resolveFrom } from "../analysis/syntax.js";
import { revision, testAsset, testFile } from "../review/project.js";
import type { Receipt } from "./model.js";

const ignore =
  /(?:^|\/)(?:node_modules|dist|coverage|vendor|build|\.next|\.git|\.env[^/]*|\.unslop[^/]*)(?:\/|$)|(?:\.d\.[cm]?ts|\.min\.js|\.generated\.[cm]?[jt]sx?)$/i;
export function snapshot(dir: string, ref: string, scope: string[], examples = false) {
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
  const selected: string[] = [];
  for (const [p, e] of entries) {
    if (!include(p) || !isSource(p) || (testAsset(p) && !(examples && testFile(p))) || ignore.test(p)) {
      ignored++;
      continue;
    }
    if (
      !filePath.safeParse(p).success ||
      !e.regular ||
      e.size > 2_000_000 ||
      Object.hasOwn(Object.prototype, p)
    ) {
      (testAsset(p) ? exampleOmissions : omitted).push(p);
      continue;
    }
    if (testAsset(p)) exampleBytes += e.size;
    else bytes += e.size;
    selected.push(p);
  }
  requireThat(selected.length > 0, "no-production-source");
  requireThat(
    selected.length <= 15000 && bytes + exampleBytes <= 128 * 1024 * 1024,
    "narrow-discovery-scope",
  );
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
  const info: Receipt["scope"] = {
    files: Object.keys(tree).length,
    bytes,
    ignored,
    omitted,
    parseErrors: [],
    sourceHash: digest(Object.keys(tree).map((p) => [p, entries.get(p)!.id])),
  };
  requireThat(info.files, "no-readable-source");
  if (examples)
    info.examples = {
      files: Object.keys(tests).length,
      bytes: exampleBytes,
      omitted: exampleOmissions,
      inputs: 0,
      assertions: 0,
      sourceHash: digest(Object.keys(tests).map((p) => [p, entries.get(p)!.id])),
    };
  return { tree, tests, info, head: version };
}

// Only checked-in source and the tool's TypeScript standard library. Do not
// read a target tsconfig, run plugins, or resolve external node_modules.
export function program(tree: Tree) {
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
    std(n) ? ts.sys.readFile(n) : Object.hasOwn(tree, local(n)) ? tree[local(n)] : undefined;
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
        const p = specifier.startsWith("@/")
          ? resolveFrom(tree, "index.ts", "./src/" + specifier.slice(2))
          : resolveFrom(tree, local(from), specifier);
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
  return { files: valid, errors, checker: program.getTypeChecker() };
}
export type Program = ReturnType<typeof program>;
