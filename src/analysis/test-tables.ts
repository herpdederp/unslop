import ts from "typescript";
import { assertion } from "./assertions.js";
import { lexicalBinding, syntaxKey, testName, visit } from "./syntax.js";

function wrapper(n: ts.Node) {
  return (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isTypeAssertionExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isNonNullExpression(n)
  );
}

export function tableExpression(node: ts.Expression) {
  while (wrapper(node)) node = node.expression;
  return node;
}

function arrayCallback(fn: ts.Expression | undefined) {
  if (
    !fn ||
    !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
    fn.asteriskToken ||
    fn.parameters.length > 2 ||
    fn.parameters.some((p) => p.dotDotDotToken)
  )
    return;
  if (ts.isFunctionExpression(fn)) {
    let indirect = false;
    visit(fn.body, (node) => {
      if (ts.isIdentifier(node) && node.text === "arguments") indirect = true;
    });
    if (indirect) return;
  }
  return fn;
}

function readOnlyUse(id: ts.Identifier) {
  let n: ts.Node = id;
  while (wrapper(n.parent)) n = n.parent;
  const p = n.parent;
  if (ts.isForOfStatement(p) && p.expression === n) return true;
  if (ts.isTypeQueryNode(p) || ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return true;
  if (
    ts.isCallExpression(p) &&
    p.arguments.length === 1 &&
    p.arguments[0] === n &&
    ts.isPropertyAccessExpression(p.expression) &&
    /^(each|for)$/.test(p.expression.name.text)
  ) {
    for (
      let call: ts.Node = p;
      ts.isCallExpression(call) || ts.isPropertyAccessExpression(call);
      call = call.parent
    )
      if (ts.isCallExpression(call) && testName(call)) return true;
  }
  if (
    ts.isPropertyAccessExpression(p) &&
    p.expression === n &&
    ts.isCallExpression(p.parent) &&
    p.parent.expression === p
  ) {
    if (/^(slice|includes|has)$/.test(p.name.text)) return true;
    const fn = p.parent.arguments[0];
    // The third callback parameter exposes the array itself.
    if (/^(forEach|filter)$/.test(p.name.text) && arrayCallback(fn)) return true;
  }
  return false;
}

// Const protects the binding, not the array. A write, alias or unknown call
// can change its length. Check all uses once, including uses in nested scopes.
const unsafe = new WeakMap<ts.SourceFile, Set<ts.Node>>();
export function stableTable(binding: ts.Node) {
  const file = binding.getSourceFile();
  let escaped = unsafe.get(file);
  if (!escaped) {
    const set = new Set<ts.Node>();
    visit(file, (id) => {
      if (!ts.isIdentifier(id)) return;
      const p = id.parent;
      if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === id) return;
      const declaration = lexicalBinding(id);
      if (!declaration || declaration === p || readOnlyUse(id)) return;
      set.add(declaration);
    });
    unsafe.set(file, (escaped = set));
  }
  return !escaped.has(binding);
}

function withoutCopy(source: ts.Expression) {
  const table = tableExpression(source);
  if (
    ts.isCallExpression(table) &&
    ts.isPropertyAccessExpression(table.expression) &&
    table.expression.name.text === "slice" &&
    table.arguments.length === 0
  )
    return tableExpression(table.expression.expression);
  return table;
}

export function tableInput(source: ts.Expression) {
  let table = withoutCopy(source);
  if (ts.isIdentifier(table)) {
    const decl = lexicalBinding(table);
    if (
      !decl ||
      !ts.isVariableDeclaration(decl) ||
      !ts.isIdentifier(decl.name) ||
      !ts.isVariableDeclarationList(decl.parent) ||
      !(decl.parent.flags & ts.NodeFlags.Const) ||
      !decl.initializer ||
      decl.end > table.pos ||
      !stableTable(decl)
    )
      return table;
    table = withoutCopy(decl.initializer);
  }
  return table;
}

export function literalTable(source: ts.Expression) {
  const table = tableInput(source);
  if (
    ts.isArrayLiteralExpression(table) &&
    !table.elements.some((row) => ts.isSpreadElement(row) || ts.isOmittedExpression(row))
  )
    return table;
  return;
}

export function filteredTable(source: ts.Expression) {
  const table = tableExpression(source);
  return (
    ts.isCallExpression(table) &&
    ts.isPropertyAccessExpression(table.expression) &&
    table.expression.name.text === "filter" &&
    table.arguments.length > 0
  );
}

export function boundedSlice(source: ts.Expression) {
  const table = tableExpression(source);
  return (
    ts.isCallExpression(table) &&
    ts.isPropertyAccessExpression(table.expression) &&
    table.expression.name.text === "slice" &&
    table.arguments.length > 0
  );
}

