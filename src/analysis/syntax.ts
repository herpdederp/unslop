import ts from "typescript";
import { posix } from "node:path";
import { distinct, matches, unique, type Tree } from "../core.js";
import type { RiskMap } from "../policy.js";

export const isSource = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);
export function productionSource(path: string) {
  return !(
    !isSource(path) ||
    isTest(path) ||
    /(?:^|\/)(?:__mocks__|__fixtures__|__snapshots__|fixtures?|mocks?|e2e|examples?|docs|scripts|tools|benchmarks?|testing|test[-_]?utils|test[-_]?helpers|\.github|\.storybook)\//i.test(
      path,
    ) ||
    /(?:^|[./_-])(?:d|config|setup|setupTests|testSetup|stories|bench|spec|fixtures?|mocks?|testing|e2e|test[-_]?utils|test[-_]?helpers|test[-_]?support)\.[cm]?[jt]sx?$/i.test(
      path,
    )
  );
}
export const isTest = (path: string) =>
  isSource(path) && /(?:^|\/)(?:__tests__|tests?|specs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path);
export const parseSource = (path: string, text: string) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
export function visit(node: ts.Node, fn: (n: ts.Node) => void) {
  fn(node);
  node.forEachChild((child) => visit(child, fn));
}
export function has(node: ts.Node, kind: ts.SyntaxKind) {
  return ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === kind);
}
export const exported = (node: ts.Node) => has(node, ts.SyntaxKind.ExportKeyword);
export function identifiers(n: ts.BindingName): string[] {
  if (ts.isIdentifier(n)) return [n.text];
  return n.elements.flatMap((part) => (ts.isOmittedExpression(part) ? [] : identifiers(part.name)));
}
export function imported(file: ts.SourceFile) {
  const targets: string[] = [];
  let dynamic = false;
  visit(file, (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    )
      targets.push(node.moduleSpecifier.text);
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(file) === "require")
    ) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) targets.push(arg.text);
      else dynamic = true;
    }
  });
  return { targets: unique(targets), dynamic };
}
export function resolveFrom(tree: Tree, path: string, specifier: string) {
  if (!specifier.startsWith(".")) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(path), specifier));
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  return [
    base,
    ...[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"].flatMap((ext) => [
      stem + ext,
      stem + "/index" + ext,
    ]),
  ].find((p) => Object.hasOwn(tree, p));
}
export function exportNames(file: ts.SourceFile) {
  const symbols: { name: string; node: ts.Node }[] = [];
  for (const statement of file.statements) {
    const add = (name: string) => symbols.push({ name, node: statement });
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      if (!clause) add("* from " + statement.moduleSpecifier?.getText(file));
      else if (ts.isNamespaceExport(clause)) add(clause.name.text);
      else for (const element of clause.elements) add(element.name.text);
    } else if (ts.isExportAssignment(statement) || has(statement, ts.SyntaxKind.DefaultKeyword))
      add("default");
    else if (exported(statement)) {
      if (ts.isVariableStatement(statement))
        for (const d of statement.declarationList.declarations) identifiers(d.name).forEach(add);
      else if (
        ts.isClassDeclaration(statement) ||
        ts.isFunctionDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)
      ) {
        const name = statement.name;
        if (name) add(name.getText(file));
      }
    }
  }
  return symbols;
}
export function symbolIndex(tree: Tree) {
  return Object.keys(tree)
    .filter((p) => isSource(p) && !isTest(p))
    .sort()
    .flatMap((path) => {
      const file = parseSource(path, tree[path]!);
      return exportNames(file).map(({ name, node }) => {
        const summary = ts
          .getJSDocCommentsAndTags(node)
          .map((d) =>
            d
              .getText(file)
              .replace(/(^\/\*\*|\*\/$|\s*\n\s*\*)/g, " ")
              .trim(),
          )
          .join(" ");
        const signature = node.getText(file).split(/[\n{]/, 1)[0]!;
        return {
          name,
          path,
          line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
          purpose: (summary || signature.trim()).slice(0, 240),
        };
      });
    });
}
// Index lexical value bindings once per tree. A shadowed import must not
// regain its framework meaning just because the local has the same spelling.
const bindings = new WeakMap<ts.SourceFile, Map<ts.Node, Map<string, ts.Node>>>();
function indexBindings(file: ts.SourceFile) {
  const scopes = new Map<ts.Node, Map<string, ts.Node>>();
  function bind(scope: ts.Node, name: ts.BindingName, declaration: ts.Node) {
    if (!ts.isIdentifier(name)) {
      for (const part of name.elements) if (!ts.isOmittedExpression(part)) bind(scope, part.name, part);
      return;
    }
    let names = scopes.get(scope);
    if (!names) scopes.set(scope, (names = new Map()));
    names.set(name.text, declaration);
  }
  visit(file, (n) => {
    if (ts.isImportClause(n)) {
      if (n.name) bind(file, n.name, n);
      const group = n.namedBindings;
      if (group && ts.isNamespaceImport(group)) bind(file, group.name, group);
      else if (group) for (const item of group.elements) bind(file, item.name, item);
    } else if (ts.isImportEqualsDeclaration(n)) bind(n.parent, n.name, n);
    else if (ts.isParameter(n)) bind(n.parent, n.name, n);
    else if (ts.isVariableDeclaration(n)) {
      const list = n.parent;
      const block = ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.BlockScoped;
      const scope = ts.isCatchClause(list)
        ? list
        : ts.findAncestor(
            list,
            (p) =>
              ts.isSourceFile(p) ||
              ts.isFunctionLike(p) ||
              ts.isModuleBlock(p) ||
              (!!block &&
                (ts.isBlock(p) ||
                  ts.isCaseBlock(p) ||
                  ts.isForStatement(p) ||
                  ts.isForOfStatement(p) ||
                  ts.isForInStatement(p))),
          );
      if (scope) bind(scope, n.name, n);
    } else if (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isEnumDeclaration(n)) {
      if (n.name) bind(n.parent, n.name, n);
    } else if ((ts.isFunctionExpression(n) || ts.isClassExpression(n)) && n.name) bind(n, n.name, n);
  });
  bindings.set(file, scopes);
  return scopes;
}
export function lexicalBinding(id: ts.Identifier, from: ts.Node = id.parent) {
  const file = id.getSourceFile();
  const scopes = bindings.get(file) ?? indexBindings(file);
  for (let scope: ts.Node | undefined = from; scope; scope = scope.parent) {
    const declaration = scopes.get(scope)?.get(id.text);
    if (declaration) return declaration;
  }
  return;
}
function frameworkExport(module: string, name: string) {
  if (module === "fast-check") {
    if (name === "assert") return "fast-check.assert";
    if (name === "*" || name === "default") return "fast-check";
  }
  if (/^(?:node:)?assert(?:\/strict)?$/.test(module)) return "assert";
  if ((module === "node:test" || module === "@playwright/test") && name === "default") return "test";
  if (
    /^(?:vitest|vite-plus\/test|bun:test|mocha|@jest\/globals|node:test|@playwright\/test|@rstest\/core|chai)$/.test(
      module,
    )
  )
    return name;
  return "";
}

// Projects often extend a runner in their own fixtures module. That module is
// usually outside the diff, so infer the binding from its use in a test file.
// Require a registration with a callback before trusting names from a module.
// A package that merely exports "test" does not establish a runner. Only follow
// relative paths, subpath imports and the conventional source aliases.
const localModule = /^(?:\.{1,2}(?:\/|$)|#|[@~]\/)/;
const runnerNames = /^(?:[fx]?(?:test|it|describe)|suite|(?:before|after)(?:Each|All)?)$/;
const registers = /^(?:[fx]?(?:test|it|describe)|suite)$/;
type Imported = ts.ImportSpecifier | ts.ImportClause;
function importedFrom(decl: ts.Node | undefined): decl is Imported {
  return !!decl && (ts.isImportSpecifier(decl) || ts.isImportClause(decl));
}
function importSource(decl: Imported) {
  const clause = ts.isImportSpecifier(decl) ? decl.parent.parent : decl;
  const module = clause.parent.moduleSpecifier;
  if (clause.isTypeOnly || (ts.isImportSpecifier(decl) && decl.isTypeOnly) || !ts.isStringLiteral(module))
    return;
  const name = ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : "default";
  // A default export has no name of its own. Use the conventional local one.
  return { module: module.text, name: name === "default" ? (decl.name?.text ?? "") : name, exported: name };
}
// A spec can extend the runner it imports: const test = base.extend({...}).
// Restrict the lookup to one hop and a constant binding.
function extendedRunner(decl: ts.Node | undefined) {
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const)
  )
    return;
  const init = decl.initializer;
  if (
    init &&
    ts.isCallExpression(init) &&
    ts.isPropertyAccessExpression(init.expression) &&
    init.expression.name.text === "extend" &&
    ts.isIdentifier(init.expression.expression)
  )
    return init.expression.expression;
  return;
}
function runnerImport(root: ts.Identifier) {
  const decl = lexicalBinding(root);
  const base = extendedRunner(decl);
  const source = base ? lexicalBinding(base) : decl;
  return importedFrom(source) ? source : undefined;
}
const inferredRunners = new WeakMap<ts.SourceFile, { modules: Set<string>; checks: Set<ts.Node> }>();
// The registration sits outside its builder, including test.each`...`(...).
function runnerRoot(call: ts.CallExpression) {
  let root = call.expression;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isCallExpression(root) ||
    ts.isTaggedTemplateExpression(root)
  )
    root = ts.isTaggedTemplateExpression(root) ? root.tag : root.expression;
  return ts.isIdentifier(root) ? root : undefined;
}

