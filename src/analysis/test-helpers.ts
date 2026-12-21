import ts from "typescript";
import { frameworkName, lexicalBinding, testName, visit } from "./syntax.js";

type Helper = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
type Block = ts.SourceFile | ts.Block;

// Unlike arbitrary nested callbacks, the root initializer runs immediately.
// Accept named imports (including aliases) and the global, never a local stub.
export function rootCallback(call: ts.CallExpression) {
  const id = call.expression;
  const callback = call.arguments[0];
  if (
    !ts.isIdentifier(id) ||
    call.questionDotToken ||
    !callback ||
    !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
    callback.asteriskToken
  )
    return;
  const binding = lexicalBinding(id);
  if (!binding) return id.text === "createRoot" ? callback : undefined;
  if (ts.isImportSpecifier(binding) && (binding.propertyName ?? binding.name).text === "createRoot") {
    const source = binding.parent.parent.parent.moduleSpecifier;
    if (ts.isStringLiteral(source) && /^(?:solid-js(?:\/|$)|\.\.?\/)/.test(source.text)) return callback;
  }
  return;
}

// A helper merely appearing in the same file is not evidence of execution.
// Resolve only one local implementation, one call and a direct path from a
// test callback. This deliberately avoids project resolution and execution.
export function returnedCall(body: ts.ConciseBody) {
  let expr: ts.Expression | undefined;
  let joined = false;
  if (ts.isBlock(body)) {
    const [statement] = body.statements;
    if (!statement || body.statements.length !== 1) return;
    if (ts.isExpressionStatement(statement)) expr = statement.expression;
    else if (ts.isReturnStatement(statement)) {
      expr = statement.expression;
      joined = true;
    }
  } else {
    expr = body;
    joined = true;
  }
  if (expr && ts.isAwaitExpression(expr)) {
    expr = expr.expression;
    joined = true;
  }
  if (expr && ts.isCallExpression(expr) && !expr.questionDotToken && ts.isIdentifier(expr.expression))
    return { call: expr, name: expr.expression.text, joined };
  return;
}
function visible(scope: ts.Node, from: ts.Node) {
  if (!ts.isSourceFile(scope) && !ts.isBlock(scope)) return false;
  for (let n: ts.Node | undefined = from; n; n = n.parent) if (n === scope) return true;
  return false;
}
function setupScope(assign: ts.BinaryExpression) {
  const statement = assign.parent;
  if (!ts.isExpressionStatement(statement) || !ts.isBlock(statement.parent)) return;
  if (statement.parent.statements.length !== 1) return;
  const setup = statement.parent.parent;
  if (!ts.isArrowFunction(setup) && !ts.isFunctionExpression(setup)) return;
  const call = setup.parent;
  if (
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    frameworkName(call.expression) !== "beforeAll" ||
    !ts.isExpressionStatement(call.parent)
  )
    return;
  return { scope: call.parent.parent, hook: call };
}

const byFile = new WeakMap<ts.SourceFile, Map<ts.CallExpression, ts.CallExpression>>();
type Implementation = { body: ts.ConciseBody; hook?: ts.CallExpression };
const implementations = new WeakMap<ts.CallExpression, Implementation>();
export function helperBody(test: ts.CallExpression) {
  helperOwners(test.getSourceFile());
  return implementations.get(test);
}

