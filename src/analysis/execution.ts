import ts from "typescript";
import { digest } from "../core.js";
import { assertion } from "./assertions.js";
import { parameterTable } from "./rstest.js";
import { lexicalBinding, syntaxKey, testName, testScope, visit } from "./syntax.js";
import { helperBody, helperOwners } from "./test-helpers.js";
import {
  deferredHook,
  hookRegistration,
  importIdentity,
  importedSetup,
  initializedMock,
  inlineEffect,
  fixtureInput,
  fixtureAssignment,
  moveSyntax,
  type FixtureInitializer,
} from "./hook-setup.js";

// A registration may only be moved through ordinary enabled suites. A call in
// a conditional, an unused function, or after a return is not a replacement.
type Scope = ts.SourceFile | ts.Block;
const noImports = new Map<string, ts.ImportDeclaration>();
type Setup = {
  fixtures: boolean;
  unresolved: ReadonlyMap<string, ts.ImportDeclaration>;
  prefix: string[];
  exit: number;
  hooks: Map<ts.Expression, string[]>;
  key: string;
  installers: ts.SourceFile[];
  initializers: FixtureInitializer[];
  compareInitializers: boolean;
  factoryOnlyHooks: boolean;
  factory?: string;
  opaque?: string;
  issue?: string;
};
const setups = new WeakMap<Scope, Setup>();
function setup(scope: Scope) {
  const cached = setups.get(scope);
  if (cached) return cached;
  const hooks = new Map<ts.Expression, string[]>();
  const imported = ts.isSourceFile(scope) ? importedSetup(scope) : undefined;
  const installers = imported?.installers.slice() ?? [];
  let issue = imported?.issue;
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
      hooks.set(call, [fixtureAssignment(call) ?? syntaxKey(call)]);
    if (!ts.isCallExpression(call)) continue;
    if (testName(call)) continue;
    const registration = hookRegistration(call);
    if (registration) {
      hooks.set(call, registration.keys);
      if (registration.installer) installers.push(registration.installer);
      issue ??= registration.issue;
    } else if (ts.isBlock(scope)) hooks.set(call, [syntaxKey(call)]);
  }
  const prefix = imported?.keys ?? [];
  const initializers = imported?.initializers ?? [];
  const result = {
    unresolved: imported?.unresolved ?? noImports,
    fixtures: imported?.fixtures ?? false,
    exit,
    prefix,
    hooks,
    key: hooks.size || prefix.length ? digest([...prefix, ...[...hooks.values()].flat()]) : "",
    installers,
    initializers,
    compareInitializers: !!imported?.fixtures || initializers.some((step) => !step.inlineImport),
    factory: imported?.factory,
    factoryOnlyHooks: imported?.factoryOnlyHooks ?? false,
    opaque: imported?.factory ?? initializers.find((step) => step.opaque && !step.inlineImport)?.issue,
    issue,
  };
  setups.set(scope, result);
  return result;
}

// Only pay for the inline comparison when a setup module needs it. Position
// counts every registration, including the prefix loaded by earlier imports.
const initializations = new WeakMap<ts.SourceFile, FixtureInitializer[]>();
function initializationsFor(file: ts.SourceFile) {
  const cached = initializations.get(file);
  if (cached) return cached;
  const { initializers, prefix, hooks } = setup(file);
  const steps = initializers.slice();
  let position = prefix.length;
  let tests = 0;
  function compare(node: ts.VariableDeclaration | ts.ExpressionStatement) {
    const step = inlineEffect(node, position);
    if (!step) return;
    // The imported module runs before this file registers any tests.
    if (tests) step.key = digest([step.key, tests]);
    steps.push(step);
  }
  for (const stmt of file.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (!d.initializer) continue;
        const keys = hooks.get(d.initializer);
        if (keys) position += keys.length;
        else compare(d);
      }
    } else if (ts.isExpressionStatement(stmt)) {
      const keys = hooks.get(stmt.expression);
      if (keys) position += keys.length;
      else if (ts.isCallExpression(stmt.expression) && testName(stmt.expression)) tests++;
      else compare(stmt);
    }
  }
  initializations.set(file, steps);
  return steps;
}

function compareInitializers(a: ts.SourceFile, b: ts.SourceFile) {
  const left = initializationsFor(a),
    right = initializationsFor(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i],
      r = right[i];
    if (!r) return "Parent setup in " + l!.issue;
    if (!l || l.key !== r.key) return "Candidate setup in " + r.issue;
    if (l.position !== r.position) {
      // In an advisory factory match, an empty collection can cross a
      // deferred callback registration. All other effects stay ordered.
      const safe = (file: ts.SourceFile) => {
        const s = setup(file);
        return (!s.prefix.length || s.factoryOnlyHooks) && [...s.hooks.keys()].every(deferredHook);
      };
      if (
        !l.emptyCollection ||
        !r.emptyCollection ||
        !(setup(a).factory || setup(b).factory) ||
        !safe(a) ||
        !safe(b)
      )
        return "Candidate setup in " + r.issue;
    }
  }
  return null;
}

