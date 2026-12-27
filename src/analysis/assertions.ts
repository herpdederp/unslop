import ts from "typescript";
import { promiseMatcher } from "./failure-handling.js";
import { contextOwner, frameworkName, lexicalBinding, syntaxKey, visit } from "./syntax.js";

function unwrap(n: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isTypeAssertionExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isSatisfiesExpression(n)
  )
    n = n.expression;
  return n;
}
function isLiteral(value: ts.Expression) {
  const n = unwrap(value);
  return (
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword ||
    ts.isStringLiteralLike(n) ||
    ts.isNumericLiteral(n) ||
    ts.isBigIntLiteral(n) ||
    (ts.isPrefixUnaryExpression(n) &&
      (n.operator === ts.SyntaxKind.MinusToken || n.operator === ts.SyntaxKind.PlusToken) &&
      ts.isNumericLiteral(n.operand))
  );
}
export function literalSubject(call: ts.CallExpression) {
  const subject = call.arguments[0];
  const callee =
    ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "soft"
      ? call.expression.expression
      : call.expression;
  if (!subject || !isLiteral(subject)) return false;
  if (ts.isIdentifier(callee)) return frameworkName(callee) === "expect";
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "expect" &&
    ts.isIdentifier(callee.expression) &&
    !!contextOwner(callee.expression)
  );
}

const partial =
  /^(?:any|anything|objectContaining|arrayContaining|stringContaining|stringMatching|closeTo)$/;
const broad =
  /^(?:toBeTruthy|toBeFalsy|toBeDefined|toBeGreaterThan(?:OrEqual)?|toBeLessThan(?:OrEqual)?|toMatch|toMatchObject|toContain(?:Equal)?|toBeCloseTo|toBeTypeOf|ok)$/;

export function assertion(call: ts.CallExpression) {
  // Chaining a rejection handler does not add a second assertion.
  if (
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "catch" &&
    ts.isCallExpression(call.expression.expression) &&
    promiseMatcher(call.expression.expression)
  )
    return;
  let root: ts.Expression = call.expression;
  const members: string[] = [];
  let subject: ts.Expression | undefined;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) {
    if (ts.isCallExpression(root)) subject = root.arguments[0];
    else members.push(root.name.text);
    root = root.expression;
  }
  if (!ts.isIdentifier(root)) return;
  let name = frameworkName(root);
  const property =
    !call.questionDotToken &&
    !subject &&
    ((name === "fast-check" && members.length === 1 && members[0] === "assert") ||
      (name === "fast-check.assert" && !members.length));
  if (property) name = "assert";
  if (members.at(-1) === "expect" && contextOwner(root)) {
    members.pop();
    name = "expect";
  }
  const matcher = members[0] ?? name;
  if (name === "expect" || name === "expectTypeOf") {
    // The inner expect(value) and asymmetric matchers are not extra assertions.
    if (!members.length || (!subject && (partial.test(matcher) || /^(soft|poll|extend)$/.test(matcher))))
      return;
  } else if (name === "assert" || name === "should") subject ??= call.arguments[0];
  else if (!members.includes("assert") && !members.includes("should")) return;
  const wildcards: string[] = [];
  for (const argument of call.arguments)
    visit(argument, (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        partial.test(n.expression.name.text)
      )
        wildcards.push(n.expression.name.text);
    });
  return {
    call,
    matcher,
    property,
    wildcards,
    // Name simple subjects without putting argument values or literals in reports.
    subjectLabel: subject && subjectName(subject),
    expression: subject,
    literal: !!subject && isLiteral(subject),
    subject: subject && syntaxKey(subject),
    argument: call.arguments[0],
    negated: members.includes("not"),
  };
}
function subjectName(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isCallExpression(node)) {
    const target = subjectName(node.expression);
    if (target) return target + "()";
  }
  return;
}

export type Assertion = NonNullable<ReturnType<typeof assertion>>;