export function helperOwners(file: ts.SourceFile) {
  const cached = byFile.get(file);
  if (cached) return cached;
  const owners = new Map<ts.CallExpression, ts.CallExpression>();
  byFile.set(file, owners);
  const targets = new Map<string, { test: ts.CallExpression; call: ts.CallExpression; joined: boolean }>();
  const calls = new Map<string, number>();
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      calls.set(name, (calls.get(name) ?? 0) + 1);
    }
    const test = testName(node);
    if (!test || test.group || test.disabled || test.only) return;
    for (const arg of node.arguments.slice(1)) {
      if (!ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)) continue;
      const match = returnedCall(arg.body);
      if (match) targets.set(match.name, { ...match, test: node });
    }
  });
  if (!targets.size) return owners;
  const bindings = new Map<string, ts.Node[]>(),
    writes = new Map<string, ts.BinaryExpression[]>();
  visit(file, (n) => {
    if (ts.isIdentifier(n) && targets.has(n.text)) {
      const parent = n.parent;
      if (
        (ts.isVariableDeclaration(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isImportSpecifier(parent) ||
          ts.isImportClause(parent) ||
          ts.isBindingElement(parent)) &&
        parent.name === n
      )
        bindings.set(n.text, [...(bindings.get(n.text) ?? []), parent]);
      if (
        ts.isBinaryExpression(parent) &&
        parent.left === n &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      )
        writes.set(n.text, [...(writes.get(n.text) ?? []), parent]);
    }
  });
  for (const [name, { call, test, joined }] of targets) {
    const defs = bindings.get(name),
      assignments = writes.get(name) ?? [];
    if (calls.get(name) !== 1 || defs?.length !== 1) continue;
    const def = defs[0]!;
    let fn: Helper;
    let hook: ts.CallExpression | undefined;
    if (ts.isFunctionDeclaration(def)) {
      if (assignments.length || !visible(def.parent, call)) continue;
      fn = def;
    } else if (ts.isVariableDeclaration(def) && ts.isVariableStatement(def.parent.parent)) {
      const scope = def.parent.parent.parent;
      if (!visible(scope, call)) continue;
      let value = def.initializer;
      const setup = assignments.length === 1 ? setupScope(assignments[0]!) : undefined;
      if (!value && setup?.scope === scope) {
        value = assignments[0]!.right;
        hook = setup.hook;
      } else if (assignments.length) continue;
      if (!value || (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value))) continue;
      fn = value;
    } else continue;
    if (
      !fn.body ||
      fn.asteriskToken ||
      fn.parameters.length !== call.arguments.length ||
      fn.parameters.some((p, i) => {
        const arg = call.arguments[i]!;
        return (
          p.initializer ||
          p.dotDotDotToken ||
          !ts.isIdentifier(p.name) ||
          !ts.isIdentifier(arg) ||
          arg.text !== p.name.text
        );
      }) ||
      (!joined && fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword))
    )
      continue;
    implementations.set(test, { body: fn.body, hook });
    function link(n: ts.Node) {
      if (ts.isFunctionLike(n)) {
        const caller = n.parent;
        if (!ts.isCallExpression(caller) || rootCallback(caller) !== n) return;
      }
      if (ts.isBlock(n)) {
        for (const statement of n.statements) {
          link(statement);
          if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
        }
        return;
      }
      if (
        ts.isIfStatement(n) ||
        ts.isCatchClause(n) ||
        ts.isConditionalExpression(n) ||
        ts.isIterationStatement(n, false) ||
        ts.isSwitchStatement(n) ||
        (ts.isBinaryExpression(n) &&
          [
            ts.SyntaxKind.AmpersandAmpersandToken,
            ts.SyntaxKind.BarBarToken,
            ts.SyntaxKind.QuestionQuestionToken,
          ].includes(n.operatorToken.kind))
      )
        return;
      if (ts.isCallExpression(n)) owners.set(n, test);
      n.forEachChild(link);
    }
    link(fn.body);
  }
  return owners;
}

// Resolve a numeric timeout shorthand only from an enclosing const declaration.
export function timeoutKey(arg: ts.Expression) {
  if (!ts.isObjectLiteralExpression(arg) || arg.properties.length !== 1) return;
  const p = arg.properties[0]!;
  if (p.name?.getText() !== "timeout") return;
  const value = ts.isShorthandPropertyAssignment(p)
    ? p.name
    : ts.isPropertyAssignment(p)
      ? p.initializer
      : undefined;
  if (!value) return;
  if (ts.isNumericLiteral(value)) return "timeout=" + value.text;
  if (!ts.isIdentifier(value)) return;
  for (let n: ts.Node | undefined = arg.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters.some((x) => x.name.getText() === value.text)) return;
    if (!ts.isSourceFile(n) && !ts.isBlock(n)) continue;
    const scope: Block = n;
    for (const s of scope.statements) {
      if (!ts.isVariableStatement(s)) continue;
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.name.text !== value.text) continue;
        if (
          s.declarationList.flags & ts.NodeFlags.Const &&
          d.initializer &&
          ts.isNumericLiteral(d.initializer)
        )
          return "timeout=" + d.initializer.text;
        return;
      }
    }
  }
  return;
}
