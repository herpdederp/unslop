import ts from "typescript";
import { frameworkName, syntaxKey, visit } from "./syntax.js";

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
  return !!subject && ts.isIdentifier(callee) && frameworkName(callee) === "expect" && isLiteral(subject);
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
  const name = frameworkName(root);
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
    matcher,
    wildcards,
    subject: subject && syntaxKey(subject),
    argument: call.arguments[0],
    negated: members.includes("not"),
  };
}

export type Assertion = NonNullable<ReturnType<typeof assertion>>;
export function widened(before: Assertion, after: Assertion) {
  if (
    after.wildcards.length > before.wildcards.length ||
    after.wildcards.some((name) => !before.wildcards.includes(name))
  )
    return true;
  if (before.matcher === "toHaveBeenCalledTimes" && after.matcher === "toHaveBeenCalled") return true;
  if (before.matcher === "toHaveBeenCalledWith" && after.matcher === "toHaveBeenCalled") return true;
  const a = before.argument,
    b = after.argument;
  const compare = (matcher: string) => matcher.replace(/OrEqual$/, "");
  if (
    a &&
    b &&
    ts.isNumericLiteral(a) &&
    ts.isNumericLiteral(b) &&
    before.negated === after.negated &&
    /^toBe(?:Greater|Less)Than/.test(before.matcher) &&
    compare(before.matcher) === compare(after.matcher)
  ) {
    const sign = after.negated ? -1 : 1;
    const change = Number(b.text) - Number(a.text);
    if (change === 0)
      return (
        sign * (Number(after.matcher.endsWith("OrEqual")) - Number(before.matcher.endsWith("OrEqual"))) > 0
      );
    return sign * change * (after.matcher.startsWith("toBeLess") ? 1 : -1) > 0;
  }
  if (before.matcher !== after.matcher) {
    return broad.test(after.matcher) || (before.matcher === "toStrictEqual" && after.matcher === "toEqual");
  }
  return false;
}
