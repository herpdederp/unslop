import ts from "typescript";
import { assertion } from "./assertions.js";
import { enabledRegistration, guardKey, sameEnvironment } from "./execution.js";
import { observes, readsOnly } from "./observations.js";
import { parameterTable } from "./rstest.js";
import { frameworkName, identifiers, lexicalBinding, syntaxKey, testScope, visit } from "./syntax.js";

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
    return observes(step.expression);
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

const plain = (n: ts.Expression) => ts.isIdentifier(n) || literal(n);

// A value can move into a new constant that the next statement passes on or
// aliases. Accept only adjacent statements that evaluate the same expressions
// in the same order. Object literals may contain only names and literals.
function extraction(
  old: ts.Statement | undefined,
  first: ts.Statement,
  next: ts.Statement | undefined,
  used: Set<string>,
  left?: Projection,
  right?: Projection,
) {
  const constant = declaration(first),
    result = declaration(next);
  if (
    !old ||
    !next ||
    !declaration(old) ||
    !constant?.initializer ||
    !ts.isIdentifier(constant.name) ||
    !fresh(constant.name, used) ||
    // A nested alias must not capture a local of the enclosing test. The
    // unchanged assertion text would then compare a different pair of values.
    lexicalBinding(constant.name, first.parent.parent) ||
    !result?.initializer
  )
    return;
  const value = right?.get(result.initializer) ?? result.initializer;
  let reference: ts.Node = value;
  if (!ts.isIdentifier(value)) {
    const call = ts.isAwaitExpression(value) ? value.expression : value;
    if (
      !ts.isCallExpression(call) ||
      call.questionDotToken ||
      !ts.isIdentifier(call.expression) ||
      call.arguments.length !== 1 ||
      !ts.isObjectLiteralExpression(constant.initializer) ||
      !constant.initializer.properties.every(
        (p) =>
          ts.isShorthandPropertyAssignment(p) ||
          (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && plain(p.initializer)),
      )
    )
      return;
    reference = call.arguments[0]!;
  }
  if (!ts.isIdentifier(reference) || lexicalBinding(reference) !== constant) return;
  const inline = new Map(right).set(reference, constant.initializer);
  return syntaxKey(old, undefined, left) === syntaxKey(next, undefined, inline) ? constant : undefined;
}

function readsExtractedOrLater(step: ts.Statement, extracted: ReadonlySet<ts.Node>) {
  let found = false;
  visit(step, (n) => {
    if (!ts.isIdentifier(n)) return;
    const parent = n.parent;
    if ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === n)
      return;
    const binding = lexicalBinding(n);
    // An assertion can also occur before the pair introducing the constant.
    if (
      binding &&
      (extracted.has(binding) ||
        (ts.isVariableDeclaration(binding) &&
          binding.pos >= step.end &&
          binding.parent.parent.parent === step.parent))
    )
      found = true;
  });
  return found;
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
  // An added check before the last original step must not touch an extracted
  // value, because the original call may still hold a reference to it.
  extracted = new Set<ts.Node>(),
): boolean {
  if (ts.isBlock(a) && ts.isBlock(b)) {
    let i = 0;
    for (let j = 0; j < b.statements.length; j++) {
      const step = b.statements[j]!;
      if (right?.get(step) === null) continue;
      const old = a.statements[i];
      if (!old) {
        if (!additions(step, used)) return false;
      } else if (
        syntaxKey(old, undefined, left) === syntaxKey(step, undefined, right) ||
        (!right && (moreBindings(old, step, used) || sameDeclaration(old, step))) ||
        (i === a.statements.length - 1 && bodyExtends(old, step, used, left, right, extracted))
      )
        i++;
      else {
        const constant = extraction(old, step, b.statements[j + 1], used, left, right);
        if (constant) {
          extracted.add(constant);
          i++;
          j++;
        } else if (!observation(step, used) || readsExtractedOrLater(step, extracted)) return false;
      }
    }
    return i === a.statements.length;
  }
  if (ts.isTryStatement(a) && ts.isTryStatement(b) && !a.catchClause && !b.catchClause)
    return (
      syntaxKey(a, a.tryBlock) === syntaxKey(b, b.tryBlock) &&
      bodyExtends(a.tryBlock, b.tryBlock, used, left, right, extracted)
    );
  if (
    ts.isExpressionStatement(a) &&
    ts.isExpressionStatement(b) &&
    ts.isAwaitExpression(a.expression) &&
    ts.isAwaitExpression(b.expression)
  )
    return bodyExtends(a.expression.expression, b.expression.expression, used, left, right, extracted);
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
      bodyExtends(before.body, after.body, used, left, right, extracted)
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

// Evaluate a boolean column used directly or a strict comparison with a
// literal. Other truthy values and negation leave the branch unresolved.
function selects(condition: ts.Expression, value: (n: ts.Node) => ts.Expression | undefined) {
  const direct = value(condition)?.kind;
  if (direct === ts.SyntaxKind.TrueKeyword) return true;
  if (direct === ts.SyntaxKind.FalseKeyword) return false;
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
  return equal === (op === ts.SyntaxKind.EqualsEqualsEqualsToken);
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
    const take = selects(condition, value);
    if (take === undefined) return;
    if (ts.isConditionalExpression(n)) map.set(n, take ? n.whenTrue : n.whenFalse);
    else if (!take && !n.elseStatement && ts.isBlock(n.parent)) map.set(n, null);
  });
  return map;
}

