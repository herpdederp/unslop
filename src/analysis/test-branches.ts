import ts from "typescript";
import { lexicalBinding, syntaxKey } from "./syntax.js";

function unwrap(expr: ts.Expression) {
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr))
    expr = expr.expression;
  return expr;
}
function member(expr: ts.Expression) {
  const access = unwrap(expr);
  if (ts.isPropertyAccessExpression(access))
    return { base: unwrap(access.expression), name: access.name.text };
  if (ts.isElementAccessExpression(access) && ts.isStringLiteralLike(access.argumentExpression))
    return { base: unwrap(access.expression), name: access.argumentExpression.text };
  return;
}

function variable(expr: ts.Expression) {
  const key = member(expr);
  const env = key && member(key.base);
  if (!key || !env || env.name !== "env") return;
  const root = env.base;
  if (
    ts.isMetaProperty(root) &&
    root.keywordToken === ts.SyntaxKind.ImportKeyword &&
    root.name.text === "meta"
  )
    return key.name;
  if (!ts.isIdentifier(root)) return;
  const decl = lexicalBinding(root);
  if (!decl) return root.text === "process" ? key.name : undefined;
  if (ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
    const clause = ts.isImportClause(decl) ? decl : decl.parent;
    const spec = clause.parent.moduleSpecifier;
    if (!clause.isTypeOnly && ts.isStringLiteral(spec) && /^(node:)?process$/.test(spec.text))
      return key.name;
  }
  return;
}

function flag(expr: ts.Expression, compare?: ts.Expression) {
  const key = variable(expr);
  if (key === "NODE_ENV" || key === "MODE")
    return compare && ts.isStringLiteralLike(compare) && compare.text === "test" ? key : undefined;
  return key && /^(VITEST|VITEST_WORKER_ID|VITEST_POOL_ID|JEST_WORKER_ID|NODE_TEST_CONTEXT)$/.test(key)
    ? key
    : undefined;
}

function testCondition(expr: ts.Expression): string | undefined {
  const e = unwrap(expr);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken)
    return testCondition(e.operand);
  if (!ts.isBinaryExpression(e)) return flag(e);
  const k = e.operatorToken.kind;
  if (k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken)
    return testCondition(e.left) ?? testCondition(e.right);
  if (
    k === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    k === ts.SyntaxKind.EqualsEqualsToken ||
    k === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    k === ts.SyntaxKind.ExclamationEqualsToken
  )
    return flag(e.left, unwrap(e.right)) ?? flag(e.right, unwrap(e.left));
  return;
}

function returned(statement?: ts.Statement) {
  if (statement && ts.isBlock(statement)) statement = statement.statements.at(-1);
  return statement && ts.isReturnStatement(statement) ? statement : undefined;
}

// Limit the signal to executable return paths. A log statement, a string
// containing a flag and a callback installed by an if do not select a result.
export function testReturn(node: ts.IfStatement | ts.ConditionalExpression) {
  const condition = ts.isIfStatement(node) ? node.expression : node.condition;
  const key = testCondition(condition);
  if (!key) return;
  let left: ts.Expression | undefined, right: ts.Expression | undefined;
  if (ts.isConditionalExpression(node)) {
    let owner: ts.Node = node.parent;
    while (ts.isParenthesizedExpression(owner) || ts.isAsExpression(owner)) owner = owner.parent;
    if (!ts.isReturnStatement(owner) && !ts.isArrowFunction(owner)) return;
    left = node.whenTrue;
    right = node.whenFalse;
  } else {
    const first = returned(node.thenStatement);
    const other = returned(node.elseStatement);
    if (!first && !other) return;
    left = first?.expression;
    right = other?.expression;
    if (!node.elseStatement && ts.isBlock(node.parent)) {
      const siblings = node.parent.statements;
      const next = siblings[siblings.indexOf(node) + 1];
      if (next && ts.isReturnStatement(next)) right = next.expression;
    }
  }
  if (left && right && syntaxKey(unwrap(left)) === syntaxKey(unwrap(right))) return;
  if (!left && !right) return;
  return {
    key: JSON.stringify([syntaxKey(condition), left && syntaxKey(left), right && syntaxKey(right)]),
    reason: key + " selects a return path. Verify the test exercises the production result.",
  };
}
