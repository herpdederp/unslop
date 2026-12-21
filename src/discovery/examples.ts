import ts from "typescript";
import { canonical, type Tree } from "../core.js";
import { parseSource, resolveFrom, visit } from "../analysis/syntax.js";
import { allows } from "./domains.js";
import type { Data, Loc } from "./model.js";
import type { Resolve } from "./workspace.js";
import type { Target } from "./plans.js";
import { location, numberValue, unwrap } from "./syntax.js";

export type Example = {
  row: Data[];
  loc: Loc;
  expected?: Data;
  conflict?: boolean;
  origin?: "test" | "fixture" | "call" | "default" | "documentation" | "schema";
};
function binding(id: ts.Identifier): ts.Expression | undefined {
  for (let n: ts.Node | undefined = id.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters.some((p) => p.name.getText() === id.text)) return;
    if (!ts.isSourceFile(n) && !ts.isBlock(n)) continue;
    for (const s of n.statements)
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === id.text)
            return d.end < id.pos && s.declarationList.flags & ts.NodeFlags.Const
              ? d.initializer
              : undefined;
        }
  }
  return undefined;
}
type Budget = { left: number; objects: Set<ts.Node> };
export function literal(
  n: ts.Expression,
  depth = 0,
  budget: Budget = { left: 220, objects: new Set() },
): Data | undefined {
  if (--budget.left < 0 || depth > 8 || n.end - n.pos > 3000) return;
  const x = unwrap(n);
  if (ts.isIdentifier(x)) {
    const init = binding(x);
    return init ? literal(init, depth + 1, budget) : undefined;
  }
  // JSON cannot encode shared identity. Refuse a second use of the same
  // literal node, while allowing separate literals with identical contents.
  if (ts.isArrayLiteralExpression(x) || ts.isObjectLiteralExpression(x)) {
    if (budget.objects.has(x)) return;
    budget.objects.add(x);
  }
  if (ts.isStringLiteralLike(x)) return x.text.length <= 256 ? x.text : undefined;
  if (x.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (x.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (x.kind === ts.SyntaxKind.NullKeyword) return null;
  const number = numberValue(x);
  if (number !== undefined && Number.isFinite(number) && !Object.is(number, -0)) return number;
  if (ts.isArrayLiteralExpression(x) && x.elements.length <= 32) {
    const items = x.elements.map((v) => literal(v, depth + 1, budget));
    if (items.every((v) => v !== undefined)) return items;
  }
  if (ts.isObjectLiteralExpression(x) && x.properties.length <= 32) {
    const values = new Map<string, Data>();
    for (const p of x.properties) {
      if (ts.isSpreadAssignment(p)) {
        const src = literal(p.expression, depth + 1, budget);
        if (!src || typeof src !== "object" || Array.isArray(src)) return;
        for (const [k, v] of Object.entries(src)) values.set(k, v);
        continue;
      }
      if (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) return;
      if (!(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name))) return;
      const key = p.name.text;
      const v = literal(ts.isPropertyAssignment(p) ? p.initializer : p.name, depth + 1, budget);
      if (v === undefined || ["__proto__", "constructor", "prototype"].includes(key)) return;
      values.set(key, v);
    }
    return Object.fromEntries(values);
  }
  return undefined;
}
function assertionValue(assertion: ts.Expression) {
  if (!ts.isCallExpression(assertion) || !ts.isPropertyAccessExpression(assertion.expression)) return;
  const access = assertion.expression,
    expect = access.expression;
  if (
    !ts.isCallExpression(expect) ||
    expect.arguments.length !== 1 ||
    !ts.isIdentifier(expect.expression) ||
    expect.expression.text !== "expect"
  )
    return;
  const call = expect.arguments[0]!;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return;
  const name = call.expression.text;
  if (access.name.text === "toBeNull" && !assertion.arguments.length) return { call, name, value: null };
  if (assertion.arguments.length === 1 && ["toEqual", "toStrictEqual", "toBe"].includes(access.name.text)) {
    const value = literal(assertion.arguments[0]!);
    if (value === undefined || (access.name.text === "toBe" && value && typeof value === "object")) return;
    return { call, name, value };
  }
  return;
}
export type InputTarget = Pick<Target, "loc" | "public" | "examples"> &
  Partial<Pick<Target, "domain" | "slice">>;

function declaration(n: ts.Node) {
  if (ts.isFunctionDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n))
    return true;
  return (
    ts.isVariableStatement(n) &&
    !!(n.declarationList.flags & ts.NodeFlags.Const) &&
    n.declarationList.declarations.every(
      ({ name, initializer }) =>
        ts.isIdentifier(name) &&
        initializer &&
        (ts.isArrowFunction(initializer) ||
          ts.isFunctionExpression(initializer) ||
          literal(initializer) !== undefined),
    )
  );
}

