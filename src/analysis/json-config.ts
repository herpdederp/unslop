import ts from "typescript";
import { z } from "zod";
import { canonical } from "../core.js";

export const protectedManifestFields = [
  "scripts",
  "eslintConfig",
  "prettier",
  "jest",
  "vitest",
  "knip",
  "nyc",
  "c8",
  "packageManager",
  "overrides",
  "resolutions",
];

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// JSON.parse silently keeps the last occurrence of a duplicate key. Inspect
// the syntax too, including JSONC comments and trailing commas in tsconfig.
export function jsonData(text: string, jsonc = false): unknown {
  try {
    const body = text.replace(/^\uFEFF/, "");
    const parsed: unknown = jsonc ? undefined : JSON.parse(body);
    const file = ts.parseJsonText("data.json", body);
    if (
      (file as ts.JsonSourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length
    )
      return;
    function invalid(node: ts.Node): boolean {
      if (ts.isNumericLiteral(node) && !Number.isFinite(Number(node.text))) return true;
      if (ts.isObjectLiteralExpression(node)) {
        const keys = new Set<string>();
        for (const property of node.properties) {
          if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name)) return true;
          const key = property.name.text;
          if (key === "__proto__" || keys.has(key)) return true;
          keys.add(key);
        }
      }
      return !!ts.forEachChild(node, invalid);
    }
    if (invalid(file)) return;
    if (!jsonc) return parsed;
    const errors: ts.Diagnostic[] = [];
    const data: unknown = ts.convertToObject(file, errors);
    return errors.length ? undefined : data;
  } catch {
    return;
  }
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((s) => typeof s === "string" && s.trim().length);

// Only an initial, direct tool invocation qualifies. Shell composition,
// lifecycle hooks and flags that can skip checks retain ordinary protection.
export function initialScripts(text: string) {
  const manifest = jsonData(text);
  if (
    !record(manifest) ||
    typeof manifest.name !== "string" ||
    !manifest.name.trim() ||
    !record(manifest.scripts) ||
    protectedManifestFields.some((k) => k !== "scripts" && Object.hasOwn(manifest, k))
  )
    return;
  const scripts = Object.entries(manifest.scripts);
  if (
    scripts.length &&
    scripts.every(([key, cmd]) => {
      if (typeof cmd !== "string" || /[\r\n]/.test(cmd)) return false;
      if (key === "test")
        return /^(?:(?:rstest|vitest)(?: run)?|node --test|jest|playwright test)$/.test(cmd);
      if (key === "lint") return /^(?:oxlint|eslint)(?: \.)?$/.test(cmd);
      if (key === "build") return /^(?:tsc(?: -b)?|vite build)$/.test(cmd);
      return (
        /^type-?check$/.test(key) &&
        /^tsc(?: --noEmit)?(?: (?:-p|--project) (?:\.\/)?tsconfig(?:\.[\w-]+)?\.json)?$/.test(cmd)
      );
    })
  )
    return "New package manifest with conventional scripts. Verify the initial build and test commands.";
  return;
}

function tsconfig(text: string) {
  const data = jsonData(text, true);
  if (!record(data)) return;
  const { compilerOptions = {}, ...root } = data;
  if (!record(compilerOptions)) return;
  const { paths = {}, ...options } = compilerOptions;
  if (
    !record(paths) ||
    !Object.entries(paths).every(
      ([key, targets]) =>
        key.trim() &&
        !/\*.*\*/.test(key) &&
        strings(targets) &&
        !targets.some((item) => /\*.*\*/.test(item)),
    )
  )
    return;
  return { root, options, paths };
}

const pathText = z.string().trim().min(1);
const paths = z.array(pathText).min(1);
const initialRoot = z.strictObject({
  $schema: pathText.optional(),
  extends: z.union([pathText, paths]).optional(),
  include: paths.optional(),
  files: paths.optional(),
  references: z
    .array(z.object({ path: pathText }))
    .min(1)
    .optional(),
  exclude: z.array(z.string().regex(/^(?:\.\/)?(?:node_modules|dist|build|coverage)\/?$/)).optional(),
});

function weakensCompiler([key, value]: [string, unknown]) {
  if (value === true)
    return /^(?:noCheck|skipLibCheck|skipDefaultLibCheck|allowUnreachableCode|allowUnusedLabels|suppress.*Errors)$/.test(
      key,
    );
  return value === false && /^(?:strict|no[A-Z]|alwaysStrict|checkJs|exactOptionalPropertyTypes)/.test(key);
}

export function typescriptNote(before: string | undefined, after: string, initialPackage: boolean) {
  const next = tsconfig(after);
  if (!next) return;
  if (before === undefined) {
    if (!initialPackage) return;
    const { root, options } = next;
    if (
      !Object.keys(options).length &&
      !Object.keys(next.paths).length &&
      !root.extends &&
      !root.include &&
      !root.files &&
      !root.references
    )
      return;
    if (
      !initialRoot.safeParse(root).success ||
      ts.convertCompilerOptionsFromJson(options, "/").errors.length ||
      Object.entries(options).some(weakensCompiler)
    )
      return;
    return "New package TypeScript configuration. Check the inherited compiler settings and included files.";
  }
  const old = tsconfig(before);
  if (
    !old ||
    canonical(old.root) !== canonical(next.root) ||
    canonical(old.options) !== canonical(next.options)
  )
    return;
  if (
    Object.keys(next.paths).length > Object.keys(old.paths).length &&
    Object.entries(old.paths).every(
      ([key, targets]) =>
        Object.hasOwn(next.paths, key) && canonical(next.paths[key]) === canonical(targets),
    )
  )
    return "Only TypeScript paths were added. Verify module resolution and inherited mappings.";
  return;
}
