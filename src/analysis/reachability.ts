import ts from "typescript";
import { exported, lexicalBinding, syntaxKey, visit } from "./syntax.js";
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

// Only a reference to the local value can register its tests. Property keys,
// type queries and a function's own recursion cannot start a registration.
export function referencesValue(id: ts.Identifier, binding: ts.Node) {
  const p = id.parent;
  if (id.pos >= binding.pos && id.end <= binding.end) return false;
  if (ts.isExportSpecifier(p))
    return (
      !ts.isTypeOnlyExportDeclaration(p) &&
      !p.parent.parent.moduleSpecifier &&
      (p.propertyName ?? p.name) === id
    );
  if (
    ((ts.isPropertyAccessExpression(p) ||
      ts.isPropertyAssignment(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isPropertyDeclaration(p) ||
      ts.isPropertySignature(p) ||
      ts.isMethodSignature(p) ||
      ts.isGetAccessor(p) ||
      ts.isSetAccessor(p) ||
      ts.isJsxAttribute(p)) &&
      p.name === id) ||
    (ts.isBindingElement(p) && p.propertyName === id) ||
    ts.isImportSpecifier(p) ||
    ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p)
  )
    return false;
  return !ts.isPartOfTypeNode(id) && !ts.findAncestor(id, ts.isTypeQueryNode);
}

function outerExpression(node: ts.Node) {
  let value = node;
  while (
    ts.isParenthesizedExpression(value.parent) ||
    ts.isAsExpression(value.parent) ||
    ts.isSatisfiesExpression(value.parent) ||
    ts.isNonNullExpression(value.parent) ||
    ts.isTypeAssertionExpression(value.parent)
  )
    value = value.parent;
  return value;
}

// Inspecting a function or overwriting its binding cannot run the body.
// Keep possible callback uses, including passing a function in an object.
function observation(value: ts.Node) {
  const p = value.parent;
  if (ts.isPropertyAccessExpression(p) && p.expression === value)
    return /^(name|length|prototype|toString)$/.test(p.name.text);
  if (
    ts.isElementAccessExpression(p) &&
    p.expression === value &&
    ts.isStringLiteralLike(p.argumentExpression)
  )
    return /^(name|length|prototype|toString)$/.test(p.argumentExpression.text);
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind;
    return (
      (p.left === value && op === ts.SyntaxKind.EqualsToken) ||
      op === ts.SyntaxKind.EqualsEqualsToken ||
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken
    );
  }
  return (
    ts.isExpressionStatement(p) ||
    ts.isTypeOfExpression(p) ||
    ts.isVoidExpression(p) ||
    ts.isPrefixUnaryExpression(p) ||
    ts.isIfStatement(p) ||
    ts.isWhileStatement(p) ||
    (ts.isConditionalExpression(p) && p.condition === value)
  );
}

export function definition(fn: ts.SignatureDeclaration) {
  return ts.isFunctionDeclaration(fn) ? fn : outerExpression(fn).parent;
}

// Track uses from the file and exported functions through local callers.
// Cycles with no outside caller stay unused. A simple alias only forwards
// the function when the alias itself is used.
function liveBindings(file: ts.SourceFile) {
  const live = new Set<ts.Node>([file]);
  const edges = new Map<ts.Node, Set<ts.Node>>();
  visit(file, (id) => {
    if (ts.isFunctionDeclaration(id) && exported(id)) live.add(id);
    if (ts.isVariableStatement(id) && exported(id))
      for (const d of id.declarationList.declarations) live.add(d);
    if (!ts.isIdentifier(id)) return;
    const binding = lexicalBinding(id);
    if (
      !binding ||
      !(ts.isFunctionDeclaration(binding) || ts.isVariableDeclaration(binding)) ||
      !referencesValue(id, binding)
    )
      return;
    const value = outerExpression(id);
    if (observation(value)) return;
    const p = value.parent;
    let caller: ts.Node = file;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer === value) caller = p;
    else {
      for (let n: ts.Node | undefined = p; n; n = n.parent) {
        if (!ts.isFunctionLike(n)) continue;
        const def = definition(n);
        if (ts.isFunctionDeclaration(def) || (ts.isVariableDeclaration(def) && ts.isIdentifier(def.name))) {
          caller = def;
          break;
        }
      }
    }
    const targets = edges.get(caller) ?? new Set<ts.Node>();
    targets.add(binding);
    edges.set(caller, targets);
  });
  for (const caller of live) for (const target of edges.get(caller) ?? []) live.add(target);
  return live;
}

function unusedLocal(node: ts.SignatureDeclaration, owner: ts.CallExpression | ts.SourceFile) {
  const def = definition(node);
  // A standalone function expression is discarded. An immediately invoked
  // one has a call as its parent and can register tests normally.
  if (ts.isSourceFile(owner) && ts.isExpressionStatement(def)) return true;
  if (
    !(
      ts.isFunctionDeclaration(def) ||
      (ts.isVariableDeclaration(def) &&
        ts.isVariableDeclarationList(def.parent) &&
        (def.parent.flags & ts.NodeFlags.Const || ts.isSourceFile(owner)) &&
        def.initializer &&
        tableExpression(def.initializer) === node)
    ) ||
    !def.name ||
    !ts.isIdentifier(def.name) ||
    def.pos < owner.pos ||
    def.end > owner.end ||
    exported(ts.isVariableDeclaration(def) ? def.parent.parent : def)
  )
    return false;
  const file = node.getSourceFile();
  let references = used.get(file);
  if (!references) {
    references = liveBindings(file);
    used.set(file, references);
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

// The exit or constant guard that stops a parent from reaching this child.
export function obstacle(child: ts.Node): ts.Node | undefined {
  const p = child.parent;
  if (ts.isBlock(p)) {
    if (!firstExit.has(p)) firstExit.set(p, p.statements.find(exits) ?? null);
    const end = firstExit.get(p);
    if (end && end.end <= child.pos) return end;
  } else if (ts.isIfStatement(p) || ts.isConditionalExpression(p)) {
    const guard = ts.isIfStatement(p) ? p.expression : p.condition;
    if (child === guard) return;
    const value = constant(guard);
    const yes = ts.isIfStatement(p) ? p.thenStatement : p.whenTrue;
    if (value !== undefined && !!value !== (child === yes)) return guard;
  } else if (ts.isBinaryExpression(p) && p.right === child) {
    const value = constant(p.left);
    if (value === undefined) return;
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
  return;
}

// The callback in waitFor(() => expect(...)) is created where it stands, so a
// return above it stops its assertions too. A declaration can be hoisted and
// invoked before the return. Only a demonstrably unused local definition is dead.
export function unreachable(call: ts.CallExpression, owner?: ts.CallExpression) {
  let nested = false;
  for (let child: ts.Node = call; child.parent && child !== owner; child = child.parent) {
    const p = child.parent;
    if (ts.isFunctionLike(p)) {
      // An unused component in a type test can still hold checks for the compiler.
      if (!nested && owner && unusedLocal(p, owner)) return p;
      if (ts.isFunctionDeclaration(p) || !ts.findAncestor(p.parent, ts.isFunctionLike)) return;
      nested = true;
    }
    const end = obstacle(child);
    if (end) return end;
  }
  return;
}

// Even a called inner helper or a forEach callback cannot run if its
// enclosing local registration function is never used.
export function unregistered(test: ts.CallExpression): ts.Node | undefined {
  const file = test.getSourceFile();
  return ts.findAncestor(test.parent, (n) => ts.isFunctionLike(n) && unusedLocal(n, file));
}
