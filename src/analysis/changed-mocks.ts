import ts from "typescript";
import type { Change } from "./evidence.js";
import { assertion } from "./assertions.js";
import { enabledRegistration } from "./execution.js";
import { tableExpression } from "./test-tables.js";
import {
  exportNames,
  frameworkName,
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  resolveFrom,
  syntaxKey,
  testName,
  testScope,
  visit,
} from "./syntax.js";

function definitions(path: string, source?: string) {
  const result = new Map<string, string | null>();
  for (const { name, node } of exportNames(parseSource(path, source ?? ""))) {
    // Compare individual bindings even when the author placed several
    // exports in a single declaration. Do not infer through re-exports.
    const definition = ts.isVariableStatement(node)
      ? node.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name)
      : ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isExportAssignment(node)
        ? node
        : undefined;
    if (definition) result.set(name, result.has(name) ? null : syntaxKey(definition));
  }
  return result;
}

function importedSymbol(callee: ts.Expression) {
  const namespace = ts.isPropertyAccessExpression(callee) ? callee : undefined;
  const id = namespace?.expression ?? callee;
  if (!ts.isIdentifier(id)) return;
  const binding = lexicalBinding(id);
  if (!binding) return;
  const spec = ts.isImportSpecifier(binding) && !binding.isTypeOnly ? binding : undefined;
  const clause = namespace
    ? ts.isNamespaceImport(binding) && binding.parent
    : spec
      ? spec.parent.parent
      : ts.isImportClause(binding) && binding;
  if (!clause || clause.isTypeOnly || !ts.isStringLiteralLike(clause.parent.moduleSpecifier)) return;
  return {
    module: clause.parent.moduleSpecifier.text,
    name: namespace?.name.text ?? (spec?.propertyName ?? spec?.name)?.text ?? "default",
  };
}

// Follow a direct result or one immutable binding, never an argument,
// dependency inside the invocation, or the expected side of an assertion.
function subject(expr: ts.Expression) {
  let value = tableExpression(expr);
  if (ts.isIdentifier(value)) {
    const def = lexicalBinding(value);
    if (
      !def ||
      !ts.isVariableDeclaration(def) ||
      !ts.isVariableDeclarationList(def.parent) ||
      !(def.parent.flags & ts.NodeFlags.Const) ||
      !def.initializer ||
      def.end > value.pos
    )
      return;
    value = tableExpression(def.initializer);
  }
  if (ts.isAwaitExpression(value)) value = tableExpression(value.expression);
  if (!ts.isCallExpression(value)) return;
  const ref = importedSymbol(value.expression);
  return ref && { ...ref, call: value };
}

function checkedImports(file: ts.SourceFile) {
  const results: { module: string; name: string; scope: string; line: number; call: ts.CallExpression }[] =
    [];
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const actual = assertion(node)?.expression;
    const ref = actual && subject(actual);
    if (!ref) return;
    const owner = ts.findAncestor(node, (p) => ts.isCallExpression(p) && testName(p)?.group === false);
    if (!owner || !ts.isCallExpression(owner) || !enabledRegistration(owner)) return;
    results.push({
      ...ref,
      scope: testScope(owner),
      line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    });
  });
  return results;
}

const replacing = /^mock(?:ReturnValue|ResolvedValue|RejectedValue|Implementation)(?:Once)?$/;
const runner = (n: ts.Expression) => ts.isIdentifier(n) && /^(vi|jest|rs|rstest)$/.test(frameworkName(n));
// A wrapper can count calls and still execute the real export. Leave
// forwarded implementations for review, including wrapped async calls.
function substitute(fn: ts.Expression | ts.MethodDeclaration | undefined, name: string) {
  if (
    !fn ||
    !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn)) ||
    !fn.body
  )
    return false;
  let forwards = false;
  visit(fn.body, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = tableExpression(node.expression);
    if (
      (ts.isPropertyAccessExpression(callee) && callee.name.text === name) ||
      (ts.isIdentifier(callee) && callee.text === name)
    )
      forwards = true;
  });
  return !forwards;
}

