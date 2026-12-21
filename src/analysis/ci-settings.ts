import ts from "typescript";
import type { Change, Review } from "./evidence.js";
import { parseSource } from "./syntax.js";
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
  if (/\.json$/.test(path)) {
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
function runner(before: unknown, after: unknown, describe: Describe) {
  const a = fields(before),
    b = fields(after);
  if (!a || !b) return;
  const left = fields(a.coverage),
    right = fields(b.coverage);
  if (left && right) {
    thresholds(left.thresholds, right.thresholds, describe);
    if (left.enabled !== right.enabled) {
      if (right.enabled === false) describe("Coverage was explicitly disabled.");
      if (right.enabled === true) describe("Coverage was explicitly enabled.");
    }
  }
  thresholds(a.coverageThreshold, b.coverageThreshold, describe);
  if (a.passWithNoTests !== b.passWithNoTests && typeof b.passWithNoTests === "boolean")
    describe(
      b.passWithNoTests ? "passWithNoTests now allows zero tests." : "passWithNoTests is now disabled.",
    );
  for (const name of ["include", "exclude", "testMatch", "testPathIgnorePatterns"]) {
    const list = (v: unknown) =>
      v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined;
    const old = list(a[name]),
      next = list(b[name]);
    if (!old || !next) continue;
    const from = new Set(old),
      to = new Set(next);
    for (const value of from)
      if (!to.has(value)) describe("Test discovery " + name + " removed " + label(value) + ".");
    for (const value of to)
      if (!from.has(value)) describe("Test discovery " + name + " added " + label(value) + ".");
  }
}
function lint(a: unknown, b: unknown, describe: Describe) {
  const left = Array.isArray(a) ? a : [a],
    right = Array.isArray(b) ? b : [b];
  const levels = ["off", "warn", "error"];
  function severity(v: unknown) {
    const level = Array.isArray(v) ? v[0] : v;
    return typeof level === "number"
      ? levels[level]
      : typeof level === "string" && levels.includes(level)
        ? level
        : undefined;
  }
  if (left.length !== right.length) return;
  for (const [i, value] of left.entries()) {
    const prior = fields(value),
      next = fields(right[i]);
    if (!prior || !next) continue;
    const a = fields(prior.rules),
      b = fields(next.rules);
    if (
      !a ||
      !b ||
      prior.files === dynamic ||
      next.files === dynamic ||
      JSON.stringify(prior.files) !== JSON.stringify(next.files)
    )
      continue;
    for (const name of Object.keys(a)) {
      const x = severity(a[name]),
        y = severity(b[name]);
      if (!x || x === y) continue;
      if (y)
        describe(
          "Lint rule " +
            label(name) +
            " changed from " +
            x +
            " to " +
            y +
            " (" +
            (levels.indexOf(y) < levels.indexOf(x) ? "weaker" : "stronger") +
            ").",
        );
      else if (!Object.hasOwn(b, name))
        describe("Lint rule " + label(name) + " at " + x + " was removed. Check inherited rules.");
    }
  }
}

function settings({ path, before, after }: Change, describe: Describe) {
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