function inferred(file: ts.SourceFile) {
  let found = inferredRunners.get(file);
  if (found) return found;
  found = { modules: new Set(), checks: new Set() };
  inferredRunners.set(file, found);
  if (!isTest(file.fileName)) return found;
  const { modules, checks } = found;
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const root = runnerRoot(node);
    if (!root) return;
    const decl = runnerImport(root);
    const source = decl && importSource(decl);
    if (!source || !localModule.test(source.module)) return;
    const callback = node.arguments
      .slice(1)
      .some((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
    if (registers.test(source.name) && callback && ts.isExpressionStatement(node.parent))
      modules.add(source.module);
    // expect(value).matcher() can come from a different module than test().
    if (
      source.name === "expect" &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isCallExpression(leftmostCall(node.expression.expression))
    )
      checks.add(decl);
  });
  return found;
}
function leftmostCall(node: ts.Expression): ts.Expression {
  while (ts.isPropertyAccessExpression(node)) node = node.expression;
  return node;
}
function inferredName(decl: Imported) {
  const source = importSource(decl);
  if (!source) return "";
  const { modules, checks } = inferred(decl.getSourceFile());
  if (checks.has(decl) || (runnerNames.test(source.name) && modules.has(source.module))) return source.name;
  return "";
}

// Count both the scope and the individual check. Two assertions in one
// test can exchange runners without changing the number of calls to either.
function runnerUse(call: ts.CallExpression, root: ts.Identifier) {
  let use: ts.Expression = call;
  while (
    (ts.isPropertyAccessExpression(use.parent) || ts.isCallExpression(use.parent)) &&
    use.parent.expression === use
  )
    use = use.parent;
  return syntaxKey(use, root);
}

