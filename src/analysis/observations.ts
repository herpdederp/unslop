import ts from "typescript";
import { assertion, type Assertion } from "./assertions.js";
import { contextOwner, frameworkName, lexicalBinding, visit } from "./syntax.js";

// Matchers that compare values without calling the subject or an argument.
// toThrow and toSatisfy invoke what they receive. A custom matcher can do anything.
const matchers = new Set(
  `toBe toEqual toStrictEqual toBeDefined toBeUndefined toBeNull toBeNaN toBeTruthy toBeFalsy toBeTypeOf
  toBeInstanceOf toBeOneOf toBeCloseTo toBeGreaterThan toBeGreaterThanOrEqual toBeLessThan
  toBeLessThanOrEqual toContain toContainEqual toHaveLength toHaveProperty toMatch toMatchObject
  toMatchSnapshot toMatchInlineSnapshot toBeCalled toBeCalledTimes toBeCalledWith toHaveBeenCalled
  toHaveBeenCalledOnce toHaveBeenCalledTimes toHaveBeenCalledWith toHaveBeenCalledExactlyOnceWith
  toHaveBeenLastCalledWith toHaveBeenNthCalledWith toBeInTheDocument toBeVisible toBeDisabled toBeEnabled
  toBeChecked toBeRequired toBeEmptyDOMElement toContainElement toHaveAttribute toHaveClass toHaveFocus
  toHaveStyle toHaveTextContent toHaveValue toHaveDisplayValue toHaveAccessibleName
  toHaveAccessibleDescription assert ok equal notEqual strictEqual notStrictEqual deepEqual notDeepEqual
  deepStrictEqual notDeepStrictEqual match doesNotMatch eql include lengthOf`.split(/\s+/),
);
const asymmetric = new Set(
  "any anything objectContaining arrayContaining stringContaining stringMatching closeTo".split(" "),
);
const globals = new Set(
  `String Number Boolean Object.keys Object.values Object.entries Array.isArray JSON.stringify
  Number.isInteger Number.isFinite Number.isNaN Math.abs Math.ceil Math.floor Math.max Math.min
  Math.round`.split(/\s+/),
);
const reads = new Set(
  `getAttribute hasAttribute querySelector querySelectorAll closest matches contains at includes indexOf
  startsWith endsWith slice split trim toLowerCase toUpperCase toString`.split(/\s+/),
);
const iterations = new Set("every filter find findIndex flatMap map some".split(" "));
const query =
  /^(?:get|query)(?:All)?By(?:AltText|DisplayValue|LabelText|PlaceholderText|Role|TestId|Text|Title)$/;

const inline = (n: ts.Node | undefined) => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));

function knownCall(call: ts.CallExpression): boolean {
  const target = call.expression;
  if (ts.isIdentifier(target)) {
    const binding = lexicalBinding(target);
    return (
      frameworkName(target) === "expect" ||
      (!binding && globals.has(target.text)) ||
      // Testing Library returns its queries from render().
      (!!binding && ts.isBindingElement(binding) && query.test(target.text))
    );
  }
  if (!ts.isPropertyAccessExpression(target)) return false;
  const name = target.name.text;
  let owner = target.expression;
  if (ts.isPropertyAccessExpression(owner) && owner.name.text === "not") owner = owner.expression;
  if (ts.isIdentifier(owner)) {
    if (frameworkName(owner) === "expect") return name === "soft" || asymmetric.has(name);
    if (name === "expect" && contextOwner(owner)) return true;
    if (/^(?:vi|jest)$/.test(frameworkName(owner))) return name === "mocked";
    if (!lexicalBinding(owner) && globals.has(owner.text + "." + name)) return true;
  }
  // A named callback runs code that is not visible in the assertion.
  if (iterations.has(name)) return call.arguments.length === 1 && inline(call.arguments[0]);
  return reads.has(name) || query.test(name);
}

// Accept only syntax known to read values. Any other call can wait, send a
// request, write state or replace a mock, whatever its name suggests.
export function readsOnly(node: ts.Node, skip?: ts.Node): boolean {
  if (node === skip) return true;
  if (
    ts.isAwaitExpression(node) ||
    ts.isYieldExpression(node) ||
    ts.isDeleteExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ts.isSpreadElement(node) ||
    ts.isClassExpression(node) ||
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    (ts.isCallExpression(node) && !knownCall(node))
  )
    return false;
  return !ts.forEachChild(node, (child) => !readsOnly(child, skip));
}

// An added assertion can run before an original step, so evaluating it must
// leave the program as it was. The matcher itself is checked separately.
// A second check on the subject of the next original check may repeat its call.
export function observes(call: ts.CallExpression, next?: Assertion) {
  const check = assertion(call);
  if (!check?.subject || check.property || !matchers.has(check.matcher)) return false;
  let target: ts.Expression = call.expression;
  while (ts.isPropertyAccessExpression(target)) {
    // An unawaited promise matcher settles during a later step.
    if (/^(?:resolves|rejects)$/.test(target.name.text)) return false;
    target = target.expression;
  }
  let repeated = check.subject === next?.subject ? check.expression : undefined;
  if (repeated)
    visit(repeated, (n) => {
      if (ts.isAwaitExpression(n)) repeated = undefined;
    });
  let root = target;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
  return (
    ts.isIdentifier(root) &&
    (/^(?:expect|expectTypeOf|assert)$/.test(frameworkName(root)) || !!contextOwner(root)) &&
    readsOnly(target, repeated) &&
    call.arguments.every((arg) => readsOnly(arg))
  );
}
