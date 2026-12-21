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

// Only compare statically named, unique fields. A spread or computed key
// can change the value of a field that appears identical on the two sides.
function fields(expr: ts.Expression) {
  if (!ts.isObjectLiteralExpression(expr)) return;
  const result = new Map<string, string>();
  for (const prop of expr.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) ||
      prop.name.text === "__proto__" ||
      result.has(prop.name.text)
    )
      return;
    result.set(prop.name.text, syntaxKey(prop.initializer));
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
  return !!actual && !!required && [...required].every(([key, value]) => actual.get(key) === value);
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
  return (
    a.matcher === "toBe" &&
    !!a.argument &&
    b.matcher === "toMatchObject" &&
    !!b.argument &&
    fields(b.argument)?.get(field.name.text) === syntaxKey(a.argument)
  );
}

// Test for implication in both directions before applying the generic
// wildcard heuristic. Adding a partial constraint can strengthen a spy check.
export function matcherDirection(a: Assertion, b: Assertion) {
  if (!a.subject || a.subject !== b.subject) return "uncertain";
  const target = receiver(a.call);
  const direct = !!target && target === receiver(b.call);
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
  if (direct && tighterPredicate(a, b)) return "tightened";
  return widerPredicate(a, b) ? "loosened" : "uncertain";
}

export function preservesMatcher(a: Assertion, b: Assertion) {
  const direction = matcherDirection(a, b);
  return direction === "tightened" || direction === "preserved";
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
    after.wildcards.some((name) => !before.wildcards.includes(name))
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
