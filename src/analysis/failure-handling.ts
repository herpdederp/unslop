import ts from "typescript";
import { contextOwner, frameworkName, has, lexicalBinding, visit } from "./syntax.js";
import { literalTable, tableExpression } from "./test-tables.js";

export function logging(expression: ts.Expression) {
  if (!ts.isCallExpression(expression)) return false;
  const target = expression.expression;
  return (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "console" &&
    !lexicalBinding(target.expression) &&
    /^(log|warn|error|debug|info|trace)$/.test(target.name.text)
  );
}

// Prove only simple paths. Arbitrary calls can fail the test, forward the
// error or reject a promise. Branches can choose more than one outcome.
function quietValue(expr: ts.Expression) {
  return (
    ts.isLiteralExpression(expr) ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expr) && expr.text === "undefined" && !lexicalBinding(expr)) ||
    logging(expr)
  );
}

function completion(block: ts.Block, cleanup = false) {
  for (const statement of block.statements) {
    if (ts.isEmptyStatement(statement)) continue;
    if (ts.isExpressionStatement(statement) && (cleanup || logging(statement.expression))) continue;
    if (cleanup && ts.isVariableStatement(statement)) continue;
    if (ts.isReturnStatement(statement) && (!statement.expression || quietValue(statement.expression)))
      return "return";
    if (ts.isThrowStatement(statement)) return "throw";
    return "unknown";
  }
  return "normal";
}

export function promiseMatcher(call: ts.CallExpression) {
  let target = call.expression;
  while (ts.isPropertyAccessExpression(target)) {
    if (/^(resolves|rejects)$/.test(target.name.text)) return true;
    target = target.expression;
  }
  return false;
}

// Only follow a direct binding. A function declaration is writable, so
// reject it if the name is assigned, redeclared or used as a write target.
const uncertainHandlers = new WeakMap<ts.SourceFile, Set<string>>();
function handlerBody(expression: ts.Expression) {
  const target = tableExpression(expression);
  if (ts.isArrowFunction(target) || ts.isFunctionExpression(target)) return target.body;
  if (!ts.isIdentifier(target)) return;
  const decl = lexicalBinding(target);
  if (!decl) return;
  if (
    ts.isVariableDeclaration(decl) &&
    ts.isVariableDeclarationList(decl.parent) &&
    decl.parent.flags & ts.NodeFlags.Const &&
    decl.initializer &&
    decl.end <= target.pos
  ) {
    const init = tableExpression(decl.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init.body;
  }
  if (!ts.isFunctionDeclaration(decl) || decl.asteriskToken) return;
  const file = target.getSourceFile();
  let unsafe = uncertainHandlers.get(file);
  if (!unsafe) {
    const seen = new Set<string>(),
      blocked = new Set<string>();
    visit(file, (n) => {
      if (!ts.isIdentifier(n)) return;
      const p = n.parent;
      if ((ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p)) && p.name === n) {
        if (seen.has(n.text)) blocked.add(n.text);
        seen.add(n.text);
      } else if (
        (ts.isBinaryExpression(p) &&
          p.left === n &&
          p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        ts.isArrayLiteralExpression(p) ||
        ts.isObjectLiteralExpression(p) ||
        ts.isShorthandPropertyAssignment(p) ||
        ts.isPropertyAssignment(p) ||
        ts.isForOfStatement(p) ||
        ts.isForInStatement(p)
      )
        blocked.add(n.text);
    });
    uncertainHandlers.set(file, (unsafe = blocked));
  }
  return unsafe.has(target.text) ? undefined : decl.body;
}

function synchronousCallback(fn: ts.SignatureDeclaration) {
  if (
    !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
    fn.asteriskToken ||
    has(fn, ts.SyntaxKind.AsyncKeyword)
  )
    return false;
  const call = fn.parent;
  return (
    ts.isCallExpression(call) &&
    call.arguments[0] === fn &&
    ts.isPropertyAccessExpression(call.expression) &&
    /^(forEach|map|filter|some|every|find|findIndex|reduce|reduceRight|flatMap)$/.test(
      call.expression.name.text,
    ) &&
    !!literalTable(call.expression.expression)
  );
}

// A catch on the subject of expect() handles a different promise. Only
// inspect the chain immediately *outside* the recognized matcher.
export function swallowedFailure(call: ts.CallExpression) {
  // Soft checks and assertion-count declarations report through the
  // framework after the callback. A surrounding catch cannot silence them.
  let root = call.expression;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) {
    if (ts.isPropertyAccessExpression(root) && /^(soft|assertions|hasAssertions)$/.test(root.name.text))
      return;
    root = root.expression;
  }
  if (
    !ts.isIdentifier(root) ||
    (!/^(expect|assert|should)$/.test(frameworkName(root)) && !contextOwner(root))
  )
    return;
  if (promiseMatcher(call)) {
    const member = call.parent;
    if (
      ts.isPropertyAccessExpression(member) &&
      member.name.text === "catch" &&
      ts.isCallExpression(member.parent) &&
      member.parent.expression === member
    ) {
      const handler = member.parent.arguments[0];
      const body = handler && handlerBody(handler);
      if (body) {
        const quiet = ts.isBlock(body) ? ["normal", "return"].includes(completion(body)) : quietValue(body);
        if (quiet) return { handler: member.name, kind: "promise catch" };
      }
    }
    // A synchronous try cannot catch a deferred rejection.
    if (!ts.isAwaitExpression(call.parent)) return;
  }
  for (let child: ts.Node = call; child.parent; child = child.parent) {
    const parent = child.parent;
    if (ts.isFunctionLike(parent) && !synchronousCallback(parent)) return;
    if (!ts.isTryStatement(parent) || child === parent.finallyBlock) continue;
    if (parent.finallyBlock) {
      const outcome = completion(parent.finallyBlock, true);
      if (outcome === "return") return { handler: parent.finallyBlock, kind: "finally return" };
      if (outcome === "unknown") return;
      // A throw here reaches the outer catch, never this try's own catch.
      if (outcome === "throw") continue;
    }
    if (child !== parent.tryBlock || !parent.catchClause) continue;
    const outcome = completion(parent.catchClause.block);
    if (outcome === "unknown") return;
    if (outcome !== "throw") return { handler: parent.catchClause, kind: "catch" };
  }
  return;
}