// Handle both tests iterating over cases and a loop registering a test for
// each row. Arbitrary nested callbacks are not evidence the check runs.
export function checkedIteration(call: ts.Node, owner?: ts.CallExpression) {
  if (ts.isForOfStatement(call)) {
    const loop = owner ? checkedLoop(call) : registrations(call.statement, syntaxKey(call.initializer));
    return loop ? { loop, source: call.expression, owner: owner ?? call, iteration: call } : undefined;
  }
  if (!ts.isCallExpression(call)) return;
  const method = call.expression;
  if (
    !ts.isPropertyAccessExpression(method) ||
    method.name.text !== "forEach" ||
    method.questionDotToken ||
    call.questionDotToken
  )
    return;
  const fn = arrayCallback(call.arguments[0]);
  const row = fn?.parameters[0];
  if (!row) return;
  const binding = "forEach:" + syntaxKey(row);
  const loop = owner ? checkedRows(row, fn.body, binding) : registrations(fn.body, binding);
  return loop ? { loop, source: method.expression, owner: owner ?? call, iteration: fn } : undefined;
}

// Compare the same axis across revisions. Six rows turned into two nested
// loops of lengths three and two can still run six times.
function axis(check: ts.Node, binding: string) {
  const axes = [];
  for (let p = check; p && !ts.isFunctionLike(p); p = p.parent)
    if (ts.isIterationStatement(p, false))
      axes.push(ts.isForOfStatement(p) ? syntaxKey(p.initializer) : p.kind);
  return JSON.stringify([binding, axes]);
}

// Outside a test, every row registers its own tests or suites, like
// test.each. The row counts whether or not a check mentions it.
function registrations(body: ts.Node, binding: string): string | undefined {
  if (ts.isFunctionLike(body)) return;
  if (ts.isCallExpression(body) && testName(body)) return axis(body, binding);
  return ts.forEachChild(body, (child) => registrations(child, binding));
}

function primitive(expression: ts.Expression) {
  const x = tableExpression(expression);
  if (ts.isStringLiteralLike(x)) return "s:" + x.text;
  if (ts.isNumericLiteral(x)) return "n:" + Number(x.text);
  if (
    ts.isPrefixUnaryExpression(x) &&
    x.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(x.operand)
  )
    return "n:" + -Number(x.operand.text);
  if (
    x.kind === ts.SyntaxKind.TrueKeyword ||
    x.kind === ts.SyntaxKind.FalseKeyword ||
    x.kind === ts.SyntaxKind.NullKeyword
  )
    return x.kind.toString();
  return;
}

function rowKey(expression: ts.Expression, property?: string) {
  if (property === undefined) return primitive(expression);
  const row = tableExpression(expression);
  if (!ts.isObjectLiteralExpression(row)) return;
  let key: string | undefined;
  for (const entry of row.properties) {
    if (
      !ts.isPropertyAssignment(entry) ||
      !(ts.isIdentifier(entry.name) || ts.isStringLiteralLike(entry.name))
    )
      return;
    if (entry.name.text === property) key = primitive(entry.initializer);
  }
  return key;
}

