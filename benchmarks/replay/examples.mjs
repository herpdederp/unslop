// Use only syntactically literal sample calls. Do not load a test,
// an imported module, the repository configuration or any dependencies.
// This produces examples to check in isolation, not a reconstruction of
// the test runner, its fixtures or the full application.
import { posix as path } from "node:path";
import ts from "typescript";
import { parseSource, visit } from "../../dist/src/analysis/syntax.js";
const unsupported = Symbol("unsupported");
function reject() {
  throw unsupported;
}
const reserved = new Set(["__proto__", "constructor", "prototype"]);
function unwrap(node) {
  if (!node) return reject();
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression;
  return node;
}
function data(node, remaining = 12) {
  if (remaining <= 0) return reject();
  node = unwrap(node);
  const child = (n) => data(n, remaining - 1);
  if (ts.isNumericLiteral(node) && Number.isFinite(+node.text)) return +node.text;
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand) &&
    +node.operand.text
  )
    return -child(node.operand);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(child);
  if (ts.isObjectLiteralExpression(node)) {
    const props = node.properties.map((p) => {
      if (
        !ts.isPropertyAssignment(p) ||
        !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ||
        reserved.has(p.name.text)
      )
        return reject();
      return [p.name.text, child(p.initializer)];
    });
    if (new Set(props.map((x) => x[0])).size !== props.length) return reject();
    return Object.fromEntries(props);
  }
  return reject();
}
function imports(file) {
  const names = new Map();
  for (const stmt of file.statements) {
    if (
      !ts.isImportDeclaration(stmt) ||
      !ts.isStringLiteral(stmt.moduleSpecifier) ||
      !stmt.importClause ||
      stmt.importClause.isTypeOnly
    )
      continue;
    const where = stmt.moduleSpecifier.text;
    if (!/^\.\.?\//.test(where) || where.includes("\\")) continue;
    const imp = stmt.importClause;
    if (imp.name) names.set(imp.name.text, [where, "default"]);
    if (imp.namedBindings && ts.isNamedImports(imp.namedBindings))
      for (const item of imp.namedBindings.elements) {
        if (!item.isTypeOnly) names.set(item.name.text, [where, (item.propertyName ?? item.name).text]);
      }
  }
  return names;
}
function callValue(input, bindings) {
  let actual = unwrap(input);
  const access = [];
  while (ts.isPropertyAccessExpression(actual) || ts.isElementAccessExpression(actual)) {
    if (actual.questionDotToken || access.length > 3) return reject();
    const key = ts.isElementAccessExpression(actual) ? data(actual.argumentExpression) : actual.name.text;
    if ((typeof key !== "string" && !Number.isSafeInteger(key)) || reserved.has(key)) return reject();
    access.unshift(key);
    actual = unwrap(actual.expression);
  }
  if (!ts.isCallExpression(actual) || actual.questionDotToken || !ts.isIdentifier(actual.expression))
    return reject();
  const ref = bindings.get(actual.expression.text);
  if (!ref || reserved.has(ref[1])) return reject();
  const [spec, fn] = ref;
  const args = actual.arguments.map((n) => data(n));
  return { spec, fn, args, access };
}
function assertion(node, bindings) {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    node.questionDotToken ||
    node.expression.questionDotToken
  )
    return;
  const receiver = node.expression.expression;
  const matcher = node.expression.name.text;
  let input,
    target = node.arguments[0],
    op = matcher;
  if (
    ts.isCallExpression(receiver) &&
    ts.isIdentifier(receiver.expression) &&
    receiver.expression.text === "expect"
  ) {
    if (receiver.arguments.length !== 1) return;
    input = receiver.arguments[0];
  } else if (
    ts.isIdentifier(receiver) &&
    receiver.text === "assert" &&
    /^(?:equal|strictEqual|deepStrictEqual|deepEqual)$/.test(matcher)
  ) {
    [input, target] = node.arguments;
    op = "assert." + op;
  } else return;
  if (
    !input ||
    !/^(?:toEqual|toBe|toStrictEqual|toBeNull|toBeUndefined|assert\.(?:equal|strictEqual|deepStrictEqual|deepEqual))$/.test(
      op,
    )
  )
    return;
  const want = op === "toBeUndefined" || op === "toBeNull" ? null : data(target);
  if ((op === "toBe" || op === "assert.strictEqual") && want !== null && typeof want === "object") return;
  let kind = "direct";
  if (ts.isIdentifier(input)) {
    // Permit "const result = fn(literal); expect(result).toBe(value)".
    // It must be the entire immediately preceding statement.
    const stmt = node.parent;
    if (!ts.isExpressionStatement(stmt) || !ts.isBlock(stmt.parent)) return;
    const lines = stmt.parent.statements;
    const prev = lines[lines.indexOf(stmt) - 1];
    if (!prev || !ts.isVariableStatement(prev)) return;
    const { declarations, flags } = prev.declarationList;
    if (!(flags & ts.NodeFlags.Const) || declarations.length !== 1) return;
    const binding = declarations[0];
    if (!ts.isIdentifier(binding.name) || binding.name.text !== input.text) return;
    kind = "preceding";
    input = binding.initializer;
  }
  const value = callValue(input, bindings);
  let inside = false;
  for (let scope = node.parent; scope; scope = scope.parent) {
    if (!ts.isCallExpression(scope)) continue;
    if (!ts.isIdentifier(scope.expression)) return;
    if (/^(?:test|it)$/.test(scope.expression.text)) inside = true;
    else if (scope.expression.text !== "describe") return;
  }
  if (!inside) return;
  return { ...value, op, want, kind };
}
function find(fileName, content) {
  const file = parseSource(fileName, content);
  if (file.parseDiagnostics?.length) return null;
  const bindings = imports(file),
    records = new Map();
  if (bindings.size === 0) return records;
  visit(file, (node) => {
    let row;
    try {
      row = assertion(node, bindings);
    } catch (e) {
      if (e !== unsupported) throw e;
    }
    if (!row) return;
    const { spec, fn, args, access, op, want } = row;
    const key = JSON.stringify([spec, fn, args, access, op, want]);
    if (key.length > 5000 || records.has(key)) return;
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    records.set(key, { ...row, test: fileName, line });
  });
  return records;
}
function stem(name) {
  return name.replace(/\.[cm]?[jt]sx?$/i, "");
}
export function extract(test, paths) {
  const items = find(test.path, test.after);
  if (!items?.size) return [];
  const old = test.before ? find(test.path, test.before) : new Map();
  if (!old) return [];
  const results = [];
  for (const [key, value] of items) {
    if (old.has(key)) continue;
    const { spec, ...row } = value;
    const base = path.join(path.dirname(test.path), spec);
    if (!base || base.startsWith("../") || path.isAbsolute(base)) continue;
    const choices = [stem(base), stem(base) + "/index"];
    const files = paths.filter((u) => choices.includes(stem(u)));
    if (files.length === 1) results.push({ ...row, path: files[0] });
  }
  return results;
}