function overrides(factory: ts.Expression | undefined, name: string) {
  if (!factory) return true; // vi.mock("...") automocks the entire module
  if (!ts.isArrowFunction(factory) && !ts.isFunctionExpression(factory)) return false;
  const last = ts.isBlock(factory.body) ? factory.body.statements.at(-1) : undefined;
  const expression = ts.isBlock(factory.body)
    ? last && ts.isReturnStatement(last) && last.expression
    : factory.body;
  const obj = expression && tableExpression(expression);
  if (!obj || !ts.isObjectLiteralExpression(obj)) return false;
  // A later spread may restore the real export. Do not guess at forwarded
  // values such as "price: actual.price" or shorthand properties.
  for (let i = obj.properties.length - 1; i >= 0; i--) {
    const prop = obj.properties[i]!;
    if (!prop.name || ts.isComputedPropertyName(prop.name)) return false;
    if (!(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) || prop.name.text !== name)
      continue;
    if (ts.isMethodDeclaration(prop)) return substitute(prop, name);
    if (!ts.isPropertyAssignment(prop)) return false;
    let value = tableExpression(prop.initializer);
    while (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      replacing.test(value.expression.name.text)
    ) {
      if (
        value.expression.name.text.startsWith("mockImplementation") &&
        !substitute(value.arguments[0], name)
      )
        return false;
      value = value.expression.expression;
    }
    return (
      substitute(value, name) ||
      (ts.isCallExpression(value) &&
        ts.isPropertyAccessExpression(value.expression) &&
        value.expression.name.text === "fn" &&
        runner(value.expression.expression) &&
        (!value.arguments.length || substitute(value.arguments[0], name)))
    );
  }
  return false;
}

// A spy can delegate to the real implementation. Require an explicit
// replacement and a result computed in the immediately following statement
// in the same test, so a later restore cannot turn a real call into a hit.
function replacement(mock: ts.CallExpression) {
  const m = mock.expression;
  if (!ts.isPropertyAccessExpression(m) || !ts.isExpressionStatement(mock.parent)) return;
  if (m.name.text === "mock" && runner(m.expression) && ts.isSourceFile(mock.parent.parent)) {
    const arg = mock.arguments[0];
    const file =
      arg && ts.isCallExpression(arg) && arg.expression.kind === ts.SyntaxKind.ImportKeyword
        ? arg.arguments[0]
        : arg;
    if (file && ts.isStringLiteralLike(file))
      return { module: file.text, applies: (name: string) => overrides(mock.arguments[1], name) };
  }
  const spy = m.expression;
  const block = mock.parent.parent;
  if (
    !replacing.test(m.name.text) ||
    !ts.isCallExpression(spy) ||
    !ts.isPropertyAccessExpression(spy.expression) ||
    spy.expression.name.text !== "spyOn" ||
    !runner(spy.expression.expression) ||
    !ts.isBlock(block)
  )
    return;
  const [namespace, key] = spy.arguments;
  const decl = namespace && ts.isIdentifier(namespace) && lexicalBinding(namespace);
  if (
    !decl ||
    !ts.isNamespaceImport(decl) ||
    decl.parent.isTypeOnly ||
    !key ||
    !ts.isStringLiteralLike(key)
  )
    return;
  const module = decl.parent.parent.moduleSpecifier;
  if (m.name.text.startsWith("mockImplementation") && !substitute(mock.arguments[0], key.text)) return;
  const next = block.statements[block.statements.indexOf(mock.parent) + 1];
  if (!ts.isStringLiteralLike(module) || !next) return;
  return {
    module: module.text,
    applies: (name: string, call: ts.CallExpression) =>
      name === key.text && ts.findAncestor(call, ts.isStatement) === next,
  };
}

export function changedMocks(changes: Change[]) {
  const modules = changes.filter(
    (c) => isSource(c.path) && !isTest(c.path) && c.after !== undefined && c.after !== c.before,
  );
  if (!modules.length) return;
  const tree = Object.fromEntries(modules.map((c) => [c.path, c.after!]));
  const files = new Map(modules.map((c) => [c.path, c]));
  const touched = new Map<string, Set<string>>();
  const checked = new WeakMap<ts.SourceFile, ReturnType<typeof checkedImports>>();
  return (mock: ts.CallExpression) => {
    const file = mock.getSourceFile();
    const change = isTest(file.fileName) && replacement(mock);
    if (!change) return;
    const path = resolveFrom(tree, file.fileName, change.module);
    if (!path) return;
    let names = touched.get(path);
    if (!names) {
      const change = files.get(path)!;
      const old = definitions(path, change.before),
        next = definitions(path, change.after);
      names = new Set(
        [...next].filter(([name, key]) => key && old.get(name) !== key).map(([name]) => name),
      );
      touched.set(path, names);
    }
    let uses = checked.get(file);
    if (!uses) checked.set(file, (uses = checkedImports(file)));
    const use = uses.find(
      (u) =>
        names.has(u.name) &&
        resolveFrom(tree, file.fileName, u.module) === path &&
        change.applies(u.name, u.call),
    );
    if (use) return { ...use, path };
    return;
  };
}
