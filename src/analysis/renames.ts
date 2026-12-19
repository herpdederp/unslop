import ts from "typescript";
import { assertion } from "./assertions.js";
import { enabledRegistration, guardKey, sameEnvironment } from "./execution.js";
import { parameterTable } from "./rstest.js";
import { identifiers, lexicalBinding, syntaxKey, testScope, visit } from "./syntax.js";

const callback = (n: ts.Node) => ts.isArrowFunction(n) || ts.isFunctionExpression(n);

// Added declarations can affect earlier reads through hoisting or the temporal
// dead zone. A new name must be fresh even when introduced after all checks.
function fresh(name: ts.BindingName, used: Set<string>) {
  return identifiers(name).every((id) => !used.has(id));
}

function additions(step: ts.Statement, used: Set<string>): boolean {
  if (ts.isExpressionStatement(step)) return true;
  if (ts.isTryStatement(step) && !step.catchClause && step.finallyBlock)
    return [...step.tryBlock.statements, ...step.finallyBlock.statements].every((s) => additions(s, used));
  return (
    ts.isVariableStatement(step) &&
    !!(step.declarationList.flags & ts.NodeFlags.BlockScoped) &&
    step.declarationList.declarations.every((d) => fresh(d.name, used))
  );
}

// Expressions inside an assertion can still mutate a fixture or move time.
export function changesState(call: ts.CallExpression) {
  let effect = false;
  visit(call, (n) => {
    if (
      ts.isDeleteExpression(n) ||
      ts.isPostfixUnaryExpression(n) ||
      (ts.isPrefixUnaryExpression(n) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) ||
      (ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      (ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        /^(?:advanceTimers|runAllTimers|runOnlyPendingTimers|setSystemTime|mockReset|mockClear|mockRestore)/.test(
          n.expression.name.text,
        ))
    )
      effect = true;
  });
  return effect;
}

function observation(step: ts.Statement, used: Set<string>) {
  if (ts.isExpressionStatement(step) && ts.isCallExpression(step.expression))
    return !!assertion(step.expression)?.subject && !changesState(step.expression);
  if (!ts.isVariableStatement(step) || !(step.declarationList.flags & ts.NodeFlags.Const)) return false;
  return step.declarationList.declarations.every(
    ({ name, initializer }) =>
      ts.isIdentifier(name) &&
      fresh(name, used) &&
      initializer &&
      (ts.isArrowFunction(initializer) ||
        ts.isLiteralExpression(initializer) ||
        (ts.isCallExpression(initializer) &&
          ts.isPropertyAccessExpression(initializer.expression) &&
          ts.isIdentifier(initializer.expression.expression) &&
          initializer.expression.name.text === "querySelector" &&
          initializer.arguments.length === 1 &&
          ts.isStringLiteralLike(initializer.arguments[0]!))),
  );
}

// Destructuring a previously unused result alongside the original fields
// must leave the initializer and each original binding intact.
function moreBindings(a: ts.Statement, b: ts.Statement, used: Set<string>) {
  if (!ts.isVariableStatement(a) || !ts.isVariableStatement(b)) return false;
  const old = a.declarationList.declarations[0]?.name;
  const next = b.declarationList.declarations[0]?.name;
  if (
    !old ||
    !next ||
    !ts.isObjectBindingPattern(old) ||
    !ts.isObjectBindingPattern(next) ||
    old.elements.some((e) => e.dotDotDotToken)
  )
    return false;
  const extra = next.elements.slice(old.elements.length);
  return (
    extra.length > 0 &&
    extra.every(
      (e) =>
        ts.isIdentifier(e.name) &&
        !e.propertyName &&
        !e.initializer &&
        !e.dotDotDotToken &&
        fresh(e.name, used),
    ) &&
    syntaxKey(a) === syntaxKey(b, new Set(extra))
  );
}

function sameDeclaration(a: ts.Statement, b: ts.Statement) {
  if (!ts.isVariableStatement(a) || !ts.isVariableStatement(b)) return false;
  const x = a.declarationList,
    y = b.declarationList;
  return (
    !!(x.flags & ts.NodeFlags.Const) &&
    !!(y.flags & ts.NodeFlags.Let) &&
    x.declarations.length === 1 &&
    y.declarations.length === 1 &&
    syntaxKey(x.declarations[0]!) === syntaxKey(y.declarations[0]!)
  );
}

// Only open the final callback of an unchanged wrapper or a terminal try
// with identical cleanup. A suffix inside an earlier step could affect the
// next original assertion, even if that assertion has exactly the same text.
function bodyExtends(
  a: ts.Node,
  b: ts.Node,
  used: Set<string>,
  left?: Projection,
  right?: Projection,
): boolean {
  if (ts.isBlock(a) && ts.isBlock(b)) {
    let i = 0;
    for (const step of b.statements) {
      if (right?.get(step) === null) continue;
      const old = a.statements[i];
      if (!old) {
        if (!additions(step, used)) return false;
      } else if (
        syntaxKey(old, undefined, left) === syntaxKey(step, undefined, right) ||
        (!right && (moreBindings(old, step, used) || sameDeclaration(old, step))) ||
        (i === a.statements.length - 1 && bodyExtends(old, step, used, left, right))
      )
        i++;
      else if (!observation(step, used)) return false;
    }
    return i === a.statements.length;
  }
  if (ts.isTryStatement(a) && ts.isTryStatement(b) && !a.catchClause && !b.catchClause)
    return (
      syntaxKey(a, a.tryBlock) === syntaxKey(b, b.tryBlock) &&
      bodyExtends(a.tryBlock, b.tryBlock, used, left, right)
    );
  if (
    ts.isExpressionStatement(a) &&
    ts.isExpressionStatement(b) &&
    ts.isAwaitExpression(a.expression) &&
    ts.isAwaitExpression(b.expression)
  )
    return bodyExtends(a.expression.expression, b.expression.expression, used, left, right);
  if (ts.isCallExpression(a) && ts.isCallExpression(b)) {
    const index = a.arguments.findIndex(callback),
      before = a.arguments[index],
      after = b.arguments[index];
    return (
      !!before &&
      !!after &&
      callback(before) &&
      callback(after) &&
      syntaxKey(a, before.body) === syntaxKey(b, after.body) &&
      bodyExtends(before.body, after.body, used, left, right)
    );
  }
  return false;
}

type Callback = ts.ArrowFunction | ts.FunctionExpression;
type Projection = Map<ts.Node, ts.Node | null>;

function literal(n: ts.Node) {
  return (
    ts.isStringLiteral(n) ||
    ts.isNumericLiteral(n) ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword
  );
}

function rows(call: ts.CallExpression, fn: Callback) {
  const builder = call.expression;
  if (ts.isIdentifier(builder) && !fn.parameters.length)
    return { runner: builder.text, rows: [[] as ts.Expression[]] };
  if (
    !ts.isCallExpression(builder) ||
    !ts.isPropertyAccessExpression(builder.expression) ||
    !ts.isIdentifier(builder.expression.expression) ||
    builder.expression.name.text !== "each" ||
    builder.arguments.length !== 1 ||
    builder.questionDotToken ||
    builder.expression.questionDotToken ||
    fn.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || p.initializer)
  )
    return;
  let list = builder.arguments[0]!;
  if (ts.isAsExpression(list)) list = list.expression;
  // Bound the number of traversals of a callback on generated input.
  if (!ts.isArrayLiteralExpression(list) || !list.elements.length || list.elements.length > 64) return;
  if (
    list.elements.some(
      (r) => ts.isArrayLiteralExpression(r) !== ts.isArrayLiteralExpression(list.elements[0]!),
    )
  )
    return;
  const rows = list.elements.map((r) => (ts.isArrayLiteralExpression(r) ? [...r.elements] : [r]));
  if (rows.some((r) => r.length !== fn.parameters.length || !r.every(literal))) return;
  return { runner: builder.expression.expression.text, rows };
}