export function replacedRunners(before: ts.SourceFile, after: ts.SourceFile) {
  if (!isTest(after.fileName)) return [];
  const { modules, checks } = inferred(after);
  if (!modules.size && !checks.size) return [];
  type Local = { name: string; module: string; node: Imported; role: string; scope: string; count: number };
  function sources(file: ts.SourceFile) {
    const known = new Map<string, { from: string; count: number }>();
    const local = new Map<string, Local>();
    visit(file, (call) => {
      if (!ts.isCallExpression(call)) return;
      const root = runnerRoot(call);
      if (!root) return;
      const name = frameworkName(root);
      const registration = registers.test(name) ? testName(call) : undefined;
      if (!registration && !(name === "expect" && ts.isIdentifier(leftmostCall(call.expression)))) return;
      const role = !registration ? "expect" : registration.group ? "suite" : "test";
      const title = testScope(call);
      const scopes = [JSON.stringify([role, title]), JSON.stringify([role, title, runnerUse(call, root)])];
      const decl = runnerImport(root);
      const source = decl && importSource(decl);
      if (source && localModule.test(source.module)) {
        for (const scope of scopes) {
          const id = JSON.stringify([scope, source.module, name]);
          local.set(id, {
            name,
            module: source.module,
            node: decl,
            role,
            scope,
            count: (local.get(id)?.count ?? 0) + 1,
          });
        }
        return;
      }
      // frameworkName also resolves known CommonJS imports and globals.
      const module = source?.module ?? testFramework(call);
      if (module && localModule.test(module)) return;
      const from = module
        ? JSON.stringify(module)
        : lexicalBinding(root)
          ? "a known runner"
          : "the global runner";
      for (const key of [...scopes, role])
        known.set(key, { from, count: (known.get(key)?.count ?? 0) + 1 });
    });
    return { known, local };
  }
  const next = sources(after);
  if (!next.local.size) return [];
  const prior = sources(before);
  const reported = new Set<Imported>();
  return [...next.local].flatMap(([id, { name, module, node, role, scope, count }]) => {
    if ((prior.local.get(id)?.count ?? 0) >= count || reported.has(node)) return [];
    const old = prior.known.get(scope);
    const from =
      old && old.count > (next.known.get(scope)?.count ?? 0)
        ? old.from
        : !next.known.has(role) && prior.known.get(role)?.from;
    if (!from) return [];
    reported.add(node);
    return [{ name, from, module, node }];
  });
}
export function frameworkName(id: ts.Identifier): string {
  const decl = lexicalBinding(id);
  if (!decl) return id.text; // Framework globals.
  if (ts.isImportSpecifier(decl) || ts.isImportClause(decl) || ts.isNamespaceImport(decl)) {
    const clause = ts.isImportSpecifier(decl)
      ? decl.parent.parent
      : ts.isImportClause(decl)
        ? decl
        : decl.parent;
    const module = clause.parent.moduleSpecifier;
    if (
      clause.isTypeOnly ||
      (ts.isImportSpecifier(decl) && decl.isTypeOnly) ||
      !ts.isStringLiteralLike(module)
    )
      return "";
    const name = ts.isImportSpecifier(decl)
      ? (decl.propertyName ?? decl.name).text
      : ts.isNamespaceImport(decl)
        ? "*"
        : "default";
    return frameworkExport(module.text, name) || (ts.isNamespaceImport(decl) ? "" : inferredName(decl));
  }
  // Preserve direct CommonJS bindings when excluding shadowed globals.
  const declaration = ts.isBindingElement(decl) ? decl.parent.parent : decl;
  if (ts.isVariableDeclaration(declaration)) {
    const init = declaration.initializer;
    // A fixture created directly from an imported runner is itself a test
    // registration.
    const base = decl === declaration ? extendedRunner(decl) : undefined;
    if (base) {
      const source = lexicalBinding(base);
      if (source && ts.isImportSpecifier(source)) {
        const name = frameworkName(base);
        if (name === "it" || name === "test") return name;
      }
    }
    if (
      init &&
      ts.isCallExpression(init) &&
      ts.isIdentifier(init.expression) &&
      init.expression.text === "require" &&
      !lexicalBinding(init.expression) &&
      init.arguments.length === 1
    ) {
      const module = init.arguments[0]!;
      if (ts.isStringLiteralLike(module))
        return frameworkExport(
          module.text,
          ts.isBindingElement(decl) ? (decl.propertyName ?? decl.name).getText() : "default",
        );
    }
  }
  if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent)) {
    const field = (decl.propertyName ?? decl.name).getText();
    const param = decl.parent.parent;
    if ((field === "expect" || field === "assert") && ts.isParameter(param) && testContext(param))
      return field;
  }
  return "";
}
// .each passes row data only. .for passes a single row followed by a context.
export function testContext(param: ts.ParameterDeclaration) {
  const callback = param.parent;
  const call = callback.parent;
  if (
    (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) ||
    !ts.isCallExpression(call) ||
    call.arguments.indexOf(callback) < 1 ||
    param.dotDotDotToken
  )
    return;
  const test = testName(call);
  if (!test || test.group || test.table === "each") return;
  return callback.parameters[test.table === "for" ? 1 : 0] === param ? call : undefined;
}
export function contextOwner(id: ts.Identifier) {
  const decl = lexicalBinding(id);
  return decl && ts.isParameter(decl) ? testContext(decl) : undefined;
}
// Framework-specific overloads need the actual runner. A global named
// "test", a type import or a shadowing local cannot establish the framework.
export function testFramework(call: ts.CallExpression) {
  const root = runnerRoot(call);
  if (!root || !["test", "it"].includes(frameworkName(root))) return;
  let decl = lexicalBinding(root);
  if (decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isCallExpression(decl.initializer)) {
    const accessor = decl.initializer.expression;
    if (
      ts.isPropertyAccessExpression(accessor) &&
      accessor.name.text === "extend" &&
      ts.isIdentifier(accessor.expression)
    ) {
      decl = lexicalBinding(accessor.expression);
    }
  }
  if (decl && (ts.isImportSpecifier(decl) || ts.isImportClause(decl))) {
    const source = (ts.isImportSpecifier(decl) ? decl.parent.parent : decl).parent.moduleSpecifier;
    if (ts.isStringLiteralLike(source)) return source.text;
  }
  if (decl && ts.isBindingElement(decl)) {
    const variable = decl.parent.parent;
    if (
      ts.isVariableDeclaration(variable) &&
      variable.initializer &&
      ts.isCallExpression(variable.initializer)
    ) {
      const source = variable.initializer.arguments[0];
      if (source && ts.isStringLiteralLike(source)) return source.text;
    }
  }
  return;
}

