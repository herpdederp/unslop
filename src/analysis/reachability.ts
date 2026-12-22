import ts from "typescript";
import { exported, lexicalBinding, syntaxKey, testName, visit } from "./syntax.js";
import type { Assertion } from "./assertions.js";
import { literalTable, tableExpression } from "./test-tables.js";

// Only fold primitive literals. Evaluating arbitrary JS, coercing objects or
// guessing at environment variables can turn a live check into a false loss.
function constant(expression: ts.Expression): string | boolean | number | null | undefined {
  const node = tableExpression(expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = constant(node.operand);
    if (operand !== undefined) return !operand;
  }
  if (ts.isBinaryExpression(node)) {
    const left = constant(node.left);
    if (left === undefined) return;
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return left && constant(node.right);
    if (op === ts.SyntaxKind.BarBarToken) return left || constant(node.right);
    const right = constant(node.right);
    if (right === undefined || typeof left !== typeof right) return;
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken)
      return left === right;
    if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken)
      return left !== right;
  }
  return;
}

function exits(statement: ts.Statement): boolean {
  if (ts.isBlock(statement)) return statement.statements.some(exits);
  if (ts.isIfStatement(statement)) {
    const guard = constant(statement.expression);
    if (guard) return exits(statement.thenStatement);
    return (
      !!statement.elseStatement &&
      exits(statement.elseStatement) &&
      (guard !== undefined || exits(statement.thenStatement))
    );
  }
  return (
    ts.isReturnStatement(statement) ||
    ts.isThrowStatement(statement) ||
    ts.isBreakStatement(statement) ||
    ts.isContinueStatement(statement)
  );
}

const firstExit = new WeakMap<ts.Block, ts.Statement | null>();
const used = new WeakMap<ts.SourceFile, Set<ts.Node>>();
function unusedLocal(node: ts.SignatureDeclaration, owner: ts.CallExpression | ts.SourceFile) {
  const def = ts.isFunctionDeclaration(node) ? node : node.parent;
  if (
    !(
      ts.isFunctionDeclaration(def) ||
      (ts.isVariableDeclaration(def) &&
        ts.isVariableDeclarationList(def.parent) &&
        def.parent.flags & ts.NodeFlags.Const &&
        def.initializer === node)
    ) ||
    !def.name ||
    !ts.isIdentifier(def.name) ||
    def.pos < owner.pos ||
    def.end > owner.end
  )
    return false;
  const file = node.getSourceFile();
  let references = used.get(file);
  if (!references) {
    const bindings = new Set<ts.Node>();
    visit(file, (id) => {
      if (!ts.isIdentifier(id)) return;
      const binding = lexicalBinding(id);
      if (binding && id.parent !== binding) bindings.add(binding);
    });
    used.set(file, (references = bindings));
  }
  return !references.has(def);
}

// Only compare a bare early return directly before a positive boolean
// assertion in the test body. Re-evaluating a call or a computed access
// need not read the same value. A throw or a returned promise can fail.
export function bypass(check: Assertion, owner?: ts.CallExpression) {
  const { call, expression, negated, matcher, argument } = check;
  if (!owner || !expression || negated || !ts.isExpressionStatement(call.parent)) return;
  const stmt = call.parent,
    block = stmt.parent;
  if (!ts.isBlock(block) || !ts.isFunctionLike(block.parent) || block.parent.parent !== owner) return;
  const guard = block.statements[block.statements.indexOf(stmt) - 1];
  if (!guard || !ts.isIfStatement(guard) || guard.elseStatement) return;
  let exit = guard.thenStatement;
  if (ts.isBlock(exit) && exit.statements.length === 1) exit = exit.statements[0]!;
  if (!ts.isReturnStatement(exit) || exit.expression) return;
  const positive = matcher === "toBeTruthy" && !call.arguments.length;
  const negative = matcher === "toBeFalsy" && !call.arguments.length;
  const boolean = /^(?:toBe|toEqual|toStrictEqual)$/.test(matcher) && call.arguments.length === 1;
  const truthy = positive || (boolean && argument?.kind === ts.SyntaxKind.TrueKeyword);
  if (!truthy && !negative && !(boolean && argument?.kind === ts.SyntaxKind.FalseKeyword)) return;
  let tested = tableExpression(guard.expression);
  if (truthy) {
    if (!ts.isPrefixUnaryExpression(tested) || tested.operator !== ts.SyntaxKind.ExclamationToken) return;
    tested = tableExpression(tested.operand);
  }
  if (syntaxKey(tested) !== syntaxKey(tableExpression(expression))) return;
  let base = tested;
  while (ts.isPropertyAccessExpression(base) && !base.questionDotToken) base = base.expression;
  if (!ts.isIdentifier(base) || !lexicalBinding(base)) return;
  return guard;
}

// Stop at a function boundary. A declaration below a return can be hoisted
// and invoked before it. Only a demonstrably unused local definition is dead.
export function unreachable(call: ts.CallExpression, owner?: ts.CallExpression) {
  for (let child: ts.Node = call; child.parent; child = child.parent) {
    const p = child.parent;
    if (ts.isFunctionLike(p)) {
      if (owner && unusedLocal(p, owner)) return p;
      return;
    }
    if (ts.isBlock(p)) {
      if (!firstExit.has(p)) firstExit.set(p, p.statements.find(exits) ?? null);
      const end = firstExit.get(p);
      if (end && end.end <= child.pos) return end;
    } else if (ts.isIfStatement(p) || ts.isConditionalExpression(p)) {
      const guard = ts.isIfStatement(p) ? p.expression : p.condition;
      if (child === guard) continue;
      const value = constant(guard);
      const yes = ts.isIfStatement(p) ? p.thenStatement : p.whenTrue;
      if (value !== undefined && !!value !== (child === yes)) return guard;
    } else if (ts.isBinaryExpression(p) && p.right === child) {
      const value = constant(p.left);
      if (value === undefined) continue;
      const op = p.operatorToken.kind;
      if (
        (op === ts.SyntaxKind.AmpersandAmpersandToken && !value) ||
        (op === ts.SyntaxKind.BarBarToken && value) ||
        (op === ts.SyntaxKind.QuestionQuestionToken && value !== null)
      )
        return p.left;
    } else if ((ts.isWhileStatement(p) || ts.isForStatement(p)) && p.statement === child) {
      const guard = ts.isWhileStatement(p) ? p.expression : p.condition;
      const value = guard && constant(guard);
      if (value !== undefined && !value) return guard;
    } else if (
      ts.isForOfStatement(p) &&
      p.statement === child &&
      !p.awaitModifier &&
      literalTable(p.expression)?.elements.length === 0
    )
      return p.expression;
  }
  return;
}

// A test registered inside a function runs only if something calls it. Follow
// suite callbacks outwards and stop at any function that is used or exported,
// because a caller in another file could still register the test.
export function unregistered(test: ts.CallExpression): ts.Node | undefined {
  for (let call = test; ;) {
    const fn = ts.findAncestor(call.parent, ts.isFunctionLike);
    if (!fn) return;
    const definition = ts.isFunctionDeclaration(fn) ? fn : fn.parent.parent?.parent;
    if (definition && exported(definition)) return;
    if (unusedLocal(fn, test.getSourceFile())) return fn;
    const suite = fn.parent;
    if (!ts.isCallExpression(suite) || !testName(suite)?.group) return;
    call = suite;
  }
}