// Match reads of one local binding. Repeated calls, getters and even two
// identical-looking indexed expressions can legitimately yield different values.
export function selfComparison({ call, matcher, expression, negated }: Assertion) {
  if (!expression || negated || call.questionDotToken) return false;
  const callee = call.expression;
  let expected: ts.Expression | undefined;
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isCallExpression(callee.expression) &&
    /^to(?:Be|Equal|StrictEqual)$/.test(matcher) &&
    call.arguments.length === 1
  ) {
    const root = callee.expression.expression;
    const expect =
      ts.isPropertyAccessExpression(root) && root.name.text === "soft" ? root.expression : root;
    if (
      !(ts.isIdentifier(expect) && frameworkName(expect) === "expect") &&
      !(
        ts.isPropertyAccessExpression(expect) &&
        expect.name.text === "expect" &&
        ts.isIdentifier(expect.expression) &&
        contextOwner(expect.expression)
      )
    )
      return false;
    expected = call.arguments[0];
  } else if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    frameworkName(callee.expression) === "assert" &&
    /^(strictEqual|deepStrictEqual|equal|deepEqual)$/.test(matcher)
  ) {
    expected = call.arguments[1];
  } else if (ts.isIdentifier(callee) && frameworkName(callee) === "assert") {
    const method = lexicalBinding(callee);
    if (
      method &&
      ts.isImportSpecifier(method) &&
      /^(strictEqual|deepStrictEqual|equal|deepEqual)$/.test((method.propertyName ?? method.name).text)
    )
      expected = call.arguments[1];
  }
  if (!expected) return false;
  const a = unwrap(expression),
    b = unwrap(expected);
  if (!ts.isIdentifier(a) || !ts.isIdentifier(b) || a.text !== b.text) return false;
  let binding = lexicalBinding(a);
  if (!binding || binding !== lexicalBinding(b)) return false;
  while (ts.isBindingElement(binding)) binding = binding.parent.parent;
  return (
    ts.isParameter(binding) ||
    (ts.isVariableDeclaration(binding) &&
      ts.isVariableDeclarationList(binding.parent) &&
      !!(binding.parent.flags & ts.NodeFlags.Const))
  );
}

function numericBound(value: ts.Expression | undefined) {
  if (!value) return;
  const n = unwrap(value);
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (ts.isPrefixUnaryExpression(n)) {
    const operand = unwrap(n.operand);
    if (ts.isNumericLiteral(operand)) {
      if (n.operator === ts.SyntaxKind.MinusToken) return -Number(operand.text);
      if (n.operator === ts.SyntaxKind.PlusToken) return Number(operand.text);
    }
  }
  return;
}

// A runner can override the default number of trials. Never substitute a
// guessed default for absent, spread, computed or invalid settings.
function trialSettings(check: Assertion) {
  const args = check.call.arguments;
  if (args.length !== 2) return;
  const options = unwrap(args[1]!);
  if (!ts.isObjectLiteralExpression(options)) return;
  const other = new Map<string, string>();
  let trials: number | undefined;
  for (const prop of options.properties) {
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)))
      return;
    const name = prop.name.text;
    if (name === "numRuns") {
      const n = numericBound(prop.initializer);
      if (trials !== undefined || n === undefined || !Number.isSafeInteger(n) || n <= 0) return;
      trials = n;
    } else {
      if (other.has(name)) return;
      other.set(name, syntaxKey(prop.initializer));
    }
  }
  return { trials, other };
}

export function trialChange(a: Assertion, b: Assertion) {
  if (!a.property || !b.property || !a.subject || a.subject !== b.subject) return;
  const left = trialSettings(a),
    right = trialSettings(b);
  if (
    left?.trials === undefined ||
    right?.trials === undefined ||
    left.other.size !== right.other.size ||
    [...left.other].some(([key, value]) => right.other.get(key) !== value)
  ) {
    return {
      classification: "uncertain" as const,
      reason:
        "The property is unchanged. Its run budget or other settings cannot be compared in isolation.",
    };
  }
  const before = left.trials,
    after = right.trials;
  const classification =
    before === after
      ? ("preserved" as const)
      : before > after
        ? ("loosened" as const)
        : ("tightened" as const);
  return {
    classification,
    reason:
      "The fast-check numRuns budget changed from " +
      before +
      " to " +
      after +
      " trials for the same property.",
  };
}