// Specialize only newly added columns bound to primitive literal values.
// Never substitute property names, shorthand keys or shadowed parameters.
function project(body: ts.Node, values: Map<ts.Node, ts.Expression>) {
  const map: Projection = new Map();
  const value = (id: ts.Node) => (ts.isIdentifier(id) ? values.get(lexicalBinding(id)!) : undefined);
  visit(body, (n) => {
    if (ts.isVariableDeclaration(n) && n.type) map.set(n.type, null);
    if (ts.isAsExpression(n) && n.type.getText() === "const") map.set(n, n.expression);
    if (
      ts.isIdentifier(n) &&
      !ts.isShorthandPropertyAssignment(n.parent) &&
      !("name" in n.parent && n.parent.name === n)
    ) {
      const v = value(n);
      if (v) map.set(n, v);
    }
    if (!ts.isConditionalExpression(n) && !ts.isIfStatement(n)) return;
    const condition = ts.isIfStatement(n) ? n.expression : n.condition;
    if (!ts.isBinaryExpression(condition) || !literal(condition.right)) return;
    const op = condition.operatorToken.kind,
      lhs = value(condition.left);
    if (
      !lhs ||
      (op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken)
    )
      return;
    const equal =
      ts.isNumericLiteral(lhs) && ts.isNumericLiteral(condition.right)
        ? Number(lhs.text) === Number(condition.right.text)
        : syntaxKey(lhs) === syntaxKey(condition.right);
    const take = equal === (op === ts.SyntaxKind.EqualsEqualsEqualsToken);
    if (ts.isConditionalExpression(n)) map.set(n, take ? n.whenTrue : n.whenFalse);
    else if (!take && !n.elseStatement && ts.isBlock(n.parent)) map.set(n, null);
  });
  return map;
}

