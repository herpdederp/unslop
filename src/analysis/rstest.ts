import ts from "typescript";
import { initialScripts, typescriptNote } from "./json-config.js";
import {
  contextOwner,
  frameworkName,
  lexicalBinding,
  parseSource,
  syntaxKey,
  testContext,
  visit,
} from "./syntax.js";

const configKeys = new Set([
  "projects",
  "root",
  "include",
  "exclude",
  "includeSource",
  "testNamePattern",
  "setupFiles",
  "globalSetup",
  "coverage",
  "globals",
  "allowOnly",
  "passWithNoTests",
  "retry",
  "testTimeout",
  "hookTimeout",
  "testEnvironment",
]);

// Only describe statically visible properties. Dynamic configs remain
// protected even when we cannot name the settings that changed.
export function configChanges(path: string, before?: string, after?: string) {
  if (!/(^|\/)rstest\.config\.[cm]?[jt]s$/.test(path)) return;
  function keys(text?: string) {
    const values = new Map<string, string[]>();
    if (text)
      visit(parseSource(path, text), (node) => {
        if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return;
        if (!ts.isIdentifier(node.name) && !ts.isStringLiteralLike(node.name)) return;
        const name = node.name.text;
        if (!configKeys.has(name)) return;
        const list = values.get(name) ?? [];
        list.push(syntaxKey(node));
        values.set(name, list);
      });
    return values;
  }
  const a = keys(before),
    b = keys(after);
  const changed = [...configKeys].filter((k) => JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)));
  if (!changed.length) return;
  return {
    confidence: "direct" as const,
    reason: "Changed Rstest settings include " + changed.join(", ") + ".",
  };
}

function dirname(node: ts.Expression) {
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    node.name.text === "dirname" &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.expression.name.text === "meta"
  );
}

const literalPath = (expr: ts.Expression) => ts.isStringLiteralLike(expr) && !!expr.text.trim();
function staticPath(expr: ts.Expression) {
  if (literalPath(expr)) return true;
  if (
    !ts.isCallExpression(expr) ||
    !ts.isIdentifier(expr.expression) ||
    expr.questionDotToken ||
    expr.typeArguments ||
    expr.arguments.length < 2 ||
    !dirname(expr.arguments[0]!) ||
    !expr.arguments.slice(1).every(literalPath)
  )
    return false;
  const spec = lexicalBinding(expr.expression);
  if (
    !spec ||
    !ts.isImportSpecifier(spec) ||
    spec.isTypeOnly ||
    (spec.propertyName ?? spec.name).text !== "join"
  )
    return false;
  const clause = spec.parent.parent;
  const module = clause.parent.moduleSpecifier;
  return !clause.isTypeOnly && ts.isStringLiteral(module) && module.text === "node:path";
}

function aliasTable(expr: ts.Expression) {
  while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr))
    expr = expr.expression;
  if (!ts.isObjectLiteralExpression(expr)) return;
  const keys = new Set<string>();
  for (const item of expr.properties) {
    if (
      !ts.isPropertyAssignment(item) ||
      (!ts.isIdentifier(item.name) && !ts.isStringLiteral(item.name)) ||
      !item.name.text ||
      keys.has(item.name.text) ||
      item.name.text === "__proto__"
    )
      return;
    keys.add(item.name.text);
    const v = item.initializer;
    const values = ts.isArrayLiteralExpression(v) ? v.elements : [v];
    if (!values.length || !values.every(staticPath)) return;
  }
  return expr;
}

function packageSetting(key: string, value: ts.Expression) {
  if (key === "setupFiles")
    return ts.isArrayLiteralExpression(value)
      ? !!value.elements.length && value.elements.every(staticPath)
      : staticPath(value);
  if (key === "globals")
    return value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword;
  return ["name", "testEnvironment", "environment"].includes(key) && literalPath(value);
}

