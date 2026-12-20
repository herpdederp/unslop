import ts from "typescript";
import { digest } from "../core.js";
import { assertion } from "./assertions.js";
import { lexicalBinding, syntaxKey, testName, testScope, visit } from "./syntax.js";
import { helperBody, helperOwners } from "./test-helpers.js";
import {
  hookRegistration,
  importIdentity,
  importedSetup,
  initializedMock,
  fixtureKey,
  moveSyntax,
} from "./hook-setup.js";

// A registration may only be moved through ordinary enabled suites. A call in
// a conditional, an unused function, or after a return is not a replacement.
type Scope = ts.SourceFile | ts.Block;
type Setup = {
  fixtures: boolean;
  unresolved?: string;
  prefix: string[];
  exit: number;
  hooks: Map<ts.Expression, string[]>;
  key: string;
  installers: ts.SourceFile[];
  uncertain: boolean;
};
const setups = new WeakMap<Scope, Setup>();
function setup(scope: Scope) {
  const cached = setups.get(scope);
  if (cached) return cached;
  const hooks = new Map<ts.Expression, string[]>();
  const imported = ts.isSourceFile(scope) ? importedSetup(scope) : undefined;
  const installers = imported?.installers.slice() ?? [];
  let uncertain = imported?.uncertain ?? false;
  let exit = Infinity;
  for (const step of scope.statements) {
    if (ts.isVariableStatement(step))
      for (const d of step.declarationList.declarations) {
        const key = initializedMock(d);
        if (key) hooks.set(d.initializer!, [key]);
      }
    if (ts.isReturnStatement(step) || ts.isThrowStatement(step)) {
      exit = step.pos;
      break;
    }
    if (!ts.isExpressionStatement(step)) continue;
    const call = step.expression;
    if (ts.isBinaryExpression(call) && call.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      hooks.set(call, [syntaxKey(call)]);
    if (!ts.isCallExpression(call)) continue;
    if (testName(call)) continue;
    const registration = hookRegistration(call);
    if (registration) {
      hooks.set(call, registration.keys);
      if (registration.installer) installers.push(registration.installer);
      if (registration.uncertain) uncertain = true;
    } else if (ts.isBlock(scope)) hooks.set(call, [syntaxKey(call)]);
  }
  const prefix = imported?.keys ?? [];
  const result = {
    unresolved: imported?.unresolved,
    fixtures: imported?.fixtures ?? false,
    exit,
    prefix,
    hooks,
    key: hooks.size || prefix.length ? digest([...prefix, ...[...hooks.values()].flat()]) : "",
    installers,
    uncertain,
  };
  setups.set(scope, result);
  return result;
}

function enclosing(call: ts.CallExpression, allowGuard = false) {
  const scopes: Scope[] = [];
  let enabled = true;
  for (let current = call; ;) {
    const parent = current.parent;
    if (current.questionDotToken) return;
    let fn: ts.Node;
    if (ts.isExpressionStatement(parent)) {
      const scope = parent.parent;
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) return;
      if (setup(scope).exit < parent.pos) return;
      scopes.unshift(scope);
      if (ts.isSourceFile(scope)) return { scopes, enabled };
      fn = scope.parent;
    } else fn = parent;
    if (
      !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ||
      fn.asteriskToken ||
      !ts.isCallExpression(fn.parent)
    )
      return;
    current = fn.parent;
    const suite = testName(current);
    if (!suite?.group || !current.arguments.slice(1).includes(fn)) return;
    // A suite guard is a separate blocker. Keep the origin of an exact move
    // into it so the audit can identify the guard as affecting existing tests.
    const builder = current.expression;
    const guard =
      allowGuard &&
      ts.isCallExpression(builder) &&
      ts.isPropertyAccessExpression(builder.expression) &&
      /^(runIf|skipIf)$/.test(builder.expression.name.text) &&
      ts.isIdentifier(builder.expression.expression);
    if (
      suite.only ||
      suite.title === "<dynamic>" ||
      (!guard && (suite.disabled || !ts.isIdentifier(builder)))
    )
      enabled = false;
  }
}

export function registered(call: ts.CallExpression) {
  return enclosing(call) !== undefined;
}
export function enabledRegistration(call: ts.CallExpression, allowGuard = false) {
  const test = testName(call);
  return !!test && !test.disabled && !test.only && !!enclosing(call, allowGuard)?.enabled;
}