function preservesRows(
  a: ts.CallExpression,
  b: ts.CallExpression,
  before: Callback,
  after: Callback,
  used: Set<string>,
) {
  const old = rows(a, before),
    next = rows(b, after);
  if (!old || !next || old.runner !== next.runner || !ts.isCallExpression(b.expression)) return false;
  const shell = (call: ts.CallExpression, fn: Callback) =>
    syntaxKey(call, new Set([call.expression, call.arguments[0]!, fn.body, ...fn.parameters]));
  if (shell(a, before) !== shell(b, after)) return false;
  const indexes = before.parameters.map((p) =>
    after.parameters.findIndex((q) => syntaxKey(p) === syntaxKey(q)),
  );
  if (indexes.includes(-1)) return false;
  const extra = after.parameters.filter((_, i) => !indexes.includes(i));
  if (extra.some((p) => !fresh(p.name, used))) return false;
  const left = project(before.body, new Map());
  // Match an ordered subsequence of distinct rows. An extra row may take
  // another branch, but every old input must still reach the original checks.
  let i = 0;
  for (const row of next.rows) {
    const prior = old.rows[i]!;
    if (!prior.every((cell, j) => syntaxKey(cell) === syntaxKey(row[indexes[j]!]!))) continue;
    const values = new Map(extra.map((p) => [p, row[after.parameters.indexOf(p)]!]));
    if (!bodyExtends(before.body, after.body, used, left, project(after.body, values))) continue;
    i++;
    if (i === old.rows.length) return true;
  }
  return false;
}

// An existing suite condition may stay in place. Adding, removing or
// changing one cannot establish the same execution path.
function suites(call: ts.CallExpression) {
  const chain = [];
  for (let n: ts.Node = call.parent; n; n = n.parent)
    if (ts.isCallExpression(n)) chain.push(guardKey(n.expression));
  return JSON.stringify(chain);
}

export function extendsTest(a: ts.CallExpression, b: ts.CallExpression) {
  if (
    !enabledRegistration(a, true) ||
    !enabledRegistration(b, true) ||
    testScope(a.parent) !== testScope(b.parent) ||
    suites(a) !== suites(b) ||
    !sameEnvironment(a, b)
  )
    return false;
  const before = a.arguments.find(callback),
    after = b.arguments.find(callback);
  if (!before || !after || before.asteriskToken || after.asteriskToken) return false;
  const table = parameterTable(a);
  if (table && !table.rows) return false;
  const used = new Set<string>();
  let meaningful = false;
  visit(before.body, (n) => {
    if (
      ts.isIdentifier(n) &&
      !(
        (ts.isPropertyAccessExpression(n.parent) || ts.isPropertyAssignment(n.parent)) &&
        n.parent.name === n
      )
    ) {
      const decl = lexicalBinding(n);
      if (!decl || decl.pos < before.body.pos || decl.end > before.body.end) used.add(n.text);
    }
    if (ts.isCallExpression(n)) {
      const check = assertion(n);
      if (check?.subject && !check.literal) meaningful = true;
    }
  });
  if (!meaningful) return false;
  if (
    syntaxKey(a, new Set([a.arguments[0]!, before.body])) ===
    syntaxKey(b, new Set([b.arguments[0]!, after.body]))
  )
    return bodyExtends(before.body, after.body, used);
  return preservesRows(a, b, before, after, used);
}
