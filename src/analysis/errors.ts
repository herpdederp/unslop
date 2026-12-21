import ts from "typescript";
import { lexicalBinding } from "./syntax.js";

function value(n: ts.Expression) {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isTypeAssertionExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isNonNullExpression(n)
  )
    n = n.expression;
  return n;
}

function name(node: ts.Expression) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    return node.argumentExpression.text;
  return "";
}

function unboundUndefined(expr: ts.Expression) {
  return ts.isIdentifier(expr) && expr.text === "undefined" && !lexicalBinding(expr);
}

function failureState(expr: ts.Expression): boolean {
  if (ts.isStringLiteralLike(expr)) return /^(?:error|failed|failure|unavailable)$/i.test(expr.text);
  if (!ts.isObjectLiteralExpression(expr)) return false;
  // Do not infer the final state through a spread or an overriding property.
  const keys = new Set<string>();
  let failed = false;
  for (const p of expr.properties) {
    if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return false;
    if (!ts.isIdentifier(p.name) && !ts.isStringLiteralLike(p.name)) return false;
    const key = p.name.text;
    if (keys.has(key)) return false;
    keys.add(key);
    const v = ts.isPropertyAssignment(p) ? value(p.initializer) : p.name;
    if (/^(ok|success)$/.test(key) && v.kind === ts.SyntaxKind.TrueKeyword) return false;
    if (key === "error" && ts.isIdentifier(v) && !unboundUndefined(v)) {
      const declaration = lexicalBinding(v);
      if (declaration && ts.isCatchClause(declaration.parent)) failed = true;
    }
    if (/^(ok|success)$/.test(key) && v.kind === ts.SyntaxKind.FalseKeyword) failed = true;
    if (/^(failed|hasError|isError)$/.test(key) && v.kind === ts.SyntaxKind.TrueKeyword) failed = true;
    if (/^(kind|status|type|state)$/.test(key) && ts.isStringLiteralLike(v) && failureState(v))
      failed = true;
  }
  return failed;
}

function handlesState(target: string, argument?: ts.Expression) {
  if (!argument) return false;
  const expr = value(argument);
  if (
    /^(?:(?:set|show|render|paint|display)\w*(?:Error(?:Message)?|Failed)|error|errorMessage|failed)$/.test(
      target,
    )
  )
    return (
      !unboundUndefined(expr) &&
      expr.kind !== ts.SyntaxKind.NullKeyword &&
      expr.kind !== ts.SyntaxKind.FalseKeyword &&
      !(ts.isNumericLiteral(expr) && Number(expr.text) === 0) &&
      !ts.isVoidExpression(expr) &&
      !(ts.isStringLiteralLike(expr) && !expr.text)
    );
  return /^(?:set\w*(?:State|Status)|state|status)$/.test(target) && failureState(expr);
}

const standardReporters = new Set(["report", "log", "warn", "error", "captureException"]);
export function discardsError(clause: ts.CatchClause, reporters?: ReadonlySet<string>) {
  function handled(node: ts.Node): boolean {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isCatchClause(node)) return false;
    if (ts.isThrowStatement(node)) return true;
    if (ts.isReturnStatement(node) && node.expression) {
      const expr = value(node.expression);
      if (
        clause.variableDeclaration &&
        ts.isIdentifier(expr) &&
        lexicalBinding(expr) === clause.variableDeclaration
      )
        return true;
      if (
        ts.isCallExpression(expr) &&
        /^(?:unavailable|err|fail|failure|reject)$/.test(name(expr.expression))
      )
        return true;
      if (failureState(expr)) return true;
    }
    if (ts.isCallExpression(node)) {
      const target = name(node.expression);
      if (
        standardReporters.has(target) ||
        reporters?.has(target) ||
        handlesState(target, node.arguments[0])
      )
        return true;
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      handlesState(name(node.left), node.right)
    )
      return true;
    return !!ts.forEachChild(node, handled);
  }
  return !handled(clause.block);
}

// A rejection handler may intentionally return a fallback. Only count inline
// handlers that do nothing or explicitly discard the supplied argument.
export function emptyRejection(call: ts.CallExpression) {
  if (call.arguments.length !== 1 || name(call.expression) !== "catch") return false;
  const handler = value(call.arguments[0]!);
  if (
    (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) ||
    handler.asteriskToken ||
    handler.parameters.some((p) => p.initializer || !ts.isIdentifier(p.name))
  )
    return false;
  const reason = handler.parameters[0];
  function discarded(input: ts.Expression) {
    const expr = value(input);
    if (unboundUndefined(expr)) return true;
    if (!ts.isVoidExpression(expr)) return false;
    const operand = value(expr.expression);
    return (
      ts.isNumericLiteral(operand) ||
      unboundUndefined(operand) ||
      (!!reason && ts.isIdentifier(operand) && lexicalBinding(operand) === reason)
    );
  }
  if (!ts.isBlock(handler.body)) return discarded(handler.body);
  return handler.body.statements.every(
    (s) =>
      ts.isEmptyStatement(s) ||
      (ts.isReturnStatement(s) && (!s.expression || discarded(s.expression))) ||
      (ts.isExpressionStatement(s) && discarded(s.expression)),
  );
}
