import ts from "typescript";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import * as prettier from "prettier";
import { cruise } from "dependency-cruiser";
import { relative, resolve } from "node:path";
import { digest, matches, requireThat, type Tree } from "../core.js";
import type { RiskMap } from "../policy.js";
import { isSource, isTest, parseSource, resolveFrom } from "../analysis/syntax.js";

export type Tool = "types" | "format" | "lint" | "boundaries";
export type Diagnostic = {
  tool: Tool;
  path: string;
  line: number;
  column: number;
  rule: string;
  message: string;
};
export type Finding = Diagnostic & { fingerprint: string };
export function fingerprint(tree: Tree, diagnostics: Diagnostic[]): Finding[] {
  const occurrences = new Map<string, number>();
  return diagnostics.map((d) => {
    const lines = tree[d.path]?.split(/\r?\n/) ?? [];
    const context = lines.slice(Math.max(0, d.line - 2), d.line + 1);
    const key = digest([d.tool, d.path, d.rule, d.message, d.column, context]);
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    return { ...d, fingerprint: digest([key, count]) };
  });
}
export function ratchet(findings: Finding[], baseline: string[], existing?: Finding[]) {
  const protectedKeys = new Set(baseline);
  const previous = new Set(existing?.map((f) => f.fingerprint) ?? baseline);
  const present = new Set(findings.map((f) => f.fingerprint));
  return {
    findings: findings.filter((f) => !protectedKeys.has(f.fingerprint) || !previous.has(f.fingerprint)),
    retained: baseline.filter((b) => present.has(b) && previous.has(b)),
    resolved: baseline.filter((b) => !present.has(b)),
  };
}
export function compilerOptions(config: string | undefined) {
  const parsed = config
    ? ts.parseConfigFileTextToJson("tsconfig.json", config)
    : { config: { compilerOptions: {} } };
  requireThat(!parsed.error, "invalid-protected-tsconfig");
  const options = ts.convertCompilerOptionsFromJson(parsed.config.compilerOptions ?? {}, process.cwd());
  requireThat(!options.errors.length, "invalid-compiler-options");
  return {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    types: [] as string[],
    ...options.options,
    incremental: false,
    composite: false,
    noEmit: false,
    emitDeclarationOnly: false,
    noEmitOnError: false,
    declaration: true,
    sourceMap: false,
    declarationMap: false,
    inlineSourceMap: false,
    plugins: [],
    outDir: resolve("dist"),
    rootDir: process.cwd(),
    tsBuildInfoFile: undefined,
    declarationDir: undefined,
    outFile: undefined,
  } satisfies ts.CompilerOptions;
}
export function compile(tree: Tree, config: string | undefined) {
  const files = Object.keys(tree).filter(isSource);
  const options = compilerOptions(config);
  const program = ts.createProgram(files, options);
  const emitted: Tree = {};
  const emit = program.emit(undefined, (name, content) => {
    const path = relative(resolve("dist"), name).replaceAll("\\", "/");
    requireThat(!path.startsWith(".."), "emit-outside-build");
    emitted[path] = content;
  });
  const errors = [...ts.getPreEmitDiagnostics(program), ...emit.diagnostics].filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  const diagnostics: Diagnostic[] = errors.map((d) => {
    const position = d.file?.getLineAndCharacterOfPosition(d.start ?? 0);
    return {
      tool: "types",
      path: d.file ? relative(process.cwd(), d.file.fileName).replaceAll("\\", "/") : "tsconfig.json",
      line: (position?.line ?? 0) + 1,
      column: (position?.character ?? 0) + 1,
      rule: "TS" + d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
    };
  });
  return { diagnostics, emitted, skipped: emit.emitSkipped };
}
export async function inspect(
  tree: Tree,
  map: Pick<RiskMap, "complexity" | "boundaries">,
  config?: string,
  only?: string[],
) {
  const paths = Object.keys(tree).filter((p) => isSource(p) && (!only || only.includes(p)));
  const result = compile(tree, config);
  const diagnostics = result.diagnostics;
  const eslint = new ESLint({
    overrideConfigFile: true,
    ignore: false,
    allowInlineConfig: false,
    overrideConfig: [
      ...tseslint.configs.recommended,
      {
        files: ["**/*.{ts,tsx,cts,mts,js,jsx,mjs,cjs}"],
        rules: {
          complexity: ["error", map.complexity],
          "no-empty": "error",
          "no-debugger": "error",
          "@typescript-eslint/no-explicit-any": "error",
          "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
        },
      },
    ],
  });
  for (const path of paths) {
    const source = tree[path]!;
    const output = await eslint.lintText(source, { filePath: path, warnIgnored: true });
    requireThat(output.length === 1, "lint-file-omitted");
    for (const m of output[0]!.messages)
      diagnostics.push({
        tool: "lint",
        path,
        line: m.line || 1,
        column: m.column || 1,
        message: m.message,
        rule: m.ruleId ?? "parse-error",
      });
    try {
      const formatted = await prettier.format(source, { filepath: path, plugins: [] });
      if (formatted !== source) {
        const lines = source.split("\n"),
          target = formatted.split("\n");
        for (let i = 0; i < Math.max(lines.length, target.length); i++)
          if (lines[i] !== target[i])
            diagnostics.push({
              tool: "format",
              path,
              line: i + 1,
              column: 1,
              message: "Expected " + JSON.stringify(target[i] ?? ""),
              rule: "prettier",
            });
      }
    } catch {
      diagnostics.push({
        tool: "format",
        path,
        line: 1,
        column: 1,
        message: "Formatter could not parse file",
        rule: "parse-error",
      });
    }
    if (parseSource(path, source).statements.length === 0 && isTest(path))
      diagnostics.push({
        tool: "lint",
        path,
        line: 1,
        column: 1,
        message: "Empty test file",
        rule: "empty-test-file",
      });
  }
  if (paths.length) {
    const graph = await cruise(paths, {
      outputType: "json",
      doNotFollow: { path: "node_modules" },
      tsPreCompilationDeps: true,
    });
    requireThat(graph.exitCode === 0, "boundary-engine");
    const data: import("dependency-cruiser").ICruiseResult =
      typeof graph.output === "string" ? JSON.parse(graph.output) : graph.output;
    for (const mod of data.modules) {
      if (!paths.includes(mod.source)) continue;
      for (const dep of mod.dependencies) {
        const to = resolveFrom(tree, mod.source, dep.module) ?? dep.resolved;
        for (const pair of map.boundaries)
          if (matches(mod.source, [pair.from]) && matches(to, [pair.to])) {
            diagnostics.push({
              tool: "boundaries",
              path: mod.source,
              line: 1,
              column: 1,
              message: "Disallowed import of " + to,
              rule: pair.from + " -> " + pair.to,
            });
          }
      }
    }
  }
  return { findings: fingerprint(tree, diagnostics), emitted: result.emitted, skipped: result.skipped };
}
