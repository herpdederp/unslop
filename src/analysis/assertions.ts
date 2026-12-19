import ts from "typescript";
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
    wildcards,
    // Name simple subjects without putting argument values or literals in reports.
    subjectLabel: subject && subjectName(subject),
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