// A split can move hundreds of tests through the same pair of files. Check
// that pair only once, including removal of the last inline initializer.
const comparisons = new WeakMap<ts.SourceFile, WeakMap<ts.SourceFile, string | null>>();
export function initializerIssue(before: ts.Node, after: ts.Node) {
  const a = before.getSourceFile(),
    b = after.getSourceFile();
  const x = setup(a),
    y = setup(b);
  if (
    !x.compareInitializers &&
    !y.compareInitializers &&
    x.installers.length === y.installers.length &&
    x.installers.every((s, i) => s.fileName === y.installers[i]!.fileName)
  )
    return;
  let compared = comparisons.get(a);
  if (!compared) {
    compared = new WeakMap();
    comparisons.set(a, compared);
  }
  if (!compared.has(b)) compared.set(b, compareInitializers(a, b));
  return compared.get(b);
}

// An ordinary Playwright suite, without a modifier that changes what runs.
function playwrightSuite(builder: ts.Expression) {
  if (ts.isPropertyAccessExpression(builder) && /^(serial|parallel)$/.test(builder.name.text))
    builder = builder.expression;
  return (
    ts.isPropertyAccessExpression(builder) &&
    builder.name.text === "describe" &&
    ts.isIdentifier(builder.expression)
  );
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
    const untitled = suite?.title === "<untitled suite>" && current.arguments[0] === fn;
    if (!suite?.group || !(untitled || current.arguments.slice(1).includes(fn))) return;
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
      (!guard && (suite.disabled || !(ts.isIdentifier(builder) || playwrightSuite(builder))))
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
  const issue = scopes.find((scope) => scope.issue)?.issue;
  const opaque = scopes[0]?.opaque;
  return {
    issue: issue ?? opaque,
    uncertain: !!issue || !!opaque,
    comparable: !issue,
    factory: scopes[0]?.factory,
    unresolved: scopes[0]?.unresolved ?? noImports,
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
  function read(name: string, key: string) {
    // Two helpers can each export their own `item` under different aliases.
    // Keep distinct inputs in use order instead of overwriting the first one.
    const previous = keys.get(name);
    if (previous === key) return;
    keys.set(name, previous === undefined ? key : digest([name, previous, key]));
  }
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
    if (!binding) return read(n.text, "");
    const fixture = fixtureInput(n, binding, includeLocalFixtures);
    if (fixture) return read(fixture.name, fixture.key);
    if (ts.isImportSpecifier(binding) || ts.isImportClause(binding)) {
      const ref = importIdentity(n, binding);
      return read(n.text, ref ? "import:" + JSON.stringify([n.text, ref]) : "");
    }
    const decl = ts.isBindingElement(binding) ? binding.parent.parent : binding;
    if (!ts.isVariableDeclaration(decl) || !decl.initializer) return read(n.text, "");
    let key = inputKeys.get(decl);
    if (!key) {
      key = digest(syntaxKey(decl));
      inputKeys.set(decl, key);
    }
    read(n.text, key);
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
  // In it.each(rows), the table executes outside the callback. An unchanged
  // registration can still lose rows when that fixture moves into a helper.
  const table = parameterTable(call);
  if (table) {
    // A resolved array gives the row count but loses the binding that must
    // match a named import when the fixture moves into a setup module.
    const input = includeLocalFixtures ? table.input : table.source;
    for (const [name, key] of inputs(input, includeLocalFixtures)) reads.set("table:" + name, key);
  }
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

export function executionShape(call: ts.CallExpression, separateBody = false) {
  const context = execution(call);
  return separateBody ? context.environment : context.shape;
}

// Adding a check can introduce a new import. For a retained registration,
// compare bindings used on both sides, while keeping setup initializers strict.
export function changedExecution(a: ts.CallExpression, b: ts.CallExpression) {
  if (initializerIssue(a, b)) return true;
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
  if (initializerIssue(a, b)) return false;
  // A local function in a different file can have the same name but a
  // different implementation or captures. Compare the declarations read.
  const fixtures =
    a.getSourceFile().fileName !== b.getSourceFile().fileName ||
    hookContext(a).fixtures ||
    hookContext(b).fixtures;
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