export function hookContext(call: ts.CallExpression) {
  const scopes = enclosing(call, true)?.scopes.map(setup) ?? [];
  return {
    uncertain: scopes.some((scope) => scope.uncertain),
    unresolved: scopes[0]?.unresolved ?? "[]",
    fixtures: scopes[0]?.fixtures ?? false,
    installers: scopes.flatMap((scope) => scope.installers),
  };
}

// A stable title can remain inside an indirect registration on both sides.
// Compare its guards without claiming that either branch actually ran.
function conditions(call: ts.CallExpression) {
  const guards = [];
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    const p = n.parent;
    if (ts.isIfStatement(p)) guards.push([p.kind, guardKey(p.expression), n === p.thenStatement]);
    if (ts.isConditionalExpression(p)) guards.push([p.kind, guardKey(p.condition), n === p.whenTrue]);
    if (ts.isBinaryExpression(p) && n === p.right) guards.push([p.operatorToken.kind, guardKey(p.left)]);
  }
  return guards;
}

type Execution = { key: string; shape: string; environment: string; reads: Map<string, string> };
const contexts = new WeakMap<ts.CallExpression, Execution>();
const fixtureContexts = new WeakMap<ts.CallExpression, Execution>();
const positions = new WeakMap<ts.CallExpression, string>();
const inputKeys = new WeakMap<ts.Node, string>();

// Track the initializers actually read by this test rather than treating
// every new variable elsewhere in the file as a setup change.
function inputs(body: ts.Node, includeLocalFixtures = false) {
  const keys = new Map<string, string>();
  visit(body, (n) => {
    if (
      !ts.isIdentifier(n) ||
      ts.isTypeReferenceNode(n.parent) ||
      ((ts.isPropertyAccessExpression(n.parent) || ts.isPropertyAssignment(n.parent)) &&
        n.parent.name === n)
    )
      return;
    const binding = lexicalBinding(n);
    if (binding && binding.pos >= body.pos && binding.end <= body.end) return;
    if (!binding) {
      keys.set(n.text, "");
      return;
    }
    const fixture = fixtureKey(n, binding, includeLocalFixtures);
    if (fixture) {
      const name =
        ts.isImportSpecifier(binding) && binding.propertyName ? binding.propertyName.text : n.text;
      keys.set(name, fixture);
      return;
    }
    keys.set(n.text, "");
    if (ts.isImportSpecifier(binding)) {
      const ref = importIdentity(n);
      if (ref) keys.set(n.text, "import:" + JSON.stringify([n.text, ref]));
      return;
    }
    const decl = ts.isBindingElement(binding) ? binding.parent.parent : binding;
    if (!ts.isVariableDeclaration(decl) || !decl.initializer) return;
    let key = inputKeys.get(decl);
    if (!key) {
      key = digest(syntaxKey(decl));
      inputKeys.set(decl, key);
    }
    keys.set(n.text, key);
  });
  return keys;
}

function initializers(reads: Map<string, string>, localsOnly = false) {
  return [...new Set(reads.values())].filter((v) => v && !(localsOnly && v.startsWith("import:"))).sort();
}

export function guardKey(expr: ts.Expression) {
  return digest([syntaxKey(expr), initializers(inputs(expr))]);
}

export function skipKey(call: ts.CallExpression) {
  return digest([guardKey(call), conditions(call)]);
}