// Never load a wrapper or evaluate a path. Compare the whole file after
// removing only a verified alias table (and any newly empty container).
function configShape(path: string, text: string, initialFile = false) {
  const file = parseSource(path, text);
  if ((file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length)
    return;
  const statements = [...file.statements];
  const last = statements.pop();
  if (!last || !ts.isExportAssignment(last) || last.isExportEquals) return;
  let root = last.expression;
  let wrapper: ts.Identifier | undefined;
  if (ts.isCallExpression(root)) {
    if (!ts.isIdentifier(root.expression) || root.questionDotToken || root.typeArguments) return;
    wrapper = root.expression;
    const standard = wrapper.text === "defineConfig";
    if (
      !standard &&
      !(/^define(?:[A-Z]\w*)?PackageConfig$/.test(wrapper.text) && /(^|\/)rstest\.config\./i.test(path))
    )
      return;
    if (
      root.arguments.length !== 1 &&
      !(root.arguments.length === 2 && !standard && dirname(root.arguments[0]!))
    )
      return;
    root = root.arguments.at(-1)!;
  }
  if (!ts.isObjectLiteralExpression(root)) return;
  let table: ts.VariableDeclaration | undefined;
  const imports = new Set<string>();
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      const list = statement.declarationList;
      const decl = list.declarations[0];
      if (
        table ||
        statement.modifiers ||
        !(list.flags & ts.NodeFlags.Const) ||
        list.declarations.length !== 1 ||
        !decl?.initializer ||
        !ts.isIdentifier(decl.name) ||
        decl.name.text !== "alias" ||
        imports.has(decl.name.text)
      )
        return;
      table = decl;
      continue;
    }
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return;
    const module = statement.moduleSpecifier.text;
    const clause = statement.importClause,
      named = clause?.namedBindings;
    // Edits must retain the whole import list. Initial files get a narrower
    // check because there is no earlier configuration to compare.
    if (clause?.isTypeOnly) continue;
    if (
      clause?.name &&
      !named &&
      wrapper &&
      wrapper.text !== "defineConfig" &&
      clause.name.text === wrapper.text &&
      !imports.has(wrapper.text)
    ) {
      imports.add(wrapper.text);
      continue;
    }
    if (!clause || clause.name || !named || !ts.isNamedImports(named) || !named.elements.length) return;
    for (const spec of named.elements) {
      const key = spec.name.text;
      if (spec.isTypeOnly) continue;
      if (imports.has(key) || key === "alias") return;
      imports.add(key);
      if (
        module === "node:path" &&
        (spec.propertyName ?? spec.name).text === "join" &&
        wrapper?.text !== key
      )
        continue;
      if (!initialFile && wrapper?.text !== key) continue;
      if (
        !wrapper ||
        wrapper.text !== key ||
        spec.propertyName ||
        (key === "defineConfig" &&
          !/^(?:@rstest\/core(?:\/config)?|vitest\/config|@playwright\/test|vite)$/.test(module))
      )
        return;
    }
  }
  const omit = new Set<ts.Node>();
  const aliases: string[] = [];
  let reference: ts.Identifier | undefined;
  let initial = true;
  function inspect(obj: ts.ObjectLiteralExpression, nested = false): boolean {
    const names = new Set<string>();
    for (const p of obj.properties) {
      if (
        (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) ||
        (!ts.isIdentifier(p.name) && !ts.isStringLiteral(p.name))
      )
        return false;
      const key = p.name.text;
      if (names.has(key) || key === "__proto__") return false;
      names.add(key);
      if (ts.isShorthandPropertyAssignment(p) && p.objectAssignmentInitializer) return false;
      const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
      if (!nested && (key === "resolve" || key === "source")) {
        if (!ts.isObjectLiteralExpression(value) || !inspect(value, true)) return false;
        if (value.properties.every((prop) => omit.has(prop))) omit.add(p);
      } else if (key === "alias") {
        if (ts.isIdentifier(value)) {
          if (reference || !table?.initializer || lexicalBinding(value) !== table) return false;
          const entries = aliasTable(table.initializer);
          if (!entries) return false;
          reference = value;
          aliases.push(syntaxKey(entries));
          omit.add(entries);
        } else {
          if (!aliasTable(value)) return false;
          aliases.push(syntaxKey(value));
          omit.add(p);
        }
      } else if (nested || !packageSetting(key, value)) initial = false;
    }
    return true;
  }
  if (!inspect(root)) return;
  if (table) {
    if (!reference) return;
    // Using the same table for another setting would change that setting too.
    let reused = false;
    visit(file, (node) => {
      if (
        ts.isIdentifier(node) &&
        node.text === "alias" &&
        node !== reference &&
        node !== table!.name &&
        !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
        lexicalBinding(node) === table
      )
        reused = true;
    });
    if (reused) return;
  }
  return {
    other: syntaxKey(file, omit),
    aliases: JSON.stringify(aliases),
    empty: !table && root.properties.every((p) => omit.has(p)),
    initial,
  };
}

