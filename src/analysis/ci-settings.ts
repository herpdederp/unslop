import { posix } from "node:path";
import ts from "typescript";
import { parseDocument } from "yaml";
import type { Change, Review } from "./evidence.js";
import { isSource, lexicalBinding, parseSource } from "./syntax.js";
import { runnerConfig } from "./support-modules.js";
import { hookModulePaths } from "./hook-setup.js";
import type { TestLookup } from "./test-support.js";
import { commandChange, workflowChanges } from "./workflow-checks.js";

// A computed or overridden setting is not the same as an absent setting.
// Do not evaluate configuration files, resolve imports or follow accessors.
const dynamic = Symbol("dynamic");
type Fields = Record<string, unknown>;
function fields(value: unknown): Fields | undefined {
  if (value === undefined) return {};
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Fields;
  return;
}
function literal(value: ts.Expression, depth = 0): unknown {
  if (depth > 20) return dynamic;
  const read = (n: ts.Expression) => literal(n, depth + 1);
  if (ts.isParenthesizedExpression(value) || ts.isSatisfiesExpression(value) || ts.isAsExpression(value))
    return read(value.expression);
  if (ts.isStringLiteralLike(value)) return value.text;
  if (ts.isNumericLiteral(value)) return Number(value.text);
  if (value.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (value.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (
    ts.isPrefixUnaryExpression(value) &&
    value.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(value.operand)
  )
    return -Number(value.operand.text);
  if (ts.isArrayLiteralExpression(value)) return value.elements.map(read);
  if (!ts.isObjectLiteralExpression(value)) return dynamic;
  const result: Fields = Object.create(null);
  for (const p of value.properties) {
    if (
      !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
      !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ||
      Object.hasOwn(result, p.name.text) ||
      p.name.text === "__proto__"
    )
      return dynamic;
    result[p.name.text] = ts.isPropertyAssignment(p) ? read(p.initializer) : dynamic;
  }
  return result;
}
function config(path: string, text: string | undefined): unknown {
  if (text === undefined) return {};
  if (/\.nycrc\.ya?ml$/i.test(path)) {
    try {
      const doc = parseDocument(text, { schema: "core", logLevel: "silent" });
      if (doc.errors.length || doc.warnings.length) return dynamic;
      return doc.toJS({ maxAliasCount: 0 });
    } catch {
      return dynamic;
    }
  }
  if (/\.(?:json|c8rc|nycrc)$/i.test(path)) {
    try {
      return JSON.parse(text);
    } catch {
      return dynamic;
    }
  }
  const file = parseSource(path, text);
  if ((file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length)
    return dynamic;
  const roots: ts.Expression[] = [];
  for (const s of file.statements) {
    if (ts.isExportAssignment(s)) roots.push(s.expression);
    if (
      ts.isExpressionStatement(s) &&
      ts.isBinaryExpression(s.expression) &&
      s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      s.expression.left.getText(file) === "module.exports"
    )
      roots.push(s.expression.right);
  }
  if (roots.length !== 1) return dynamic;
  let expr = roots[0]!;
  if (
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "defineConfig" &&
    expr.arguments.length === 1
  )
    expr = expr.arguments[0]!;
  return literal(expr);
}
const label = (name: string) => JSON.stringify(name.length > 140 ? name.slice(0, 140) + "…" : name);

function setupPaths(path: string, text: string, paths: ReadonlySet<string>) {
  const result = new Set<string>();
  const configValue = fields(config(path, text));
  if (!configValue) return result;
  const settings =
    posix.basename(path) === "package.json"
      ? fields(configValue.jest)
      : /^vite(?:st)?\.config\./i.test(posix.basename(path))
        ? fields(configValue.test)
        : configValue;
  if (!settings) return result;
  const dir = posix.dirname(path);
  const root = settings.rootDir ?? settings.root ?? configValue.root ?? ".";
  if (typeof root !== "string" || /^[\\/]|[\\:\0]/.test(root)) return result;
  for (const key of ["setupFiles", "setupFilesAfterEnv", "globalSetup", "globalTeardown"]) {
    const v = settings[key];
    for (const spec of Array.isArray(v) ? v : [v]) {
      if (typeof spec !== "string" || !spec || /^[\\/]|[\\:\0]/.test(spec)) continue;
      const base = posix.join(dir, root, spec.replace(/^<rootDir>\//, ""));
      const names = [...hookModulePaths(base)].filter((p) => paths.has(p));
      if (names.length === 1) result.add(names[0]!);
    }
  }
  return result;
}
// Only a new, unshadowed, top-level success exit in a statically loaded
// module. An ordinary tool script can legitimately end with exit(0).
function successExits(path: string, text?: string) {
  if (!text || !text.includes("process")) return [];
  const source = parseSource(path, text);
  return source.statements.flatMap((s) => {
    if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression)) return [];
    const call = s.expression;
    const ref = call.expression;
    if (
      !ts.isPropertyAccessExpression(ref) ||
      ref.name.text !== "exit" ||
      !ts.isIdentifier(ref.expression) ||
      ref.expression.text !== "process" ||
      lexicalBinding(ref.expression) ||
      call.arguments.length !== 1 ||
      !ts.isNumericLiteral(call.arguments[0]!) ||
      Number(call.arguments[0]!.text) !== 0
    )
      return [];
    return [source.getLineAndCharacterOfPosition(s.getStart(source)).line + 1];
  });
}
export function setupExits(changes: Change[], lookup?: TestLookup) {
  const results = new Map<string, { line: number; config: string; path: string }[]>();
  const candidates = new Map<string, number[]>();
  const configs = new Set<string>();
  for (const c of changes) {
    if (c.before === c.after) continue;
    if (runnerConfig(c.path) && /setupFiles|globalSetup|globalTeardown/.test(c.after ?? ""))
      configs.add(c.path);
    if (!isSource(c.path) || !c.after?.includes("exit")) continue;
    const exits = successExits(c.path, c.after);
    if (exits.length) candidates.set(c.path, exits);
  }
  if (!candidates.size && !configs.size) return results;
  const context = lookup?.(new Set([...candidates.keys(), ...configs]), "setup");
  const inputs = new Map((context?.tests ?? []).map((f) => [f.path, f]));
  for (const c of changes) inputs.set(c.path, c);
  function loaded(side: "before" | "after") {
    const paths = new Set(context?.paths);
    for (const c of inputs.values())
      if (c[side] !== undefined) paths.add(c.path);
      else paths.delete(c.path);
    const loaded = new Map<string, string>();
    for (const c of inputs.values())
      if (c[side] && runnerConfig(c.path))
        for (const p of setupPaths(c.path, c[side], paths)) loaded.set(p, c.path);
    return loaded;
  }
  const prior = loaded("before"),
    current = loaded("after");
  // A config change can activate an existing exit in an untouched module.
  // Attribute that notice to the changed config, keeping the diff scoped.
  const newlyLoaded = new Set(
    [...current].flatMap(([path, config]) =>
      configs.has(config) && !prior.has(path) && !inputs.has(path) && isSource(path) ? [path] : [],
    ),
  );
  if (newlyLoaded.size) {
    for (const c of lookup?.(newlyLoaded, "files").tests ?? []) {
      if (!newlyLoaded.has(c.path)) continue;
      const exits = successExits(c.path, c.after);
      if (exits.length) candidates.set(c.path, exits);
    }
  }
  for (const [path, lines] of candidates) {
    const config = current.get(path);
    if (!config) continue;
    const was = prior.has(path) ? successExits(path, inputs.get(path)?.before).length : 0;
    if (lines.length <= was) continue;
    const file = inputs.get(path);
    if (
      file &&
      file.before === undefined &&
      changes.some((old) => prior.has(old.path) && old.after === undefined && old.before === file.after)
    )
      continue;
    const anchor = newlyLoaded.has(path) ? config : path;
    const list = results.get(anchor) ?? [];
    list.push({ line: lines[was]!, config, path });
    results.set(anchor, list);
  }
  return results;
}
type Describe = (text: string) => void;
const metrics = ["lines", "branches", "statements", "functions"];
function thresholds(a: unknown, b: unknown, describe: Describe, scope = "") {
  const old = fields(a),
    next = fields(b);
  if (!old || !next) return;
  const limit = (n: number) => (n < 0 ? -n + " uncovered" : n + "%");
  const valid = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v <= 100 && (v >= 0 || Number.isSafeInteger(v));
  for (const metric of metrics) {
    const x = old[metric],
      y = next[metric];
    if (x === y) continue;
    const key = "Coverage " + scope + metric + " ";
    if (valid(x) && valid(y)) {
      const direction =
        x < 0 !== y < 0 ? "different units, review required" : y < x ? "weaker" : "stronger";
      describe(key + limit(x) + " → " + limit(y) + " (" + direction + ").");
    } else if (valid(x) && y === undefined) describe(key + limit(x) + " removed. Check inherited limits.");
    else if (valid(y) && x === undefined) describe(key + limit(y) + " added.");
    else describe(key + "changed. The limit cannot be compared statically.");
  }
  if (!scope)
    for (const name of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (!metrics.includes(name)) thresholds(old[name], next[name], describe, label(name) + " ");
    }
}
function patterns(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((x): x is string => typeof x === "string"))
    return [...new Set(value)].sort();
  return;
}
function patternChanges(a: Fields, b: Fields, names: string[], prefix: string, describe: Describe) {
  for (const name of names) {
    const old = patterns(a[name]),
      next = patterns(b[name]);
    if (!old || !next) continue;
    const from = new Set(old),
      to = new Set(next);
    for (const value of from)
      if (!to.has(value)) describe(prefix + " " + name + " removed " + label(value) + ".");
    for (const value of to)
      if (!from.has(value)) describe(prefix + " " + name + " added " + label(value) + ".");
  }
}

function runner(before: unknown, after: unknown, describe: Describe) {
  const a = fields(before),
    b = fields(after);
  if (!a || !b) return;
  const left = fields(a.coverage),
    right = fields(b.coverage);
  if (left && right) {
    patternChanges(left, right, ["include", "exclude"], "Coverage", describe);
    thresholds(left.thresholds, right.thresholds, describe);
    if (left.enabled !== right.enabled) {
      if (right.enabled === false) describe("Coverage was explicitly disabled.");
      if (right.enabled === true) describe("Coverage was explicitly enabled.");
    }
  }
  thresholds(a.coverageThreshold, b.coverageThreshold, describe);
  patternChanges(
    a,
    b,
    ["collectCoverageFrom", "coveragePathIgnorePatterns", "forceCoverageMatch"],
    "Coverage",
    describe,
  );
  if (a.passWithNoTests !== b.passWithNoTests && typeof b.passWithNoTests === "boolean")
    describe(
      b.passWithNoTests ? "passWithNoTests now allows zero tests." : "passWithNoTests is now disabled.",
    );
  patternChanges(
    a,
    b,
    ["include", "exclude", "testMatch", "testPathIgnorePatterns"],
    "Test discovery",
    describe,
  );
}

const levels = ["off", "warn", "error"];
function severity(v: unknown) {
  const level = Array.isArray(v) ? v[0] : v;
  return typeof level === "number"
    ? levels[level]
    : typeof level === "string" && levels.includes(level)
      ? level
      : undefined;
}

// Align configurations by literal file scope instead of array index. No
// rule priority or effective glob expansion can be inferred from order alone.
function lintScopes(root: unknown) {
  const scopes = new Map<string, Fields[]>();
  const entries = Array.isArray(root) ? root : [root];
  for (const item of entries) {
    const config = fields(item);
    if (!config) continue;
    const overrides = Array.isArray(config.overrides) ? config.overrides : [];
    for (const entry of [config, ...overrides]) {
      const data = fields(entry);
      if (!data) continue;
      const files = patterns(data.files);
      if (!files) continue;
      const key = JSON.stringify(files);
      const list = scopes.get(key) ?? [];
      list.push(data);
      scopes.set(key, list);
    }
  }
  return scopes;
}

function lint(a: unknown, b: unknown, describe: Describe) {
  if (a === dynamic || b === dynamic) return;
  const left = lintScopes(a),
    right = lintScopes(b);
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(key) ?? [],
      next = right.get(key) ?? [];
    const files = JSON.parse(key) as string[];
    const scope = files.length ? " for " + label(files.join(", ")) : "";
    const ignores = ["ignores", "ignorePatterns", "excludedFiles"];
    const collected = (list: Fields[]) =>
      Object.fromEntries(
        ignores.map((name) => {
          const sets = list.map((x) => patterns(x[name]));
          return [name, sets.includes(undefined) ? dynamic : sets.flat()];
        }),
      );
    patternChanges(collected(old), collected(next), ignores, "Lint" + scope, describe);
    // Keep multiple blocks for the same glob independent. Cancel unchanged
    // declarations first so inserting an override does not shift every rule.
    function rules(list: Fields[]) {
      const result = new Map<string, string[]>();
      for (const item of list) {
        const block = fields(item.rules);
        if (!block) return;
        for (const [name, value] of Object.entries(block)) {
          const declarations = result.get(name) ?? [];
          declarations.push(severity(value) ?? "dynamic");
          result.set(name, declarations);
        }
      }
      return result;
    }
    const prior = rules(old),
      current = rules(next);
    if (!prior || !current) continue;
    for (const name of new Set([...prior.keys(), ...current.keys()])) {
      const from = prior.get(name) ?? [],
        to = current.get(name) ?? [];
      if (from.includes("dynamic") || to.includes("dynamic")) continue;
      const delta = levels.map(
        (level) => to.filter((v) => v === level).length - from.filter((v) => v === level).length,
      );
      const removed = levels.filter((_, i) => delta[i]! < 0),
        added = levels.filter((_, i) => delta[i]! > 0);
      const prefix = "Lint rule " + label(name) + scope;
      if (removed.length === 1 && added.length === 1 && delta.every((d) => Math.abs(d) <= 1)) {
        const x = removed[0]!,
          y = added[0]!;
        describe(
          prefix +
            " changed from " +
            x +
            " to " +
            y +
            " (" +
            (levels.indexOf(y) < levels.indexOf(x) ? "weaker" : "stronger") +
            ").",
        );
      } else {
        for (const x of removed) describe(prefix + " at " + x + " was removed. Check inherited rules.");
        for (const y of added)
          if (y === "off" || y === "warn")
            describe(prefix + " added at " + y + ". Check inherited settings and override order.");
      }
    }
  }
}

function coverageTool(name: string, before: unknown, after: unknown, describe: Describe) {
  const a = fields(before),
    b = fields(after);
  if (!a || !b) return;
  thresholds(a, b, describe, name + " ");
  patternChanges(a, b, ["include", "exclude"], "Coverage " + name, describe);
  for (const [key, alias] of [
    ["check-coverage", "checkCoverage"],
    ["per-file", "perFile"],
    ["all", "all"],
  ] as const) {
    const value = (x: Fields) =>
      key !== alias && Object.hasOwn(x, key) && Object.hasOwn(x, alias) ? dynamic : (x[key] ?? x[alias]);
    const old = value(a),
      next = value(b);
    if (old === next || old === dynamic || next === dynamic) continue;
    const prefix = "Coverage " + name + " " + key;
    if (next === false) describe(prefix + " was explicitly disabled.");
    else if (next === true) describe(prefix + " was enabled.");
    else if (next === undefined) describe(prefix + " was removed. Check inherited settings.");
  }
}

function settings({ path, before, after }: Change, describe: Describe) {
  const tool = /(?:^|\/)\.c8rc(?:\.json)?$/i.test(path)
    ? "c8"
    : /(?:^|\/)(?:\.nycrc(?:\.(?:json|ya?ml))?|nyc\.config\.[cm]?js)$/i.test(path)
      ? "nyc"
      : undefined;
  if (tool) return coverageTool(tool, config(path, before), config(path, after), describe);
  if (
    !/(?:^|\/)(?:package\.json|(?:vitest(?:\.[^/]*)?|vite|jest|rstest|eslint|oxlint)\.config\.[cm]?[jt]s|\.eslintrc\.json|\.oxlintrc\.json)$/i.test(
      path,
    )
  )
    return;
  const old = config(path, before),
    next = config(path, after);
  if (/(?:^|\/)\.?(?:eslint|oxlint)/i.test(path)) return lint(old, next, describe);
  const a = fields(old),
    b = fields(next);
  if (!a || !b) return;
  if (/(?:^|\/)package\.json$/.test(path)) {
    for (const name of ["vitest", "jest"]) runner(a[name], b[name], describe);
    for (const name of ["c8", "nyc"]) coverageTool(name, a[name], b[name], describe);
    lint(a.eslintConfig, b.eslintConfig, describe);
    const left = fields(a.scripts),
      right = fields(b.scripts);
    if (!left || !right) return;
    for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!/^(?:test|lint|ci|check|typecheck|coverage|verify|build)(?:$|:)/i.test(name)) continue;
      const x = left[name],
        y = right[name];
      if (x === y) continue;
      const prefix = "Package script " + label(name) + " ";
      if (typeof x === "string" && y === undefined) describe(prefix + "was removed.");
      else if (typeof y === "string") {
        const change = commandChange(typeof x === "string" ? x : "", y);
        describe(prefix + (change ?? "changed. Review the command and exit status."));
      }
    }
  } else {
    if (/(?:^|\/)vite(?:st)?[.]/i.test(path)) runner(a.test, b.test, describe);
    else runner(a, b, describe);
  }
}

// Explain existing protected findings without creating a second blocker,
// changing declaration identities, or weakening path protection.
export function protectionReviews(changes: Change[], partial: boolean) {
  const notes = new Map<string, string[]>();
  function add(path: string, text: string) {
    const list = notes.get(path) ?? [];
    if (list.length < 9 && !list.includes(text)) list.push(text);
    notes.set(path, list);
  }
  for (const c of changes) settings(c, (text) => add(c.path, text));
  workflowChanges(changes, partial, add);
  const result = new Map<string, Review>();
  for (const [path, list] of notes)
    result.set(path, {
      confidence: "direct",
      reason: list.slice(0, 8).join(" ") + (list.length > 8 ? " Other settings also changed." : ""),
    });
  return result;
}