// Follow assignment targets, not reads in subscripts, property names or
// destructuring defaults. In seen[action] = true only seen is mutated.
function assignsColumn(target: ts.Node, columns: ReadonlySet<ts.Node>): boolean {
  if (ts.isIdentifier(target)) return columns.has(lexicalBinding(target)!);
  if (
    ts.isParenthesizedExpression(target) ||
    ts.isAsExpression(target) ||
    ts.isTypeAssertionExpression(target) ||
    ts.isNonNullExpression(target) ||
    ts.isSatisfiesExpression(target) ||
    ts.isSpreadElement(target) ||
    ts.isSpreadAssignment(target)
  )
    return assignsColumn(target.expression, columns);
  if (ts.isArrayLiteralExpression(target))
    return target.elements.some((element) => assignsColumn(element, columns));
  if (ts.isObjectLiteralExpression(target))
    return target.properties.some((prop) => assignsColumn(prop, columns));
  if (ts.isPropertyAssignment(target)) return assignsColumn(target.initializer, columns);
  if (ts.isShorthandPropertyAssignment(target)) return assignsColumn(target.name, columns);
  if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return assignsColumn(target.left, columns);
  return false;
}

// Column values are substituted by name. A write anywhere in the callback,
// even inside a nested function, means the literal may not reach the branch.
function writes(body: ts.Node, declarations: ReadonlySet<ts.Node>) {
  let found = false;
  visit(body, (n) => {
    let target: ts.Node | undefined;
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      target = n.left;
    else if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
    )
      target = n.operand;
    else if (ts.isForInStatement(n) || ts.isForOfStatement(n)) target = n.initializer;
    if (target && assignsColumn(target, declarations)) found = true;
  });
  return found;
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
  if (extra.some((p) => !fresh(p.name, used)) || writes(after.body, new Set(extra))) return false;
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

function declaration(step: ts.Statement | undefined, flag = ts.NodeFlags.Const) {
  if (!step || !ts.isVariableStatement(step)) return;
  const list = step.declarationList;
  if (list.flags & flag && list.declarations.length === 1) return list.declarations[0];
  return;
}

function invocation(step?: ts.Statement) {
  return step && ts.isExpressionStatement(step) && ts.isCallExpression(step.expression)
    ? step.expression
    : undefined;
}