// A custom fixture module can extend Playwright. Its annotations have the
// same shape, and a title with a callback remains a declaration either way.
function mayBePlaywright(call: ts.CallExpression) {
  const module = testFramework(call);
  return module === "@playwright/test" || (!!module && localModule.test(module));
}

// Playwright overloads test.skip with a runtime annotation. A callback in
// the second position still declares a real disabled test.
export function playwrightSkip(call: ts.CallExpression) {
  const target = call.expression;
  if (
    !ts.isPropertyAccessExpression(target) ||
    !/^(?:skip|fixme)$/.test(target.name.text) ||
    !ts.isIdentifier(target.expression) ||
    !mayBePlaywright(call) ||
    call.arguments.length > 2
  )
    return;
  const [condition, reason] = call.arguments;
  if (reason && !ts.isStringLiteralLike(reason) && !ts.isTemplateExpression(reason)) {
    if (
      !condition ||
      ts.isStringLiteralLike(condition) ||
      ts.isArrowFunction(reason) ||
      ts.isFunctionExpression(reason)
    )
      return;
    const binding = ts.isIdentifier(reason) ? lexicalBinding(reason) : undefined;
    const literal =
      binding &&
      ts.isVariableDeclaration(binding) &&
      binding.initializer &&
      ts.isStringLiteralLike(binding.initializer);
    // Inside a real test a computed reason is also valid. Outside one,
    // ambiguous dynamic title/callback pairs must stay disabled declarations.
    if (
      !literal &&
      !ts.findAncestor(
        call.parent,
        (n) =>
          ts.isCallExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.arguments.length >= 2 &&
          mayBePlaywright(n),
      )
    )
      return;
  }
  if (!condition) return "unconditional";
  return unconditional(condition) ? "unconditional" : "conditional";
}