// "Once" constrains the number of calls. "With" also constrains a complete
// argument list (including a list of length zero). Keep those facts separate.
type Calls = { count: number | "some"; args?: readonly ts.Expression[] };
function calls(check: Assertion): Calls | undefined {
  const args = check.call.arguments;
  if (args.some(ts.isSpreadElement)) return;
  switch (check.matcher) {
    case "toHaveBeenCalled":
    case "toBeCalled":
      return args.length ? undefined : { count: "some" };
    case "toHaveBeenCalledOnce":
      return args.length ? undefined : { count: 1 };
    case "toHaveBeenCalledTimes":
    case "toBeCalledTimes": {
      const count = numericBound(check.argument);
      if (args.length === 1 && count !== undefined && Number.isSafeInteger(count) && count >= 0)
        return { count };
      return;
    }
    case "toHaveBeenCalledExactlyOnceWith":
      return { count: 1, args };
    case "toHaveBeenCalledWith":
    case "toBeCalledWith":
      return { count: "some", args };
    default:
      return;
  }
}

function asymmetric(expr: ts.Expression) {
  if (!ts.isCallExpression(expr) || expr.questionDotToken) return;
  const member = expr.expression;
  if (
    !ts.isPropertyAccessExpression(member) ||
    member.questionDotToken ||
    !ts.isIdentifier(member.expression) ||
    frameworkName(member.expression) !== "expect"
  )
    return;
  return { name: member.name.text, args: expr.arguments };
}

// Only expand a local const object if its binding never escapes or receives a
// write. An opaque spread may already provide the allegedly new property.
const escapedSpreads = new WeakMap<ts.SourceFile, Set<ts.Node>>();
function spreadLiteral(expr: ts.Expression) {
  const value = unwrap(expr);
  if (!ts.isIdentifier(value)) return value;
  const decl = lexicalBinding(value);
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    !ts.isIdentifier(decl.name) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const) ||
    !decl.initializer ||
    decl.end > value.pos ||
    !ts.isVariableStatement(decl.parent.parent) ||
    decl.parent.parent.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  )
    return;
  const file = value.getSourceFile();
  let escaped = escapedSpreads.get(file);
  if (!escaped) {
    const other = new Set<ts.Node>();
    visit(file, (node) => {
      if (!ts.isIdentifier(node) || ts.isSpreadAssignment(node.parent)) return;
      const binding = lexicalBinding(node);
      if (binding && binding !== node.parent) other.add(binding);
    });
    escapedSpreads.set(file, (escaped = other));
  }
  return escaped.has(decl) ? undefined : unwrap(decl.initializer);
}

// Exact expected objects may include disjoint static spreads. Keep callers
// checking partial predicates or literal data on their stricter grammar.
function fields(
  expr: ts.Expression,
  exact = false,
  seen = new Set<ts.Expression>(),
): Map<string, ts.Expression> | undefined {
  if (!ts.isObjectLiteralExpression(expr)) return;
  const result = new Map<string, ts.Expression>();
  for (const prop of expr.properties) {
    if (exact && ts.isSpreadAssignment(prop)) {
      const value = spreadLiteral(prop.expression);
      if (!value || seen.has(value)) return;
      seen.add(value);
      const spread = fields(value, true, seen);
      if (!spread) return;
      for (const [key, field] of spread) {
        if (result.has(key)) return;
        result.set(key, field);
      }
      continue;
    }
    if (
      !(
        ts.isPropertyAssignment(prop) ||
        (exact && ts.isShorthandPropertyAssignment(prop) && !prop.objectAssignmentInitializer)
      ) ||
      !(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) ||
      prop.name.text === "__proto__" ||
      result.has(prop.name.text)
    )
      return;
    result.set(prop.name.text, ts.isShorthandPropertyAssignment(prop) ? prop.name : prop.initializer);
  }
  return result;
}

