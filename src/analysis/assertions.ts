import ts from "typescript";
import { contextOwner, frameworkName, syntaxKey, visit } from "./syntax.js";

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
export function widened(before: Assertion, after: Assertion) {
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
  if (before.matcher === "toHaveBeenCalledTimes" && after.matcher === "toHaveBeenCalled") return true;
  if (before.matcher === "toHaveBeenCalledWith" && after.matcher === "toHaveBeenCalled") return true;
  if (before.matcher !== after.matcher) {
    return broad.test(after.matcher) || (before.matcher === "toStrictEqual" && after.matcher === "toEqual");
  }
  return false;
}

// Only infer a tighter check for a direct, positive expect on the same expression.
// The general widening heuristic cannot establish the converse.
export function tightened(a: Assertion, b: Assertion) {
  if (!a.subject || a.subject !== b.subject) return false;
  function receiver(call: ts.CallExpression) {
    const member = call.expression;
    if (!ts.isPropertyAccessExpression(member) || member.questionDotToken || call.questionDotToken) return;
    const target = member.expression;
    if (
      ts.isCallExpression(target) &&
      ts.isIdentifier(target.expression) &&
      frameworkName(target.expression) === "expect"
    )
      return syntaxKey(target);
    return;
  }
  const subject = receiver(a.call);
  if (!subject || subject !== receiver(b.call)) return false;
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
    widened(b, a)
  );
}