function unconditional(expr: ts.Expression, depth = 0): boolean {
  if (depth > 8) return false;
  if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr))
    return unconditional(expr.expression, depth + 1);
  if (ts.isIdentifier(expr)) {
    const decl = lexicalBinding(expr);
    return !!(
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const &&
      decl.initializer &&
      unconditional(decl.initializer, depth + 1)
    );
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    return unconditional(expr.left, depth + 1) || unconditional(expr.right, depth + 1);
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    if (!ts.isBlock(expr.body)) return unconditional(expr.body, depth + 1);
    const stmt = expr.body.statements[0];
    return (
      !!stmt && ts.isReturnStatement(stmt) && !!stmt.expression && unconditional(stmt.expression, depth + 1)
    );
  }
  return (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    (ts.isStringLiteralLike(expr) && !!expr.text) ||
    (ts.isNumericLiteral(expr) && !!Number(expr.text)) ||
    (ts.isPrefixUnaryExpression(expr) &&
      expr.operator === ts.SyntaxKind.ExclamationToken &&
      expr.operand.kind === ts.SyntaxKind.FalseKeyword)
  );
}

const builderNames = /^(each|for|skipIf|runIf|todoIf|if)$/;
// Only count the invocation with the title, not the builder in it.each(rows)(...).
export function testName(call: ts.CallExpression) {
  if (playwrightSkip(call)) return;
  let callee = call.expression;
  let modifiers: string[] = [];
  while (true) {
    if (ts.isPropertyAccessExpression(callee)) {
      modifiers.push(callee.name.text === "fixme" ? "skip" : callee.name.text);
      callee = callee.expression;
    } else if (ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) {
      const builder = ts.isCallExpression(callee) ? callee.expression : callee.tag;
      if (!ts.isPropertyAccessExpression(builder) || !builderNames.test(builder.name.text)) return;
      callee = builder;
    } else break;
  }
  if (!ts.isIdentifier(callee)) return;
  let text = frameworkName(callee);
  const name = call.arguments[0];
  // Playwright declares its suites on the test function itself.
  const suite = /^(?:test|it)$/.test(text) && modifiers.at(-1) === "describe";
  if (suite) {
    text = "describe";
    modifiers = modifiers.slice(0, -1).filter((m) => m !== "serial" && m !== "parallel");
  }
  if (
    !/^(?:[fx]?(?:test|it|describe)|suite)$/.test(text) ||
    modifiers.some(
      (m) =>
        !/^(skip|only|todo|concurrent|sequential|fails|failing|skipIf|runIf|todoIf|if|each|for)$/.test(m),
    ) ||
    (ts.isPropertyAccessExpression(call.expression) && builderNames.test(call.expression.name.text))
  )
    return;
  // Playwright also accepts a suite without a title. It has one stable scope.
  const untitled = suite && name && (ts.isArrowFunction(name) || ts.isFunctionExpression(name));
  const title =
    name && ts.isStringLiteralLike(name) ? name.text : untitled ? "<untitled suite>" : "<dynamic>";
  const group = /^(?:[fx]?describe|suite)\b/.test(text);
  const todo = modifiers.includes("todo");
  const hardDisabled = todo || modifiers.includes("skip") || text.startsWith("x");
  const expectedFailure = modifiers.includes("fails") || modifiers.includes("failing");
  const conditional = modifiers.some((m) => /^(skipIf|runIf|todoIf|if)$/.test(m));
  const disabled = hardDisabled || expectedFailure || conditional;
  const only = modifiers.includes("only") || text.startsWith("f");
  const table = modifiers.find((m) => m === "each" || m === "for");
  return { title, group, disabled, only, table, hardDisabled, expectedFailure, conditional, todo };
}
export function testScope(node: ts.Node) {
  const scopes: string[] = [];
  for (let n: ts.Node | undefined = node; n; n = n.parent)
    if (ts.isCallExpression(n)) {
      const t = testName(n);
      if (t) scopes.unshift(t.title);
    }
  return scopes.join(" > ");
}
export const testFile = (path: string) => /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path);
// Unslop cannot compare a test file whose registrations it does not recognize.
export function unrecognizedTests(path: string, text: string | undefined) {
  if (!text?.trim() || !testFile(path)) return false;
  let found = false;
  const file = parseSource(path, text);
  visit(file, (n) => {
    found ||= ts.isCallExpression(n) && testName(n)?.group === false;
  });
  return !found && file.statements.length > 0;
}
export function testsIn(path: string, text: string) {
  const tests: string[] = [],
    inactive: string[] = [];
  const file = parseSource(path, text);
  let uncertain = false;
  visit(file, (n) => {
    if (!ts.isCallExpression(n)) return;
    const t = testName(n);
    if (!t) return;
    const name = path + " > " + testScope(n);
    if (t.disabled || t.only) inactive.push(name);
    if (!t.group) tests.push(name);
    if (t.title === "<dynamic>" || t.table) uncertain = true;
  });
  return { tests, inactive, uncertain: uncertain || !distinct(tests) };
}
export function modulePath(path: string, map: RiskMap) {
  return (
    map.packages
      .filter((p) => path === p || path.startsWith(p + "/"))
      .sort((a, b) => b.length - a.length)[0] ?? path.split("/")[0]!
  );
}
export const snapshotFile = (p: string, m: Pick<RiskMap, "snapshots">) =>
  matches(p, m.snapshots) || /\.(snap|golden)$/.test(p);