function impliesArgument(a: ts.Expression, b: ts.Expression) {
  if (syntaxKey(a) === syntaxKey(b)) return true;
  const target = asymmetric(b);
  if (!target) return false;
  if (target.name === "anything" && !target.args.length)
    return isLiteral(a) && unwrap(a).kind !== ts.SyntaxKind.NullKeyword;
  if (target.name === "any" && target.args.length === 1) {
    const type = target.args[0]!;
    if (!ts.isIdentifier(type) || lexicalBinding(type)) return false;
    const value = unwrap(a);
    return (
      (type.text === "Number" && numericBound(value) !== undefined) ||
      (type.text === "String" && ts.isStringLiteralLike(value)) ||
      (type.text === "Boolean" &&
        (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword))
    );
  }
  if (target.name !== "objectContaining" || target.args.length !== 1) return false;
  const source = asymmetric(a);
  const actual = fields(
    source?.name === "objectContaining" && source.args.length === 1 ? source.args[0]! : a,
  );
  const required = fields(target.args[0]!);
  return (
    !!actual &&
    !!required &&
    [...required].every(([key, value]) => {
      const field = actual.get(key);
      return !!field && syntaxKey(field) === syntaxKey(value);
    })
  );
}

function impliesCalls(a: Calls, b: Calls) {
  if (a.count !== b.count && !(b.count === "some" && a.count !== 0)) return false;
  if (!b.args) return true;
  const args = b.args;
  return (
    !!a.args && a.args.length === args.length && a.args.every((arg, i) => impliesArgument(arg, args[i]!))
  );
}

function receiver(call: ts.CallExpression) {
  const member = call.expression;
  if (!ts.isPropertyAccessExpression(member) || member.questionDotToken || call.questionDotToken) return;
  const target = member.expression;
  if (
    ts.isCallExpression(target) &&
    !target.questionDotToken &&
    ts.isIdentifier(target.expression) &&
    frameworkName(target.expression) === "expect"
  )
    return syntaxKey(target);
  return;
}

function additionalValue(expr: ts.Expression): boolean {
  const value = unwrap(expr);
  if (isLiteral(value) || partial.test(asymmetric(value)?.name ?? "")) return true;
  if (ts.isArrayLiteralExpression(value))
    return value.elements.every(
      (element) =>
        !ts.isSpreadElement(element) && !ts.isOmittedExpression(element) && additionalValue(element),
    );
  const data = fields(value, true);
  return !!data && [...data.values()].every(additionalValue);
}

// Track additions independently at every level. Removing just one argument
// from the entire expression misses several calls that gained the same field.
function additiveFields(a: ts.Expression, b: ts.Expression): boolean {
  let added = false;
  function retained(left: ts.Expression, right: ts.Expression): boolean {
    if (syntaxKey(left) === syntaxKey(right)) return true;
    const old = unwrap(left),
      next = unwrap(right);
    if (ts.isArrayLiteralExpression(old) && ts.isArrayLiteralExpression(next)) {
      if (
        old.elements.length > next.elements.length ||
        [...old.elements, ...next.elements].some((e) => ts.isSpreadElement(e) || ts.isOmittedExpression(e))
      )
        return false;
      let i = 0;
      for (const element of next.elements) {
        const prior = old.elements[i];
        if (prior && retained(prior, element)) i++;
        else if (additionalValue(element)) added = true;
        else return false;
      }
      return i === old.elements.length;
    }
    if (ts.isConditionalExpression(old) && ts.isConditionalExpression(next))
      return (
        syntaxKey(old.condition) === syntaxKey(next.condition) &&
        retained(old.whenTrue, next.whenTrue) &&
        retained(old.whenFalse, next.whenFalse)
      );
    const prior = fields(old, true),
      current = fields(next, true);
    if (!prior || !current) return false;
    for (const [name, value] of prior) {
      const replacement = current.get(name);
      if (!replacement || !retained(value, replacement)) return false;
    }
    for (const [name, value] of current) {
      if (prior.has(name)) continue;
      if (!additionalValue(value)) return false;
      added = true;
    }
    return true;
  }
  return retained(a, b) && added;
}