export function configNote(path: string, before?: string, after?: string) {
  if (!after) return;
  const initialPackage = /^(?:packages|apps|services)\/(?:@[^/]+\/)?[^/]+\/[^/]+$/.test(path);
  if (initialPackage && before === undefined && path.endsWith("/package.json"))
    return initialScripts(after);
  if (/(^|\/)tsconfig[^/]*\.json$/i.test(path)) return typescriptNote(before, after, initialPackage);
  if (!/(^|\/)(?:rstest|vitest|vite|playwright|jest)\.config\.[cm]?[jt]s$/i.test(path)) return;
  const next = configShape(path, after, before === undefined);
  if (!next) return;
  if (before === undefined) {
    if (next.empty)
      return "New static config contains no settings beyond optional module aliases. Verify module resolution and inherited defaults.";
    if (initialPackage && next.initial)
      return "New package configuration with static setup or aliases. Verify initial test discovery and setup.";
    return;
  }
  if (!/(^|\/)rstest\.config\./i.test(path)) return;
  const prior = configShape(path, before);
  if (prior && prior.other === next.other && prior.aliases !== next.aliases)
    return "Only static Rstest aliases changed. Verify the modules resolved by the tests.";
  return;
}

// Count only literal table boundaries. A spread, sparse array, reference, or
// malformed template cannot establish how many rows reach the runner.
function literalRows(table: ts.Expression) {
  while (
    ts.isParenthesizedExpression(table) ||
    ts.isAsExpression(table) ||
    ts.isTypeAssertionExpression(table) ||
    ts.isSatisfiesExpression(table)
  )
    table = table.expression;
  if (
    !ts.isArrayLiteralExpression(table) ||
    table.elements.some((row) => ts.isSpreadElement(row) || ts.isOmittedExpression(row))
  )
    return null;
  return table.elements.length;
}

function templateRows(template: ts.TemplateLiteral) {
  if (!ts.isTemplateExpression(template)) return null;
  // Replace each interpolation with one cell, even if it spans several lines.
  const body =
    template.head.text + template.templateSpans.map(({ literal }) => "#" + literal.text).join("");
  const lines = body.trim().split(/\r?\n/);
  const header = lines.shift()!.split("|");
  if (!lines.length || header.some((cell) => !cell.trim() || cell.includes("#"))) return null;
  for (const line of lines) {
    const cells = line.split("|");
    if (cells.length !== header.length || cells.some((cell) => cell.trim() !== "#")) return null;
  }
  return lines.length;
}

// Start at the registration, through any intervening modifiers. Do not count
// a nested suite's table again for every test registered inside its callback.
export function parameterTable(call: ts.CallExpression) {
  let fn = call.expression;
  while (true) {
    if (ts.isPropertyAccessExpression(fn)) fn = fn.expression;
    else if (ts.isCallExpression(fn) || ts.isTaggedTemplateExpression(fn)) {
      const member = ts.isCallExpression(fn) ? fn.expression : fn.tag;
      if (ts.isPropertyAccessExpression(member) && /^(each|for)$/.test(member.name.text)) {
        if (ts.isTaggedTemplateExpression(fn))
          return { source: fn.template, rows: templateRows(fn.template) };
        const source = fn.arguments[0];
        return {
          source: source ?? fn,
          rows: source && fn.arguments.length === 1 ? literalRows(source) : null,
        };
      }
      fn = member;
    } else return;
  }
}
export function parameterRows(call: ts.CallExpression) {
  return parameterTable(call)?.rows;
}

export function runtimeSkip(call: ts.CallExpression, owner: ts.CallExpression) {
  const target = call.expression;
  if (
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "skip" &&
    ts.isIdentifier(target.expression)
  )
    return contextOwner(target.expression) === owner;
  if (!ts.isIdentifier(target)) return false;
  const decl = lexicalBinding(target);
  if (!decl || !ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent)) return false;
  const parameter = decl.parent.parent;
  return (
    (decl.propertyName ?? decl.name).getText() === "skip" &&
    ts.isParameter(parameter) &&
    testContext(parameter) === owner
  );
}

// Keep the generic mock and timeout heuristics for other frameworks. For a
// known Rstest receiver, check its binding before using a method name.
export function rstestUtility(call: ts.CallExpression) {
  const target = call.expression;
  if (!ts.isPropertyAccessExpression(target) || !ts.isIdentifier(target.expression)) return;
  const id = target.expression;
  const method = target.name.text;
  if (/^(rs|rstest)$/.test(frameworkName(id))) {
    if (/^(setConfig|resetConfig)$/.test(method)) return "runner";
    if (
      /^(mock|doMock|mockRequire|doMockRequire|mockObject|fn|spyOn|stubEnv|stubGlobal|useFakeTimers)$/.test(
        method,
      )
    )
      return "mock";
    return "other";
  }
  const top = lexicalBinding(id, id.getSourceFile());
  if (
    /^(rs|rstest)$/.test(id.text) ||
    (top && ts.isImportSpecifier(top) && /^(rs|rstest)$/.test((top.propertyName ?? top.name).text))
  )
    return "other";
  return;
}