// Follow one immutable local from its initializer into a direct expect.
// The same invocation can now have a different expected output. That is a
// reviewable expectation change, never proof that the old value is preserved.
function resultCase(body: ts.Block, index: number, matcher: string) {
  const result = declaration(body.statements[index]);
  const check = invocation(body.statements[index + 1]);
  if (
    !result?.initializer ||
    !ts.isIdentifier(result.name) ||
    !ts.isCallExpression(result.initializer) ||
    !ts.isIdentifier(result.initializer.expression) ||
    result.initializer.questionDotToken ||
    !check ||
    check.questionDotToken ||
    !ts.isPropertyAccessExpression(check.expression) ||
    check.expression.questionDotToken ||
    check.expression.name.text !== matcher ||
    check.arguments.length !== 1 ||
    !ts.isStringLiteralLike(check.arguments[0]!) ||
    !check.arguments[0]!.text
  )
    return;
  const expect = check.expression.expression;
  if (
    ts.isCallExpression(expect) &&
    !expect.questionDotToken &&
    ts.isIdentifier(expect.expression) &&
    frameworkName(expect.expression) === "expect" &&
    expect.arguments.length === 1 &&
    ts.isIdentifier(expect.arguments[0]!) &&
    lexicalBinding(expect.arguments[0]!) === result &&
    assertion(check)?.subject
  )
    return result.initializer;
  return;
}

function expandedResult(before: ts.Block, after: ts.Block) {
  if (before.statements.length !== 2 || after.statements.length < 4 || after.statements.length % 2)
    return false;
  const original = resultCase(before, 0, "toContain");
  if (!original) return false;
  const first = resultCase(after, 0, "toBe");
  if (!first || syntaxKey(original) !== syntaxKey(first)) return false;
  for (let i = 2; i < after.statements.length; i += 2) {
    const next = resultCase(after, i, "toBe");
    if (
      !next ||
      syntaxKey(first.expression) !== syntaxKey(next.expression) ||
      syntaxKey(first) === syntaxKey(next)
    )
      return false;
  }
  return true;
}

// Identify a newly deferred mock result. Only a local Promise whose executor
// saves its resolver is eligible. Arbitrary additional setup stays unmatched.
function deferredMock(body: ts.Block) {
  const resolve = declaration(body.statements[0], ts.NodeFlags.Let);
  const promise = declaration(body.statements[1]);
  const init = promise?.initializer;
  const mock = invocation(body.statements[2]);
  if (
    !resolve ||
    resolve.initializer ||
    !ts.isIdentifier(resolve.name) ||
    !promise ||
    !ts.isIdentifier(promise.name) ||
    !init ||
    !ts.isNewExpression(init) ||
    !ts.isIdentifier(init.expression) ||
    init.expression.text !== "Promise" ||
    lexicalBinding(init.expression) ||
    init.arguments?.length !== 1 ||
    !mock ||
    mock.questionDotToken ||
    !ts.isPropertyAccessExpression(mock.expression) ||
    mock.expression.questionDotToken ||
    changesState(mock) ||
    mock.expression.name.text !== "mockReturnValueOnce" ||
    mock.arguments.length !== 1 ||
    !ts.isIdentifier(mock.arguments[0]!) ||
    lexicalBinding(mock.arguments[0]!) !== promise
  )
    return;
  const executor = init.arguments[0]!;
  if (
    !ts.isArrowFunction(executor) ||
    executor.modifiers ||
    executor.parameters.length !== 1 ||
    !ts.isIdentifier(executor.parameters[0]!.name) ||
    executor.parameters[0]!.initializer ||
    executor.parameters[0]!.dotDotDotToken ||
    !ts.isBlock(executor.body) ||
    executor.body.statements.length !== 1
  )
    return;
  const save = executor.body.statements[0]!;
  if (!ts.isExpressionStatement(save) || !ts.isBinaryExpression(save.expression)) return;
  const { left, operatorToken, right } = save.expression;
  if (
    operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(left) &&
    lexicalBinding(left) === resolve &&
    ts.isIdentifier(right) &&
    lexicalBinding(right) === executor.parameters[0]
  )
    return { resolve, promise };
  return;
}