export function addedExpectationFields(a: Assertion, b: Assertion) {
  if (
    !a.subject ||
    a.subject !== b.subject ||
    a.negated ||
    b.negated ||
    a.matcher !== b.matcher ||
    !/^(toEqual|toStrictEqual)$/.test(a.matcher) ||
    a.call.arguments.length !== 1 ||
    b.call.arguments.length !== 1
  )
    return false;
  const member = a.call.expression,
    other = b.call.expression;
  if (
    !ts.isPropertyAccessExpression(member) ||
    !ts.isPropertyAccessExpression(other) ||
    syntaxKey(member) !== syntaxKey(other) ||
    member.questionDotToken ||
    a.call.questionDotToken ||
    b.call.questionDotToken
  )
    return false;
  const target = member.expression;
  const base =
    ts.isPropertyAccessExpression(target) &&
    !target.questionDotToken &&
    /^(resolves|rejects)$/.test(target.name.text)
      ? target.expression
      : target;
  return (
    ts.isCallExpression(base) &&
    !base.questionDotToken &&
    ts.isIdentifier(base.expression) &&
    frameworkName(base.expression) === "expect" &&
    additiveFields(a.argument!, b.argument!)
  );
}

function literalData(expr: ts.Expression): boolean {
  if (isLiteral(expr)) return true;
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.every(literalData);
  const entries = fields(expr);
  return !!entries && [...entries.values()].every(literalData);
}

function access(expr: ts.Expression) {
  const path: string[] = [];
  let node = unwrap(expr);
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (node.questionDotToken) return;
    if (ts.isPropertyAccessExpression(node)) path.unshift(node.name.text);
    else {
      const key = node.argumentExpression;
      if (!ts.isStringLiteralLike(key) && !ts.isNumericLiteral(key)) return;
      path.unshift(key.text);
    }
    node = unwrap(node.expression);
  }
  if (ts.isIdentifier(node)) return [node.text, ...path];
  return;
}

function fieldAt(expr: ts.Expression, path: string[]) {
  let current: ts.Expression | undefined = expr;
  for (const key of path) {
    const wrapper = asymmetric(current);
    if (wrapper?.name === "objectContaining" && wrapper.args.length === 1) current = wrapper.args[0]!;
    if (ts.isArrayLiteralExpression(current)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || current.elements.some(ts.isSpreadElement)) return;
      current = current.elements[Number(key)];
    } else current = fields(current)?.get(key);
    if (!current) return;
  }
  return current;
}

// Resolve a single const projection next to the check. Dynamic indexes,
// defaults and reassignment would make the connection ambiguous.
function projection(statement: ts.Statement | undefined, name: string) {
  if (!statement || !ts.isVariableStatement(statement)) return;
  const list = statement.declarationList;
  const decl = list.declarations[0];
  if (!(list.flags & ts.NodeFlags.Const) || list.declarations.length !== 1 || !decl?.initializer) return;
  const source = access(decl.initializer);
  if (!source || source[0] === name) return;
  if (ts.isIdentifier(decl.name)) return decl.name.text === name ? source : undefined;
  if (!ts.isArrayBindingPattern(decl.name) || decl.name.elements.length !== 1) return;
  const first = decl.name.elements[0]!;
  if (
    ts.isBindingElement(first) &&
    !first.dotDotDotToken &&
    !first.initializer &&
    ts.isIdentifier(first.name) &&
    first.name.text === name
  )
    return [...source, "0"];
  return;
}

function followUp(b: Assertion, added: ReadonlyMap<ts.CallExpression, Assertion>) {
  const statement = b.call.parent,
    block = statement.parent;
  if (!ts.isExpressionStatement(statement) || !(ts.isBlock(block) || ts.isSourceFile(block))) return;
  const index = block.statements.indexOf(statement);
  let capture: ts.VariableStatement | undefined;
  for (let i = index + 1; i < block.statements.length; i++) {
    const s = block.statements[i]!;
    if (i === index + 1 && ts.isVariableStatement(s)) {
      capture = s;
      continue;
    }
    if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression)) return;
    const call = s.expression;
    const check = added.get(call) ?? assertion(call);
    if (!check?.expression || !receiver(call) || call.arguments.length !== 1) return;
    const read = check.expression;
    if (!ts.isCallExpression(read)) {
      // A direct literal check on another field may precede the new check.
      if (
        /^(toBe|toEqual|toStrictEqual)$/.test(check.matcher) &&
        access(read) &&
        literalData(check.argument!)
      )
        continue;
      return;
    }
    if (!added.has(call) || read.questionDotToken || read.arguments.length) return;
    const target = access(read.expression);
    if (!target) return;
    const root = projection(capture ?? block.statements[index - 1], target[0]!);
    if (capture && !root) return;
    return { check, target, projected: root && [...root, ...target.slice(1)] };
  }
  return;
}

