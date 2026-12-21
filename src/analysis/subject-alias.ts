import ts from "typescript";
import { enabledRegistration, sameEnvironment } from "./execution.js";
import { changesState } from "./renames.js";
import { frameworkName, lexicalBinding, syntaxKey, visit } from "./syntax.js";

function steps(call: ts.CallExpression) {
  const callback = call.arguments[1];
  if (
    call.arguments.length === 2 &&
    callback &&
    (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
    ts.isBlock(callback.body)
  )
    return callback.body.statements;
  return;
}

// Inlining a read, getter or call into an argument can change when it runs.
// Only a primitive literal can move past another expression. For an observed
// value require the sole, direct subject of expect in the next statement.
function safeUse(call: ts.CallExpression, use: ts.Identifier, value: ts.Expression) {
  const member = call.expression;
  if (!ts.isPropertyAccessExpression(member) || member.questionDotToken || call.questionDotToken)
    return false;
  const target = member.expression;
  if (
    !ts.isCallExpression(target) ||
    target.questionDotToken ||
    target.arguments.length !== 1 ||
    !ts.isIdentifier(target.expression) ||
    frameworkName(target.expression) !== "expect"
  )
    return false;
  if (
    ts.isStringLiteral(value) ||
    ts.isNumericLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  )
    return target.arguments[0] !== use;
  if (target.arguments[0] !== use) return false;
  // Assigning an anonymous function can change its inferred name. Only
  // recognize simple thunks where the assertion exercises the thrown error.
  return (
    ts.isIdentifier(value) ||
    ts.isPropertyAccessExpression(value) ||
    ts.isCallExpression(value) ||
    (ts.isArrowFunction(value) &&
      !value.modifiers &&
      !value.parameters.length &&
      ts.isCallExpression(value.body) &&
      /^(toThrow|toThrowError)$/.test(member.name.text))
  );
}

// Only interpret a single fresh const inside an otherwise unchanged test.
// Reconstruct the complete registration including setup, order, matcher and
// arguments. A different check still goes through ordinary loss detection.
export function subjectAlias(before: ts.CallExpression, after: ts.CallExpression) {
  const a = steps(before),
    b = steps(after);
  if (!a || !b || b.length !== a.length + 1 || !enabledRegistration(before) || !enabledRegistration(after))
    return;
  let i = 0;
  while (i < a.length && syntaxKey(a[i]!) === syntaxKey(b[i]!)) i++;
  const prior = a[i],
    extra = b[i]!,
    next = b[i + 1];
  if (
    !prior ||
    !ts.isExpressionStatement(prior) ||
    !ts.isCallExpression(prior.expression) ||
    changesState(prior.expression) ||
    !ts.isVariableStatement(extra) ||
    extra.modifiers ||
    !(extra.declarationList.flags & ts.NodeFlags.Const) ||
    extra.declarationList.flags & ts.NodeFlags.Using ||
    extra.declarationList.declarations.length !== 1 ||
    !next ||
    !ts.isExpressionStatement(next) ||
    !ts.isCallExpression(next.expression)
  )
    return;
  const local = extra.declarationList.declarations[0]!;
  const { name, initializer } = local;
  const callback = after.arguments[1]!;
  if (!ts.isIdentifier(name) || !initializer || lexicalBinding(name, callback)) return;
  const uses: ts.Identifier[] = [];
  let dynamic = false;
  visit(callback, (n) => {
    if (!ts.isIdentifier(n) || n === name) return;
    const p = n.parent;
    if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === n) return;
    if (n.text === "eval") dynamic = true;
    if (n.text === name.text && lexicalBinding(n) === local) uses.push(n);
  });
  const use = uses[0],
    call = next.expression;
  if (
    dynamic ||
    uses.length !== 1 ||
    !use ||
    use.pos < call.pos ||
    use.end > call.end ||
    !safeUse(call, use, initializer)
  )
    return;
  const replacements = new Map([[use, initializer]]);
  if (syntaxKey(before) !== syntaxKey(after, extra, replacements) || !sameEnvironment(before, after))
    return;
  return { call, key: syntaxKey(call, undefined, replacements) };
}