// Keep setup, control flow and disposal in the parsed callback. Only standalone
// assertions may disappear from its skeleton. A structural cursor advances
// through everything else, including entry to and exit from nested callbacks.
// An initial check and a post-flush check therefore have different positions
// even when their text is identical.
function execution(call: ts.CallExpression, includeLocalFixtures = false) {
  const cache = includeLocalFixtures ? fixtureContexts : contexts;
  const cached = cache.get(call);
  if (cached) return cached;
  const context = enclosing(call);
  const helper = helperBody(call);
  const hooks = context?.scopes.flatMap((scope) => {
    const { hooks, key, prefix } = setup(scope);
    // Associate the hook with the scope that registered it. A file hook
    // applies unchanged when a nested suite gets a new title.
    const scoped = (value: string) =>
      ts.isSourceFile(scope) ? value : JSON.stringify([testScope(scope), value]);
    if (!helper?.hook || !hooks.has(helper.hook)) return key ? [scoped(key)] : [];
    const rest = [...prefix, ...[...hooks].flatMap(([hook, value]) => (hook === helper.hook ? [] : value))];
    return rest.length ? [scoped(digest(rest))] : [];
  });
  const callback = call.arguments
    .slice(1)
    .find(
      (arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
        ts.isArrowFunction(arg) || ts.isFunctionExpression(arg),
    );
  const body = helper?.body ?? callback?.body;
  const omitted = new Set<ts.Node>();
  let cursor = body && !ts.isBlock(body) ? 1 : 0;
  function walk(node: ts.Node) {
    const expression = ts.isExpressionStatement(node) && ts.isBlock(node.parent) ? node.expression : node;
    if (ts.isCallExpression(expression) && assertion(expression)?.subject) {
      positions.set(expression, String(cursor));
      if (node === body || node !== expression) {
        omitted.add(node);
        return;
      }
    }
    cursor++;
    node.forEachChild(walk);
    cursor++;
  }
  // A synchronous concise check can be extracted into a block. Retain the
  // return distinction for asynchronous expectations and all non-checks.
  if (body) walk(body);
  const onlyChecks =
    body &&
    (ts.isBlock(body)
      ? body.statements.every((s) => omitted.has(s))
      : omitted.has(body) && !/\.(?:resolves|rejects|poll)\b/.test(body.getText()));
  const structure = body && (onlyChecks ? "checks" : moveSyntax(body, omitted));
  const reads = body ? inputs(body, includeLocalFixtures) : new Map<string, string>();
  // The fixture builder can change even when the registration text is stable.
  let runner = call.expression;
  while (ts.isCallExpression(runner) || ts.isPropertyAccessExpression(runner)) runner = runner.expression;
  const binding = ts.isIdentifier(runner) && lexicalBinding(runner);
  const fixture = binding && ts.isVariableDeclaration(binding) ? syntaxKey(binding) : undefined;
  const environment = JSON.stringify([
    hooks,
    !context && conditions(call),
    !!callback?.asteriskToken,
    fixture,
    ts.isIdentifier(runner) && importIdentity(runner),
  ]);
  const shape = JSON.stringify([environment, structure]);
  const key = JSON.stringify([shape, initializers(reads)]);
  const result = { key, shape, environment, reads };
  cache.set(call, result);
  return result;
}

export function executionKey(call: ts.CallExpression, includeLocalFixtures = false) {
  return execution(call, includeLocalFixtures).key;
}

export function executionShape(call: ts.CallExpression) {
  return execution(call).shape;
}

// Adding a check can introduce a new import. For a retained registration,
// compare bindings used on both sides, while keeping setup initializers strict.
export function changedExecution(a: ts.CallExpression, b: ts.CallExpression) {
  const fixtures = hookContext(a).fixtures || hookContext(b).fixtures;
  const old = execution(a, fixtures),
    next = execution(b, fixtures);
  if (old.key === next.key) return false;
  if (
    old.shape !== next.shape ||
    JSON.stringify(initializers(old.reads, true)) !== JSON.stringify(initializers(next.reads, true))
  )
    return true;
  for (const [name, key] of old.reads)
    if (next.reads.has(name) && next.reads.get(name) !== key) return true;
  return false;
}

// Added assertions may read extra variables. Require every original input to
// retain its binding, including an unbound name that could now be shadowed.
export function sameEnvironment(a: ts.CallExpression, b: ts.CallExpression) {
  const fixtures = hookContext(a).fixtures || hookContext(b).fixtures;
  const old = execution(a, fixtures),
    next = execution(b, fixtures);
  if (old.environment !== next.environment) return false;
  for (const [name, key] of old.reads) if (next.reads.get(name) !== key) return false;
  return true;
}

export function assertionPosition(call: ts.CallExpression) {
  if (!positions.has(call)) {
    let owner = helperOwners(call.getSourceFile()).get(call);
    for (let n: ts.Node | undefined = call.parent; !owner && n; n = n.parent) {
      if (ts.isCallExpression(n) && testName(n)) owner = n;
    }
    if (owner) executionKey(owner);
  }
  return positions.get(call) ?? "";
}