// A catch that only captures a rejected operation can be written as a
// rejects matcher. Require the same call, capture binding and expectation.
function capturedOperation(error: ts.Expression) {
  if (!ts.isIdentifier(error)) return;
  const binding = lexicalBinding(error);
  if (!binding || !ts.isVariableDeclaration(binding) || binding.initializer) return;
  const block = binding.parent.parent.parent;
  if (!ts.isBlock(block)) return;
  for (const statement of block.statements) {
    if (statement.end > error.pos || !ts.isTryStatement(statement) || statement.finallyBlock) continue;
    const handler = statement.catchClause;
    const operation = statement.tryBlock.statements[0];
    const save = handler?.block.statements[0];
    if (
      !handler?.variableDeclaration ||
      handler.block.statements.length !== 1 ||
      statement.tryBlock.statements.length !== 1 ||
      !operation ||
      !ts.isExpressionStatement(operation) ||
      !ts.isAwaitExpression(operation.expression) ||
      !save ||
      !ts.isExpressionStatement(save)
    )
      continue;
    const expr = save.expression;
    if (
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(expr.left) &&
      lexicalBinding(expr.left) === binding &&
      ts.isIdentifier(expr.right) &&
      lexicalBinding(expr.right) === handler.variableDeclaration
    )
      return syntaxKey(operation.expression.expression);
  }
  return;
}

// Match the receiver, full property path, original literal data and all
// siblings. A previous assertion cannot count as a newly added replacement.
export function checksDeferredValue(
  a: Assertion,
  b: Assertion,
  added: ReadonlyMap<ts.CallExpression, Assertion>,
) {
  if (
    !added.size ||
    !/^(toEqual|toStrictEqual|toMatchObject)$/.test(a.matcher) ||
    b.matcher !== a.matcher ||
    !receiver(a.call) ||
    receiver(a.call) !== receiver(b.call) ||
    a.call.arguments.length !== 1 ||
    b.call.arguments.length !== 1 ||
    !b.expression
  )
    return false;
  const later = followUp(b, added);
  if (!later) return false;
  const { check: follow, target, projected } = later;
  if (
    !/^(toEqual|toStrictEqual)$/.test(follow.matcher) ||
    (a.matcher === "toStrictEqual" && follow.matcher !== a.matcher)
  )
    return false;
  const base = access(b.expression);
  const result = base?.[0] === target[0] ? target : projected;
  if (!base || !result || result.length <= base.length || base.some((key, i) => result[i] !== key))
    return false;
  const path = result.slice(base.length);
  const old = fieldAt(a.argument!, path),
    next = fieldAt(b.argument!, path);
  if (!old || !next || !literalData(old) || syntaxKey(old) !== syntaxKey(follow.argument!)) return false;
  const any = asymmetric(next);
  const type = any?.args[0];
  return (
    any?.name === "any" &&
    any.args.length === 1 &&
    !!type &&
    ts.isIdentifier(type) &&
    type.text === "Function" &&
    !lexicalBinding(type) &&
    syntaxKey(a.argument!) === syntaxKey(b.argument!, undefined, new Map([[next, old]]))
  );
}