export function typedStructure(source: ts.SourceFile, omit = new Set<ts.Node>()) {
  // Preserve token spelling inside strings, ignoring comments and trivia only.
  const tokens: string[] = [];
  function walk(n: ts.Node) {
    if (ts.isJSDoc(n) || omit.has(n)) return;
    const children = n.getChildren(source);
    if (!children.length && n.kind !== ts.SyntaxKind.SyntaxList)
      tokens.push(n.kind + ":" + n.getText(source));
    else for (const child of children) walk(child);
  }
  walk(source);
  return JSON.stringify(tokens);
}
// Compare the parsed expression, keeping boundaries and literal values. Whitespace,
// comments, choice of quote, and a trailing argument comma are not evidence edits.
export function syntaxKey(
  node: ts.Node,
  omit?: ts.Node | ReadonlySet<ts.Node>,
  substitutions?: ReadonlyMap<ts.Node, ts.Node | null>,
): string {
  const tokens: (number | string)[] = [];
  function walk(n: ts.Node) {
    if (omit && ("has" in omit ? omit.has(n) : n === omit)) return;
    const replacement = substitutions?.get(n);
    if (replacement !== undefined) {
      if (replacement) walk(replacement);
      return;
    }
    tokens.push(n.kind);
    n.forEachChild(walk);
    if (ts.isToken(n)) tokens.push(ts.isStringLiteral(n) ? n.text : n.getText());
    if (ts.isVariableDeclarationList(n)) tokens.push(n.flags & ts.NodeFlags.BlockScoped);
    tokens.push(-1);
  }
  walk(node);
  return JSON.stringify(tokens);
}
// The parser knows where a template, JSX text, or a regexp ends. An independent
// scanner cannot reliably tell which following slashes begin a comment.
export function comments(file: ts.SourceFile) {
  const ranges = new Map<number, ts.CommentRange>();
  function walk(n: ts.Node) {
    if (ts.isJSDoc(n) || ts.isJsxText(n)) return;
    const children = n.getChildren(file);
    if (children.length) return children.forEach(walk);
    if (n.kind === ts.SyntaxKind.SyntaxList || n.pos === n.getStart(file)) return;
    for (const range of [
      ...(ts.getTrailingCommentRanges(file.text, n.pos) ?? []),
      ...(ts.getLeadingCommentRanges(file.text, n.pos) ?? []),
    ])
      if (range.end <= n.getStart(file)) ranges.set(range.pos, range);
  }
  walk(file);
  return [...ranges.values()];
}
// Removing just the newly inserted test statements must reconstruct the old
// file. A helper rewrite or a change to another test is not a pure addition.
export function addsTests(old: ts.SourceFile, next: ts.SourceFile) {
  const existing = new Set<string>(),
    added = new Set<ts.Node>(),
    groups: ts.CallExpression[] = [];
  visit(old, (n) => {
    if (ts.isCallExpression(n) && testName(n)) existing.add(testScope(n));
  });
  visit(next, (n) => {
    if (!ts.isCallExpression(n) || !ts.isExpressionStatement(n.parent)) return;
    const test = testName(n);
    if (!test || test.title === "<dynamic>" || existing.has(testScope(n))) return;
    if (test.group) groups.push(n);
    else added.add(n.parent);
  });
  for (const group of groups.reverse()) {
    const body = group.arguments[1];
    if (
      group.arguments.length === 2 &&
      body &&
      (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) &&
      ts.isBlock(body.body) &&
      body.body.statements.length &&
      body.body.statements.every((s) => added.has(s))
    )
      added.add(group.parent);
  }
  return added.size > 0 && typedStructure(old) === typedStructure(next, added);
}
export function typeTargets(file: ts.SourceFile) {
  const targets: { name: string; node: ts.Node }[] = [];
  for (const s of file.statements) {
    if ((ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) && !exported(s))
      targets.push({ name: s.name.text, node: s });
    if (ts.isImportDeclaration(s) && s.importClause) {
      const imp = s.importClause,
        b = imp.namedBindings;
      if (imp.isTypeOnly && imp.name) targets.push({ name: imp.name.text, node: imp.name });
      if (b && ts.isNamedImports(b))
        for (const e of b.elements) {
          if (imp.isTypeOnly || e.isTypeOnly) targets.push({ name: e.name.text, node: e });
        }
      if (b && ts.isNamespaceImport(b) && imp.isTypeOnly) targets.push({ name: b.name.text, node: b });
    }
  }
  return targets;
}