// A test's arguments remain useful even when the expected result depends on
// setup. Only carry expectations from a direct, self-contained assertion prefix.
function independentExpectations(file: ts.SourceFile, imports: Map<string, InputTarget>) {
  const expected = new Map<ts.CallExpression, Data>();
  function assertions(body: ts.ConciseBody) {
    for (const node of ts.isBlock(body) ? body.statements : [body]) {
      if (declaration(node)) continue;
      const expr = ts.isExpressionStatement(node) || ts.isReturnStatement(node) ? node.expression : node;
      if (!expr || !ts.isExpression(expr)) break;
      const assertion = assertionValue(unwrap(expr));
      if (!assertion) break;
      const { call, name, value } = assertion;
      const target = imports.get(name);
      if (!target || !call.arguments.every((a) => literal(a) !== undefined)) break;
      expected.set(call, value);
      // A preceding call can establish state for the next assertion.
      if (target.slice?.mutable || ts.isReturnStatement(node)) break;
    }
  }
  function suite(body: ts.SourceFile | ts.ConciseBody) {
    const calls: ts.CallExpression[] = [];
    for (const node of ts.isSourceFile(body) || ts.isBlock(body) ? body.statements : [body]) {
      if (declaration(node) || ts.isEmptyStatement(node) || ts.isThrowStatement(node)) continue;
      if (ts.isImportDeclaration(node) && node.importClause) continue;
      const expr = ts.isExpressionStatement(node) ? node.expression : node;
      if (ts.isStringLiteral(expr)) continue;
      // Hooks can be registered after a test declaration. Inspect the entire
      // enclosing suite before accepting any assertion, including nested tests.
      if (!ts.isCallExpression(expr) || !/^(?:it|test|describe)\b/.test(expr.expression.getText())) return;
      calls.push(expr);
    }
    for (const call of calls) {
      const fn = call.arguments[1];
      if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters.length) continue;
      const name = call.expression.getText();
      if (name === "describe") suite(fn.body);
      else if (name === "it" || name === "test") assertions(fn.body);
    }
  }
  suite(file);
  return expected;
}
function admissible(target: InputTarget, row: Data[]) {
  return !target.domain || allows(target.domain, row);
}
function directTest(node: ts.CallExpression) {
  let found = false;
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isCallExpression(n)) {
      const name = n.expression.getText();
      if (/^(?:test|it|describe)\.(?:skip|todo|fails|skipIf|only|each)\b/.test(name)) return false;
      if (name === "test" || name === "it") found = true;
    }
  }
  return found;
}
// Use literal arguments, never evaluate a test module. These are examples,
// not a claim that the suite passes. A peer expectation can raise priority
// only if its own extracted implementation produces that value twice.
function fixtureValue(path: string, text: string, name: string) {
  const data = path.endsWith(".json");
  const source = parseSource(data ? "fixture.ts" : path, data ? "export default (" + text + ")" : text);
  for (const s of source.statements) {
    if (ts.isExportAssignment(s) && name === "default") return literal(s.expression);
    if (
      ts.isVariableStatement(s) &&
      s.declarationList.flags & ts.NodeFlags.Const &&
      s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return literal(d.initializer);
  }
  return;
}
export type InputContext = {
  resolve: Resolve;
  fixtures: Tree;
  exported?: (path: string, name: string) => InputTarget | undefined;
};
export function collectInputs(
  tree: Tree,
  tests: Tree,
  targets: InputTarget[],
  limit: number,
  context?: InputContext,
) {
  const byFile = Map.groupBy(
    targets.filter((t) => t.public),
    (t) => t.loc.path,
  );
  for (const [path, text] of Object.entries(tests)) {
    const file = parseSource(path, text);
    const imports = new Map<string, InputTarget>();
    const fixtures = new Map<string, Data>();
    // Environment directives are setup even when the file has no hooks.
    let mocked = /@(?:vitest|jest)-environment\b/.test(text);
    for (const node of file.statements) {
      if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier) ||
        node.importClause?.isTypeOnly
      )
        continue;
      const names = node.importClause?.namedBindings;
      const spec = node.moduleSpecifier.text;
      const resolved = context
        ? context.resolve(path, spec)
        : spec.startsWith("@/")
          ? resolveFrom(tree, "index.ts", "./src/" + spec.slice(2))
          : resolveFrom(tree, path, spec);
      const candidates = resolved && byFile.get(resolved);
      const fixture = context && resolveFrom(context.fixtures, path, spec);
      if (!candidates && !fixture && !(resolved && context?.exported)) continue;
      const aliases =
        names && ts.isNamedImports(names)
          ? names.elements
              .filter((s) => !s.isTypeOnly)
              .map((s) => [s.name.text, (s.propertyName ?? s.name).text] as const)
          : [];
      if (node.importClause?.name) aliases.push([node.importClause.name.text, "default"]);
      for (const [local, name] of aliases) {
        const target =
          (candidates && candidates.find((t) => t.loc.name === name)) ||
          (resolved && context?.exported?.(resolved, name));
        if (target) imports.set(local, target);
        if (fixture && context) {
          const val = fixtureValue(fixture, context.fixtures[fixture]!, name);
          if (val !== undefined) fixtures.set(local, val);
        }
      }
    }
    if (!imports.size) continue;
    // A shadowed import cannot safely establish a link. Skip ambiguous files.
    visit(file, (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        /^(?:vi|jest)\.(?:mock|doMock|spyOn|stubGlobal|useFakeTimers|setSystemTime)$/.test(
          n.expression.getText(),
        )
      )
        mocked = true;
      if (
        (ts.isVariableDeclaration(n) ||
          ts.isFunctionDeclaration(n) ||
          ts.isParameter(n) ||
          ts.isBindingElement(n)) &&
        n.name &&
        ts.isIdentifier(n.name)
      ) {
        imports.delete(n.name.text);
        fixtures.delete(n.name.text);
      }
    });
    if (!imports.size) continue;
    const expectations = mocked ? undefined : independentExpectations(file, imports);
    visit(file, (n) => {
      if (
        !ts.isCallExpression(n) ||
        !ts.isIdentifier(n.expression) ||
        n.arguments.length > 8 ||
        n.end - n.pos > 4096
      )
        return;
      const target = imports.get(n.expression.text);
      if (!target || target.examples.size >= limit || !directTest(n)) return;
      let fromFixture = false;
      const objects = new Set<ts.Node>();
      const imported = new Set<Data>();
      const args = n.arguments.map((a) => {
        if (ts.isIdentifier(a) && fixtures.has(a.text)) {
          fromFixture = true;
          const value = fixtures.get(a.text)!;
          if (value && typeof value === "object" && imported.has(value)) return;
          imported.add(value);
          return value;
        }
        return literal(a, 0, { left: 220, objects });
      });
      if (!args.every((x) => x !== undefined) || !admissible(target, args)) return;
      const key = JSON.stringify(args),
        prior = target.examples.get(key);
      if (key.length > 8192) return;
      const expected = fromFixture ? undefined : expectations?.get(n);
      if (prior) {
        if (expected === undefined) return;
        if (prior.expected !== undefined && canonical(expected) !== canonical(prior.expected)) {
          prior.conflict = true;
          delete prior.expected;
        }
        if (!prior.conflict && prior.expected === undefined)
          Object.assign(prior, { expected, loc: location(n, target.loc.name) });
      } else
        target.examples.set(key, {
          row: args,
          loc: location(n, target.loc.name),
          expected,
          origin: fromFixture ? "fixture" : "test",
        });
    });
  }
}

export function seedRows(target: Target, limit: number) {
  const seeds = [...target.examples.values()]
    .sort((a, b) => Number(b.expected !== undefined) - Number(a.expected !== undefined))
    .slice(0, target.domain.literalOnly ? limit : Math.floor(limit / 2));
  const rows = new Map<string, Data[]>();
  for (const s of seeds) rows.set(JSON.stringify(s.row), s.row);
  for (const row of target.rows) {
    if (rows.size >= limit) break;
    rows.set(JSON.stringify(row), row);
  }
  target.rows = [...rows.values()];
}