// Imported helpers are frequently refactored. These pairings still require
// review and never establish equivalence or preservation.
export function helperReplacement(a: Assertion, b: Assertion) {
  if (!a.expression || !b.expression || a.negated || b.negated) return false;
  const before = unwrap(a.expression),
    after = unwrap(b.expression);
  const same =
    a.matcher === b.matcher &&
    a.call.arguments.length === b.call.arguments.length &&
    a.call.arguments.every((arg, i) => syntaxKey(arg) === syntaxKey(b.call.arguments[i]!));
  if (
    same &&
    ts.isPropertyAccessExpression(before) &&
    ts.isPropertyAccessExpression(after) &&
    before.name.text === after.name.text &&
    ts.isCallExpression(before.expression) &&
    ts.isCallExpression(after.expression)
  )
    return true;
  const member = b.call.expression;
  if (
    !ts.isAwaitExpression(b.call.parent) ||
    !ts.isPropertyAccessExpression(member) ||
    !ts.isPropertyAccessExpression(member.expression) ||
    member.expression.name.text !== "rejects"
  )
    return false;
  const field = ts.isPropertyAccessExpression(before) ? before : undefined;
  const operation = capturedOperation(field ? unwrap(field.expression) : before);
  if (!operation) return false;
  let value = after;
  if (ts.isIdentifier(value)) {
    const decl = lexicalBinding(value);
    if (
      !decl ||
      !ts.isVariableDeclaration(decl) ||
      !decl.initializer ||
      !ts.isVariableDeclarationList(decl.parent) ||
      !(decl.parent.flags & ts.NodeFlags.Const)
    )
      return false;
    value = decl.initializer;
  }
  if (operation !== syntaxKey(value)) return false;
  if (!field) return same;
  const expected = b.argument && fields(b.argument)?.get(field.name.text);
  return (
    a.matcher === "toBe" &&
    !!a.argument &&
    b.matcher === "toMatchObject" &&
    !!expected &&
    syntaxKey(expected) === syntaxKey(a.argument)
  );
}

// A partial matcher can keep its subject and name but drop a required field.
// Compare only plain literal data. Array length/order and arbitrary expressions
// do not obey the same subset relation as object properties.
export function partialFields(a: Assertion, b: Assertion) {
  if (
    a.matcher !== "toMatchObject" ||
    b.matcher !== a.matcher ||
    a.negated ||
    b.negated ||
    a.call.arguments.length !== 1 ||
    b.call.arguments.length !== 1 ||
    !a.subject ||
    a.subject !== b.subject ||
    !receiver(a.call) ||
    receiver(a.call) !== receiver(b.call) ||
    !literalData(a.argument!) ||
    !literalData(b.argument!)
  )
    return;
  const removed: string[] = [],
    added: string[] = [];
  function compare(left: ts.Expression, right: ts.Expression, prefix: string): boolean {
    const before = fields(left),
      after = fields(right);
    if (!before || !after) return !!prefix && syntaxKey(left) === syntaxKey(right);
    for (const [key, value] of before) {
      const next = after.get(key);
      if (!next) removed.push(prefix + key);
      else if (!compare(value, next, prefix + key + ".")) return false;
    }
    for (const key of after.keys()) if (!before.has(key)) added.push(prefix + key);
    return true;
  }
  if (!compare(a.argument!, b.argument!, "") || (removed.length && added.length)) return;
  const names = removed.length ? removed : added;
  return {
    direction: removed.length
      ? ("loosened" as const)
      : added.length
        ? ("tightened" as const)
        : ("preserved" as const),
    reason:
      "toMatchObject " +
      (removed.length ? "no longer requires " : "now requires ") +
      names
        .slice(0, 4)
        .map((s) => JSON.stringify(s.slice(0, 120)))
        .join(", ") +
      (names.length > 4 ? " and other fields" : "") +
      ".",
  };
}

// Test for implication in both directions before applying the generic
// wildcard heuristic. Adding a partial constraint can strengthen a spy check.
export function matcherDirection(a: Assertion, b: Assertion) {
  if (!a.subject || a.subject !== b.subject) return "uncertain";
  const target = receiver(a.call);
  const direct = !!target && target === receiver(b.call);
  const partialChange = partialFields(a, b);
  if (partialChange) return partialChange.direction;
  const spy = /^to(?:HaveBeen|Be|Have)(?:Nth|Last)?Called/;
  if (spy.test(a.matcher) || spy.test(b.matcher)) {
    if (!direct || a.negated || b.negated) return "uncertain";
    const before = calls(a),
      after = calls(b);
    if (!before || !after) return "uncertain";
    const forward = impliesCalls(before, after),
      reverse = impliesCalls(after, before);
    if (forward && reverse) return "preserved";
    return forward ? "loosened" : reverse ? "tightened" : "uncertain";
  }
  if (addedExpectationFields(a, b)) return "uncertain";
  if (direct && tighterPredicate(a, b)) return "tightened";
  return widerPredicate(a, b) ? "loosened" : "uncertain";
}

