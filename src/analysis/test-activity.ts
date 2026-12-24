import ts from "typescript";
import { assertion } from "./assertions.js";
import { logging } from "./failure-handling.js";
import { definition, obstacle, referencesValue } from "./reachability.js";
import { contextOwner, lexicalBinding, syntaxKey, visit } from "./syntax.js";
import { tableExpression } from "./test-tables.js";

// A test without its own assertion can still fail through a helper that
// asserts, or because the code it runs throws. Rank what is left of it.
const ranks = { statement: 1, run: 2, check: 3 };
type Step = { rank: number; node: ts.Node; name?: string };
type Skipped = { node: ts.Node; guard: ts.Node };
type Activity = { steps: Step[]; skipped: Skipped[]; rank: number };

const named = /^(?:expect|assert|should)(?![a-z])/;
function checkMember(call: ts.CallExpression) {
  const target = call.expression;
  return ts.isPropertyAccessExpression(target) && named.test(target.name.text);
}

type Implementation = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;
function inlineFunction(node: ts.Node): node is ts.FunctionExpression | ts.ArrowFunction {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}
function implementation(id: ts.Identifier): Implementation | undefined {
  const binding = lexicalBinding(id);
  if (!binding) return;
  if (ts.isFunctionDeclaration(binding)) return binding.body && binding;
  if (!ts.isVariableDeclaration(binding) || !binding.initializer) return;
  const value = tableExpression(binding.initializer);
  return inlineFunction(value) ? value : undefined;
}

const read = new WeakMap<ts.Node, boolean>();
function asserts(fn: Implementation): boolean {
  const saved = read.get(fn);
  if (saved !== undefined) return saved;
  // A recursive call adds no check of its own.
  read.set(fn, false);
  let found = false;
  visit(fn.body!, (n) => {
    found ||= ts.isCallExpression(n) ? !!assertion(n) || checkMember(n) : ts.isIdentifier(n) && checks(n);
  });
  read.set(fn, found);
  return found;
}

// Read a local helper. Without its code, only a name like expectPaid() tells.
function checks(id: ts.Identifier): boolean {
  const binding = lexicalBinding(id);
  if (binding && !referencesValue(id, binding)) return false;
  const fn = implementation(id);
  if (fn) return named.test(id.text) || asserts(fn);
  if (!named.test(id.text) || !ts.isCallExpression(id.parent)) return false;
  if (id.parent.expression === id) return true;
  // orders.forEach(expectPaid) passes an imported helper on.
  return !!binding && (ts.isImportSpecifier(binding) || ts.isImportClause(binding));
}

// test("paid", withDatabase(async (db) => { ... })) wraps the body in a call.
function callbacks(value: ts.Expression): Implementation[] {
  value = tableExpression(value);
  if (inlineFunction(value)) return [value];
  return ts.isCallExpression(value) ? value.arguments.flatMap(callbacks) : [];
}

function activity(test: ts.CallExpression): Activity {
  const steps: Step[] = [];
  const skipped: Skipped[] = [];
  const add = (rank: number, node: ts.Node, name?: string) => steps.push({ rank, node, name });
  function walk(node: ts.Node) {
    if (ts.isFunctionLike(node)) {
      // A local function counts where the test uses it.
      const place = definition(node);
      if (ts.isFunctionDeclaration(place) || ts.isVariableDeclaration(place)) return;
    } else if (ts.isCallExpression(node)) {
      const target = node.expression;
      const name = ts.isPropertyAccessExpression(target) ? target.name : target;
      const label = ts.isIdentifier(name) ? name.text : undefined;
      if (checkMember(node)) add(ranks.check, node, label);
      // done() and a log line cannot check anything. A helper is counted by its name below.
      else if (!logging(node) && !(ts.isIdentifier(target) && (contextOwner(target) || checks(target))))
        add(ranks.run, node, label);
    } else if (ts.isIdentifier(node)) {
      if (checks(node)) add(ranks.check, node, node.text);
    } else if (
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isThrowStatement(node)
    )
      add(ranks.run, node);
    else if (
      ts.isStatement(node) &&
      !ts.isBlock(node) &&
      !ts.isEmptyStatement(node) &&
      !(ts.isReturnStatement(node) && !node.expression)
    )
      add(ranks.statement, node);
    node.forEachChild((child) => {
      const guard = obstacle(child);
      if (guard) skipped.push({ node: child, guard });
      else walk(child);
    });
  }
  const inline = test.arguments.flatMap(callbacks);
  if (inline.length) for (const fn of inline) walk(fn.body!);
  else {
    // test("paid", scenario) runs a function defined elsewhere.
    const scenario = test.arguments
      .slice(1)
      .find((n) => ts.isIdentifier(n) || ts.isCallExpression(n) || ts.isPropertyAccessExpression(n));
    const fn = scenario && ts.isIdentifier(scenario) && !checks(scenario) && implementation(scenario);
    if (fn) walk(fn.body!);
    else if (scenario) {
      add(ranks.run, scenario);
      walk(scenario);
    }
  }
  return { steps, skipped, rank: steps.reduce((top, s) => Math.max(top, s.rank), 0) };
}

function changed(from: ts.CallExpression[], to: ts.CallExpression[]) {
  const same = to.map((test) => syntaxKey(test));
  return from.filter((test) => {
    const i = same.indexOf(syntaxKey(test));
    if (i >= 0) same.splice(i, 1);
    return i < 0;
  });
}

// The step that the base test had. If its code is still there, but an exit or
// a constant guard now skips it, blocked says where.
export type Loss = { node: ts.Node; helper?: string; asserts?: boolean; blocked?: Skipped };

// Compare tests that share a title and have no assertion of their own. Leave
// out unchanged ones. A weaker helper is reported at its own definition.
export function lostChecks(before: ts.CallExpression[], after: ts.CallExpression[]) {
  const prior = changed(before, after).map(activity);
  const current = changed(after, before).map(activity);
  const helpers = (test: Activity) =>
    new Set(test.steps.filter((s) => s.rank === ranks.check).map((s) => s.name));
  const calls = (test: Activity, names: Set<string | undefined>) =>
    test.steps.filter((s) => s.name && names.has(s.name)).length;
  const all = new Set([...prior, ...current].flatMap((test) => [...helpers(test)]));
  const count = (tests: Activity[]) => tests.reduce((n, test) => n + calls(test, all), 0);
  const fewer = prior.length <= current.length && count(prior) > count(current);
  // A test that still calls one of the same helpers keeps a check.
  const rest = prior.filter((was) => {
    const i = current.findIndex((now) => calls(now, helpers(was)));
    if (i >= 0) current.splice(i, 1);
    return i < 0;
  });
  // A deleted duplicate has its own finding. Assume that it was the strongest.
  const strongest = (a: Activity, b: Activity) => b.rank - a.rank;
  rest.sort(strongest).splice(0, Math.max(0, rest.length - current.length));
  current.sort(strongest);
  const losses = rest.flatMap((was, i): Loss[] => {
    const now = current[i]!;
    if (was.rank <= now.rank) return [];
    const { node, name } = was.steps.find((s) => s.rank === was.rank)!;
    if (was.rank < ranks.check) return [{ node, blocked: now.skipped[0] }];
    let blocked: Skipped | undefined;
    for (const { node, guard } of now.skipped)
      visit(node, (n) => {
        if (!blocked && ts.isIdentifier(n) && n.text === name) blocked = { node: n, guard };
      });
    const fn = ts.isIdentifier(node) && implementation(node);
    return [{ node, helper: name, asserts: !!fn && asserts(fn), blocked }];
  });
  return { losses, fewer: fewer && !losses.length };
}