// Match only a negative membership filter or a leading positive exit.
// Resolve both bindings by scope. Excluded values need never leave this file.
export function exclusions(
  source: ts.Expression,
  iteration?: ts.ForOfStatement | ts.ArrowFunction | ts.FunctionExpression,
) {
  let rows = source;
  let test: ts.Expression;
  let binding: ts.Node | undefined;
  if (
    ts.isCallExpression(source) &&
    ts.isPropertyAccessExpression(source.expression) &&
    source.expression.name.text === "filter" &&
    !source.questionDotToken &&
    !source.expression.questionDotToken
  ) {
    rows = source.expression.expression;
    const fn = arrayCallback(source.arguments[0]);
    if (!fn || ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) return;
    binding = fn.parameters[0];
    const step = ts.isBlock(fn.body) && fn.body.statements.length === 1 && fn.body.statements[0];
    const guard = ts.isBlock(fn.body) ? step && ts.isReturnStatement(step) && step.expression : fn.body;
    const predicate = guard && tableExpression(guard);
    if (
      !predicate ||
      !ts.isPrefixUnaryExpression(predicate) ||
      predicate.operator !== ts.SyntaxKind.ExclamationToken
    )
      return;
    test = tableExpression(predicate.operand);
  } else if (iteration) {
    const body = ts.isForOfStatement(iteration) ? iteration.statement : iteration.body;
    const guard = ts.isBlock(body) && body.statements[0];
    if (!guard || !ts.isIfStatement(guard) || guard.elseStatement) return;
    const exit = ts.isBlock(guard.thenStatement) ? guard.thenStatement.statements[0] : guard.thenStatement;
    if (!exit) return;
    if (ts.isForOfStatement(iteration)) {
      if (
        !ts.isContinueStatement(exit) ||
        exit.label ||
        !ts.isVariableDeclarationList(iteration.initializer)
      )
        return;
      binding = iteration.initializer.declarations[0];
    } else {
      if (!ts.isReturnStatement(exit) || exit.expression) return;
      binding = iteration.parameters[0];
    }
    test = tableExpression(guard.expression);
  } else return;
  if (
    !binding ||
    !ts.isCallExpression(test) ||
    !ts.isPropertyAccessExpression(test.expression) ||
    test.questionDotToken ||
    test.expression.questionDotToken ||
    test.arguments.length !== 1
  )
    return;
  const arg = tableExpression(test.arguments[0]!);
  const id = ts.isPropertyAccessExpression(arg) ? arg.expression : arg;
  if (!ts.isIdentifier(id) || lexicalBinding(id) !== binding) return;
  const property = ts.isPropertyAccessExpression(arg) ? arg.name.text : undefined;
  const lookup = tableInput(test.expression.expression);
  let list: ts.ArrayLiteralExpression | undefined;
  if (test.expression.name.text === "includes") list = literalTable(lookup);
  if (
    test.expression.name.text === "has" &&
    ts.isNewExpression(lookup) &&
    ts.isIdentifier(lookup.expression) &&
    lookup.expression.text === "Set" &&
    !lexicalBinding(lookup.expression) &&
    lookup.arguments?.length === 1
  )
    list = literalTable(lookup.arguments[0]!);
  if (!list) return;
  const values = new Set(list.elements.map(primitive));
  if (values.has(undefined)) return;
  const input = literalTable(rows);
  const keys = input?.elements.map((row) => rowKey(row, property));
  const known = keys && !keys.includes(undefined);
  const skipped = known ? keys.map((k) => values.has(k)) : undefined;
  return {
    list,
    key: JSON.stringify([syntaxKey(input ?? rows), property, skipped ?? [...values].sort()]),
    count: skipped?.filter((x) => !x).length,
  };
}

// Tie the assertion to this loop's binding. A check that does not use a
// row, or one inside a nested callback, is not proof of parameter coverage.
function checkedLoop(loop: ts.ForOfStatement) {
  const list = loop.initializer;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return;
  if (list.declarations.length !== 1) return;
  const decl = list.declarations[0]!;
  return checkedRows(decl, loop.statement, syntaxKey(loop.initializer));
}
function checkedRows(
  decl: ts.VariableDeclaration | ts.ParameterDeclaration,
  body: ts.Node,
  binding: string,
) {
  const derived = new Map<ts.VariableDeclaration, boolean>();
  function used(n: ts.Node): boolean {
    if (ts.isFunctionLike(n)) return false;
    if (ts.isIdentifier(n)) {
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return false;
      const binding = lexicalBinding(n);
      if (
        binding &&
        binding !== decl &&
        ts.isVariableDeclaration(binding) &&
        binding.initializer &&
        ts.isIdentifier(binding.name) &&
        binding.pos >= body.pos &&
        binding.end <= n.pos &&
        ts.isVariableDeclarationList(binding.parent) &&
        binding.parent.flags & ts.NodeFlags.Const
      ) {
        if (!derived.has(binding)) derived.set(binding, used(binding.initializer));
        return derived.get(binding)!;
      }
      return (
        !!binding &&
        (binding === decl ||
          (ts.isBindingElement(binding) && binding.pos >= decl.name.pos && binding.end <= decl.name.end))
      );
    }
    return !!ts.forEachChild(n, used);
  }
  function checked(n: ts.Node): string | undefined {
    if (ts.isFunctionLike(n)) return;
    if (ts.isCallExpression(n)) {
      const check = assertion(n);
      // A row mentioned only in an expect diagnostic is not an input.
      if (check?.expression && (used(check.expression) || (check.argument && used(check.argument))))
        return axis(n, binding);
    }
    return ts.forEachChild(n, checked);
  }
  return checked(body);
}

// Show positions rather than copying fixture values into reports. Consume
// one matching occurrence at a time so repeated rows retain their weight.
export function missingRows(before: ts.ArrayLiteralExpression, after: ts.ArrayLiteralExpression) {
  const counts = new Map<string, number>();
  for (const row of after.elements) {
    const key = syntaxKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const removed: number[] = [];
  for (const [i, row] of before.elements.entries()) {
    const key = syntaxKey(row);
    const n = counts.get(key) ?? 0;
    if (n) counts.set(key, n - 1);
    else removed.push(i + 1);
  }
  if (!removed.length) return "";
  return (
    " Original row" +
    (removed.length === 1 ? " " : "s ") +
    removed.slice(0, 8).join(", ") +
    (removed.length > 8 ? " and others" : "") +
    (removed.length === 1 ? " has" : " have") +
    " no exact match."
  );
}