function deferredChecks(before: ts.Block, after: ts.Block) {
  const mock = deferredMock(after);
  if (!mock) return false;
  const { resolve, promise } = mock;
  const used = new Set<string>();
  visit(before, (n) => {
    if (ts.isIdentifier(n)) used.add(n.text);
  });
  if (!fresh(resolve.name, used) || !fresh(promise.name, used)) return false;
  let released = false,
    i = 0;
  for (const step of after.statements.slice(3)) {
    const old = before.statements[i];
    if (old && syntaxKey(old) === syntaxKey(step)) {
      i++;
      continue;
    }
    const call = invocation(step);
    if (call) {
      const target = ts.isNonNullExpression(call.expression) ? call.expression.expression : call.expression;
      if (
        !released &&
        !call.questionDotToken &&
        ts.isIdentifier(target) &&
        lexicalBinding(target) === resolve &&
        call.arguments.length === 1 &&
        ts.isIdentifier(call.arguments[0]!) &&
        old &&
        ts.isExpressionStatement(old) &&
        ts.isAwaitExpression(old.expression)
      ) {
        released = true;
        continue;
      }
      if (old ? observation(step, used) : assertion(call)?.subject && !changesState(call)) continue;
    }
    const binding = declaration(step);
    if (
      !binding?.initializer ||
      !fresh(binding.name, used) ||
      !ts.isCallExpression(binding.initializer) ||
      changesState(binding.initializer)
    )
      return false;
    const init = binding.initializer;
    if (
      old &&
      ts.isExpressionStatement(old) &&
      syntaxKey(old.expression) === syntaxKey(init) &&
      ts.isObjectBindingPattern(binding.name) &&
      binding.name.elements.every(
        (e) => ts.isIdentifier(e.name) && !e.initializer && !e.dotDotDotToken && !e.propertyName,
      )
    )
      i++;
    else if (
      !ts.isIdentifier(binding.name) ||
      !ts.isPropertyAccessExpression(init.expression) ||
      !ts.isIdentifier(init.expression.expression) ||
      !/^(get|query)By[A-Z]/.test(init.expression.name.text) ||
      (old && !readsOnly(init))
    )
      return false;
  }
  return released && i === before.statements.length;
}

export type Extension = "preserved" | "setup" | "result";
export function testExtension(
  a: ts.CallExpression,
  b: ts.CallExpression,
  ordered: boolean,
): Extension | undefined {
  if (
    !enabledRegistration(a, true) ||
    !enabledRegistration(b, true) ||
    testScope(a.parent) !== testScope(b.parent) ||
    suites(a) !== suites(b) ||
    !sameEnvironment(a, b)
  )
    return;
  const before = a.arguments.find(callback),
    after = b.arguments.find(callback);
  if (!before || !after || before.asteriskToken || after.asteriskToken) return;
  const table = parameterTable(a);
  if (table && !table.rows) return;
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
  if (!meaningful) return;
  if (
    syntaxKey(a, new Set([a.arguments[0]!, before.body])) ===
    syntaxKey(b, new Set([b.arguments[0]!, after.body]))
  ) {
    if (ordered && bodyExtends(before.body, after.body, used)) return "preserved";
    if (
      a.arguments.length !== 2 ||
      b.arguments.length !== 2 ||
      !ts.isIdentifier(a.expression) ||
      !ts.isIdentifier(b.expression) ||
      !ts.isBlock(before.body) ||
      !ts.isBlock(after.body) ||
      !enabledRegistration(a) ||
      !enabledRegistration(b)
    )
      return;
    if (ordered && deferredChecks(before.body, after.body)) return "setup";
    if (!ordered && expandedResult(before.body, after.body)) return "result";
  } else if (ordered && preservesRows(a, b, before, after, used)) return "preserved";
  return;
}