export function preservesMatcher(a: Assertion, b: Assertion) {
  const direction = matcherDirection(a, b);
  return direction === "tightened" || direction === "preserved";
}

// A wildcard can move from one property to another without increasing the
// total. Check aligned original values even when the cardinalities agree.
function replacedExact(a: ts.Expression, b: ts.Expression): boolean {
  if (syntaxKey(a) === syntaxKey(b)) return false;
  const left = unwrap(a),
    right = unwrap(b);
  if (asymmetric(right) && !asymmetric(left)) return impliesArgument(left, right);
  if (ts.isArrayLiteralExpression(left) && ts.isArrayLiteralExpression(right))
    return (
      left.elements.length === right.elements.length &&
      left.elements.some((v, i) => replacedExact(v, right.elements[i]!))
    );
  const old = fields(left, true),
    next = fields(right, true);
  if (!old || !next) return false;
  for (const [name, value] of old) {
    const replacement = next.get(name);
    if (replacement && replacedExact(value, replacement)) return true;
  }
  return false;
}

function widerPredicate(before: Assertion, after: Assertion) {
  const a = numericBound(before.argument),
    b = numericBound(after.argument);
  const compare = (matcher: string) => matcher.replace(/OrEqual$/, "");
  if (
    a !== undefined &&
    b !== undefined &&
    before.negated === after.negated &&
    /^toBe(?:Greater|Less)Than(?:OrEqual)?$/.test(before.matcher) &&
    compare(before.matcher) === compare(after.matcher)
  ) {
    const sign = after.negated ? -1 : 1;
    const change = b - a;
    if (change === 0)
      return (
        sign * (Number(after.matcher.endsWith("OrEqual")) - Number(before.matcher.endsWith("OrEqual"))) > 0
      );
    return sign * change * (after.matcher.startsWith("toBeLess") ? 1 : -1) > 0;
  }
  if (before.negated || after.negated) return false;
  // Two broad predicates need an established implication to order them.
  if (before.matcher !== after.matcher && broad.test(before.matcher) && broad.test(after.matcher))
    return (
      before.matcher === "toBeTruthy" &&
      after.matcher === "toBeDefined" &&
      !before.call.arguments.length &&
      !after.call.arguments.length
    );
  if (
    after.wildcards.length > before.wildcards.length ||
    after.wildcards.some((name) => !before.wildcards.includes(name)) ||
    (after.wildcards.length &&
      before.matcher === after.matcher &&
      /^(?:toEqual|toStrictEqual)$/.test(before.matcher) &&
      before.call.arguments.length === 1 &&
      after.call.arguments.length === 1 &&
      replacedExact(before.argument!, after.argument!))
  )
    return true;
  if (before.matcher !== after.matcher) {
    return broad.test(after.matcher) || (before.matcher === "toStrictEqual" && after.matcher === "toEqual");
  }
  return false;
}

// Only infer a tighter check for a direct, positive expect on the same expression.
// The general widening heuristic cannot establish the converse.
function tighterPredicate(a: Assertion, b: Assertion) {
  if (!a.call.arguments.length && !b.call.arguments.length)
    return a.matcher === "toBeDefined" && b.matcher === "toBeTruthy";
  if (b.call.arguments.length !== 1) return false;
  const value = b.argument!;
  if (!a.call.arguments.length && b.matcher === "toBe") {
    if (a.matcher === "toBeDefined") return isLiteral(value);
    if (a.matcher === "toBeTruthy") return value.kind === ts.SyntaxKind.TrueKeyword;
    if (a.matcher === "toBeFalsy") return value.kind === ts.SyntaxKind.FalseKeyword;
  }
  if (a.call.arguments.length !== 1) return false;
  if (a.matcher === "toEqual" && b.matcher === "toStrictEqual")
    return syntaxKey(a.argument!) === syntaxKey(value);
  return (
    /^toBe(?:Greater|Less)Than(?:OrEqual)?$/.test(a.matcher) &&
    a.matcher.replace(/OrEqual$/, "") === b.matcher.replace(/OrEqual$/, "") &&
    numericBound(a.argument) !== undefined &&
    numericBound(value) !== undefined &&
    widerPredicate(b, a)
  );
}
