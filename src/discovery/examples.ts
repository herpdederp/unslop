import ts from "typescript";
import { canonical, type Tree } from "../core.js";
import { parseSource, resolveFrom, visit } from "../analysis/syntax.js";
import { accepts } from "./domains.js";
import type { Data, Loc, Receipt } from "./model.js";
import type { Target } from "./plans.js";
import { location, numberValue, unwrap } from "./syntax.js";

export type Example = { row: Data[]; loc: Loc; expected?: Data; conflict?: boolean };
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
function literal(n: ts.Expression, depth = 0, budget = { left: 220 }): Data | undefined {
  if (--budget.left < 0 || depth > 8 || n.end - n.pos > 3000) return;
  const x = unwrap(n);
  if (ts.isIdentifier(x)) {
    const init = binding(x);
    return init ? literal(init, depth + 1, budget) : undefined;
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
      if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)))
        return;
      const key = p.name.text;
      const v = literal(p.initializer, depth + 1, budget);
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
  if (!target.domain) return true;
  const params = target.domain.params;
  return (
    row.length <= params.length &&
    params.every((p, i) => (i < row.length ? accepts(p.shape, row[i]) : p.optional))
  );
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
export function collectInputs(tree: Tree, tests: Tree, targets: InputTarget[], limit: number) {
  const byFile = Map.groupBy(
    targets.filter((t) => t.public),
    (t) => t.loc.path,
  );
  for (const [path, text] of Object.entries(tests)) {
    const file = parseSource(path, text);
    const imports = new Map<string, InputTarget>();
    let mocked = false;
    for (const node of file.statements) {
      if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier) ||
        node.importClause?.isTypeOnly
      )
        continue;
      const names = node.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) continue;
      const spec = node.moduleSpecifier.text;
      const resolved = spec.startsWith("@/")
        ? resolveFrom(tree, "index.ts", "./src/" + spec.slice(2))
        : resolveFrom(tree, path, spec);
      const candidates = resolved && byFile.get(resolved);
      if (!candidates) continue;
      for (const symbol of names.elements) {
        if (symbol.isTypeOnly) continue;
        const target = candidates.find((t) => t.loc.name === (symbol.propertyName ?? symbol.name).text);
        if (target) imports.set(symbol.name.text, target);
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
      )
        imports.delete(n.name.text);
    });
    if (!imports.size) continue;
    const expectations = mocked ? undefined : independentExpectations(file, imports);
    visit(file, (n) => {
      if (
        !ts.isCallExpression(n) ||
        !ts.isIdentifier(n.expression) ||
        n.arguments.length > 6 ||
        n.end - n.pos > 4096
      )
        return;
      const target = imports.get(n.expression.text);
      if (!target || target.examples.size >= limit || !directTest(n)) return;
      const args = n.arguments.map((a) => literal(a));
      if (!args.every((x) => x !== undefined) || !admissible(target, args)) return;
      const key = canonical(args),
        prior = target.examples.get(key);
      if (key.length > 8192) return;
      const expected = expectations?.get(n);
      if (prior) {
        if (expected === undefined) return;
        if (prior.expected !== undefined && canonical(expected) !== canonical(prior.expected)) {
          prior.conflict = true;
          delete prior.expected;
        }
        if (!prior.conflict && prior.expected === undefined)
          Object.assign(prior, { expected, loc: location(n, target.loc.name) });
      } else target.examples.set(key, { row: args, loc: location(n, target.loc.name), expected });
    });
  }
}

export function collectExamples(
  tree: Tree,
  tests: Tree,
  targets: Target[],
  info: NonNullable<Receipt["scope"]["examples"]>,
  limit: number,
) {
  collectInputs(tree, tests, targets, limit);
  for (const target of targets) {
    info.inputs += target.examples.size;
    info.assertions += [...target.examples.values()].filter((x) => x.expected !== undefined).length;
    const seeds = [...target.examples.values()]
      .sort((a, b) => Number(b.expected !== undefined) - Number(a.expected !== undefined))
      .slice(0, Math.floor(limit / 2));
    const rows = new Map<string, Data[]>();
    for (const row of [...seeds.map((s) => s.row), ...target.rows]) {
      if (rows.size >= limit) break;
      rows.set(canonical(row), row);
    }
    target.rows = [...rows.values()];
  }
}
