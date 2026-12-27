import { posix } from "node:path";
import ts from "typescript";
import { digest } from "../core.js";
import type { Change } from "./evidence.js";
import type { TestLookup } from "./test-support.js";
import { factoryBindings, factoryBody, firstConstruction } from "./setup-factory.js";
import {
  exported,
  frameworkName,
  has,
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  syntaxKey,
  testName,
  visit,
} from "./syntax.js";

type Installer = { source: ts.SourceFile; keys: string[] };
const indices = new WeakMap<ts.SourceFile, HookSources>();
const names = /^(before|after)(Each|All)?$/;
const extensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const importStem = (base: string) => base.replace(/\.[cm]?jsx?$/, "");

// Scoped scans must consider every changed candidate, including a second
// file that would make an otherwise unique import ambiguous.
export function hookModulePaths(base: string) {
  const stem = importStem(base);
  return new Set([base, ...extensions.flatMap((ext) => [stem + ext, stem + "/index" + ext])]);
}

// A history scan resolves every static import across a revision. Index the
// same alternatives once instead of allocating 17 paths per specifier.
export function hookModuleIndex(paths: ReadonlySet<string>) {
  const byStem = new Map<string, string[]>();
  function add(key: string, path: string) {
    const matches = byStem.get(key);
    if (matches) matches.push(path);
    else byStem.set(key, [path]);
  }
  for (const path of paths) {
    const dot = path.lastIndexOf(".");
    if (dot === -1 || !extensions.includes(path.slice(dot))) continue;
    const stem = path.slice(0, dot);
    add(stem, path);
    if (stem.endsWith("/index")) add(stem.slice(0, -6), path);
  }
  return (base: string) => {
    const matches = byStem.get(importStem(base)) ?? [];
    return paths.has(base) && !matches.includes(base) ? [base, ...matches] : matches;
  };
}

// Read unchanged, explicitly named setup modules once per potential split.
// Keep the input diff authoritative and consider all extension alternatives.
export function setupContext(changes: Change[], lookup?: TestLookup): Change[] {
  if (!lookup) return [];
  const tests = changes.filter((c) => isTest(c.path) && c.before !== c.after);
  if (tests.length < 2 || !tests.some((c) => c.before) || !tests.some((c) => c.after)) return [];
  const changed = new Set(changes.map((c) => c.path));
  const targets = new Set<string>();
  for (const { path, before, after } of tests) {
    for (const text of [before, after]) {
      if (!text || !/\.(?:testing|setup)\b/.test(text)) continue;
      for (const { fileName: spec } of ts.preProcessFile(text, true, false).importedFiles) {
        if (!relative(spec) || !/\.(?:testing|setup)(?:\.[cm]?[jt]sx?)?$/.test(spec)) continue;
        const base = posix.join(posix.dirname(path), spec);
        if (base.startsWith("../")) continue;
        for (const name of hookModulePaths(base))
          if (!changed.has(name) && isSource(name)) targets.add(name);
      }
    }
  }
  if (!targets.size) return [];
  const extra = lookup(targets, "files");
  if (extra.incomplete) return [];
  return extra.tests.filter((c) => targets.has(c.path));
}

function relative(path: string) {
  return /^\.\.?\//.test(path);
}

// Use the owning module and the original export, not just the spelling at
// the call site. A relative import in a moved file can change its meaning.
function origin(source: ts.SourceFile, spec: string) {
  const local = relative(spec);
  return { local, module: local ? posix.join(posix.dirname(source.fileName), spec) : spec };
}

function namedImport(id: ts.Identifier) {
  const decl = lexicalBinding(id);
  if (!decl || !ts.isImportSpecifier(decl) || decl.isTypeOnly || decl.parent.parent.isTypeOnly) return;
  const spec = decl.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(spec)) return;
  return { decl, ...origin(id.getSourceFile(), spec.text), name: (decl.propertyName ?? decl.name).text };
}

export function importIdentity(id: ts.Identifier, decl = lexicalBinding(id)) {
  if (decl && ts.isImportSpecifier(decl)) {
    const forwarded = indices.get(id.getSourceFile())?.forwarded.get(decl);
    if (forwarded) return forwarded;
  }
  if (decl && ts.isNamespaceImport(decl) && !decl.parent.isTypeOnly) {
    const spec = decl.parent.parent.moduleSpecifier;
    if (!ts.isStringLiteral(spec)) return;
    const { local, module } = origin(id.getSourceFile(), spec.text);
    return JSON.stringify([local, module, "*", "namespace"]);
  }
  if (!decl || !(ts.isImportSpecifier(decl) || ts.isImportClause(decl)) || decl.isTypeOnly) return;
  const clause = ts.isImportClause(decl) ? decl : decl.parent.parent;
  const spec = clause.parent.moduleSpecifier;
  if (clause.isTypeOnly || !ts.isStringLiteral(spec)) return;
  const { local, module } = origin(id.getSourceFile(), spec.text);
  return JSON.stringify([
    local,
    module,
    ts.isImportSpecifier(decl) ? (decl.propertyName ?? decl.name).text : "default",
  ]);
}

// An extracted fixture is still the same input if its declaration and the
// values it closes over agree. Compare references by binding, never by
// evaluating an initializer or following imports outside the changed files.
type Value = ts.VariableDeclaration | ts.FunctionDeclaration | ts.ClassDeclaration;
type Fixture = { value: Value; name: ts.Identifier; issue?: string };
function moduleVariable(node: ts.Node, flag: ts.NodeFlags): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & flag) &&
    ts.isVariableStatement(node.parent.parent) &&
    (ts.isSourceFile(node.parent.parent.parent) || factoryBody(node.parent.parent.parent))
  );
}
function localValue(node: ts.Node): node is Value {
  if (ts.isFunctionDeclaration(node)) {
    if (!node.body) return false;
    if (ts.isSourceFile(node.parent) || factoryBody(node.parent)) return true;
    const fn = ts.isBlock(node.parent) && node.parent.parent;
    return (
      !!fn &&
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
      ts.isCallExpression(fn.parent) &&
      !!testName(fn.parent)?.group
    );
  }
  // A plain class does not execute its methods on import. Computed names,
  // decorators, base expressions and static initialization can run code.
  if (ts.isClassDeclaration(node))
    return (
      ts.isSourceFile(node.parent) &&
      !node.heritageClauses &&
      !ts.getDecorators(node)?.length &&
      node.members.every(
        (member) =>
          !ts.isClassStaticBlockDeclaration(member) &&
          !(member.name && ts.isComputedPropertyName(member.name)) &&
          !(
            ts.isPropertyDeclaration(member) &&
            member.initializer &&
            has(member, ts.SyntaxKind.StaticKeyword)
          ) &&
          !(ts.canHaveDecorators(member) && ts.getDecorators(member)?.length) &&
          !(ts.isFunctionLike(member) && member.parameters.some((p) => ts.getDecorators(p)?.length)),
      )
    );
  return moduleVariable(node, ts.NodeFlags.Const) && ts.isIdentifier(node.name) && !!node.initializer;
}

// A hook can own a mutable slot (for example a handle created before each
// test). Only its declaration and writes inside direct hooks travel with it.
// Do not treat assignments in tests, guards or other functions as equivalent.
const untrackedWrites = new WeakMap<ts.SourceFile | ts.Block, Set<ts.Node>>();
function writtenOutsideHooks(decl: ts.VariableDeclaration) {
  const scope = decl.parent.parent.parent;
  const file = factoryBody(scope) ? scope : decl.getSourceFile();
  const known = untrackedWrites.get(file);
  if (known) return known.has(decl);
  const written = new Set<ts.Node>();
  untrackedWrites.set(file, written);
  function mark(target: ts.Node) {
    visit(target, (id) => {
      if (!ts.isIdentifier(id)) return;
      const binding = lexicalBinding(id);
      if (binding) written.add(binding);
    });
  }
  for (const step of file.statements) {
    if (
      ts.isExpressionStatement(step) &&
      ts.isCallExpression(step.expression) &&
      !step.expression.questionDotToken &&
      ts.isIdentifier(step.expression.expression) &&
      names.test(frameworkName(step.expression.expression))
    )
      continue;
    visit(step, (n) => {
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        mark(n.left);
      if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
        if (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)
          mark(n.operand);
      }
      if (ts.isForInStatement(n) || ts.isForOfStatement(n)) mark(n.initializer);
    });
  }
  return written.has(decl);
}

function mutableSlot(node: ts.Node): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    ts.isVariableStatement(node.parent.parent) &&
    (ts.isSourceFile(node.parent.parent.parent) || factoryBody(node.parent.parent.parent)) &&
    !(node.parent.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using)) &&
    ts.isIdentifier(node.name)
  );
}

function hookState(node: ts.Node): node is ts.VariableDeclaration {
  return mutableSlot(node) && !writtenOutsideHooks(node);
}

// A module can contain independent fixtures. Propagate an untracked write
// through its readers to the registrations, startup actions and exports that
// depend on it. An uncalled function alone cannot invalidate another fixture.
function stateIssues(source: ts.SourceFile, unsafe: Map<ts.Node, string>, values: Map<string, Fixture>) {
  if (!unsafe.size) return;
  const readers = new Map<ts.Node, Set<ts.Node>>();
  function add(value: ts.Node, reader: ts.Node) {
    let targets = readers.get(value);
    if (!targets) readers.set(value, (targets = new Set()));
    targets.add(reader);
  }
  function link(node: ts.Node, reader: ts.Node) {
    visit(node, (n) => {
      if (!reference(n)) return;
      const binding = lexicalBinding(n);
      if (binding) add(ts.isBindingElement(binding) ? binding.parent.parent : binding, reader);
    });
  }
  for (const stmt of source.statements) {
    if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) link(stmt, stmt);
    else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (!d.initializer) continue;
        link(d.initializer, d);
        if (!passive(d.initializer)) add(d, source);
      }
    } else if (ts.isExpressionStatement(stmt)) link(stmt, source);
  }
  // The iterator also visits newly reached declarations. Cycles are bounded
  // by the number of declarations, independent of their order in the file.
  for (const [node, issue] of unsafe)
    for (const reader of readers.get(node) ?? []) if (!unsafe.has(reader)) unsafe.set(reader, issue);
  for (const item of values.values()) {
    const issue = unsafe.get(item.value);
    if (issue) item.issue = issue;
  }
  return unsafe.get(source);
}

function literalFields(name: ts.BindingName, init: ts.Expression) {
  return ts.isObjectBindingPattern(name)
    ? ts.isObjectLiteralExpression(init) &&
        init.properties.every((p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name))
    : ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement);
}

function fixtureFields(decl: ts.VariableDeclaration) {
  if (ts.isIdentifier(decl.name) || !moduleVariable(decl, ts.NodeFlags.Const) || !decl.initializer) return;
  const fields: ts.Identifier[] = [];
  for (const part of decl.name.elements) {
    if (
      ts.isOmittedExpression(part) ||
      !ts.isIdentifier(part.name) ||
      part.initializer ||
      part.dotDotDotToken ||
      (part.propertyName && !ts.isIdentifier(part.propertyName))
    )
      return;
    fields.push(part.name);
  }
  return fields;
}

function fieldKey(binding: ts.Node, name: string, depth = 0) {
  const parent = ts.isBindingElement(binding) ? binding.parent.parent : binding;
  if (ts.isVariableDeclaration(parent) && fixtureFields(parent)?.some((field) => field.text === name))
    return digest([name, valueKey(parent, depth)]);
  return;
}

function reference(n: ts.Node): n is ts.Identifier {
  return (
    ts.isIdentifier(n) &&
    !ts.isTypeNode(n.parent) &&
    !((ts.isPropertyAccessExpression(n.parent) || ts.isPropertyAssignment(n.parent)) && n.parent.name === n)
  );
}

const valueKeys = new WeakMap<Value, string>();
function valueKey(decl: Value, depth = 0): string {
  const cached = valueKeys.get(decl);
  if (cached) return cached;
  // Circular or unusually deep dependencies cannot justify extracting a fixture.
  const opaque = digest([decl.getSourceFile().fileName, decl.pos, syntaxKey(decl)]);
  if (depth >= 12) return opaque;
  valueKeys.set(decl, opaque);
  const syntax = boundKey(decl, depth);
  // VariableDeclaration does not include the enclosing let/const keyword.
  const key = mutableSlot(decl)
    ? digest([decl.parent.flags & ts.NodeFlags.Let ? "let" : "var", syntax])
    : syntax;
  valueKeys.set(decl, key);
  return key;
}

// A URL for the current directory depends on the containing directory,
// even though the second argument names the full source file.
function directoryURL(node: ts.Node) {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== "URL" ||
    lexicalBinding(node.expression) ||
    node.arguments?.length !== 2
  )
    return false;
  const [path, base] = node.arguments;
  return (
    !!path &&
    ts.isStringLiteralLike(path) &&
    /^\.\/?$/.test(path.text) &&
    !!base &&
    ts.isPropertyAccessExpression(base) &&
    base.name.text === "url" &&
    ts.isMetaProperty(base.expression) &&
    base.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

function boundKey(node: ts.Node, depth = 0) {
  const bindings = new Map<ts.Node, ts.Node | null>();
  let directory = false,
    file = false;
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    for (const m of node.modifiers ?? []) if (m.kind === ts.SyntaxKind.ExportKeyword) bindings.set(m, null);
  }
  visit(node, (n) => {
    if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) {
      if (
        ts.isPropertyAccessExpression(n.parent) &&
        (n.parent.name.text === "dirname" || directoryURL(n.parent.parent))
      )
        directory = true;
      else file = true;
    }
    if (ts.isCallExpression(n)) {
      const target = n.expression;
      const moduleCall =
        target.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(target) && target.text === "require" && !lexicalBinding(target)) ||
        (ts.isPropertyAccessExpression(target) &&
          ts.isIdentifier(target.expression) &&
          /^(?:rstest|rs|vi|jest)$/.test(frameworkName(target.expression)) &&
          /^(?:mock|doMock|unmock|doUnmock|mockRequire|doMockRequire|importActual|importMock|requireActual|requireMock)$/.test(
            target.name.text,
          ));
      if (moduleCall) {
        const arg = n.arguments[0];
        if (arg && ts.isStringLiteralLike(arg)) {
          const { local, module } = origin(n.getSourceFile(), arg.text);
          bindings.set(arg, ts.factory.createStringLiteral(JSON.stringify([local, module])));
        } else if (!arg || !ts.isCallExpression(arg) || arg.expression.kind !== ts.SyntaxKind.ImportKeyword)
          directory = true;
      }
    }
    if (!reference(n)) return;
    const decl = lexicalBinding(n);
    if (!decl) {
      if (n.text === "__dirname") directory = true;
      if (n.text === "__filename") file = true;
      return;
    }
    if (decl.pos >= node.pos && decl.end <= node.end) return;
    // A direct named import and an access through the same module namespace
    // refer to the same export. Keep the full origin when a helper moves.
    if (
      ts.isNamespaceImport(decl) &&
      !decl.parent.isTypeOnly &&
      ts.isPropertyAccessExpression(n.parent) &&
      !n.parent.questionDotToken
    ) {
      const spec = decl.parent.parent.moduleSpecifier;
      if (ts.isStringLiteral(spec)) {
        const { local, module } = origin(n.getSourceFile(), spec.text);
        bindings.set(
          n.parent,
          ts.factory.createStringLiteral(JSON.stringify([local, module, n.parent.name.text])),
        );
        return;
      }
    }
    const source = indices.get(node.getSourceFile());
    const field =
      source?.factoryInput(n, decl) ??
      (ts.isImportSpecifier(decl) &&
        (ts.isCallExpression(node) ? source?.fixture(decl) : source?.factoryCapture(decl)));
    if (
      field &&
      ts.isVariableDeclaration(decl) &&
      ts.isPropertyAccessExpression(n.parent) &&
      n.parent.expression === n
    ) {
      bindings.set(n.parent, ts.factory.createStringLiteral(valueKey(field.value, depth + 1)));
      return;
    }
    const key = field
      ? valueKey(field.value, depth + 1)
      : localValue(decl) || hookState(decl)
        ? valueKey(decl, depth + 1)
        : (fieldKey(decl, n.text, depth + 1) ??
          importIdentity(n, decl) ??
          JSON.stringify([n.getSourceFile().fileName, n.text, syntaxKey(decl)]));
    // Renaming an import used in { value } also changes the object's key.
    const value = ts.isShorthandPropertyAssignment(n.parent) ? JSON.stringify([n.text, key]) : key;
    bindings.set(n, ts.factory.createStringLiteral(value));
  });
  const syntax = syntaxKey(node, undefined, bindings);
  const path = node.getSourceFile().fileName;
  if (file) return digest([syntax, path]);
  return directory ? digest([syntax, posix.dirname(path)]) : digest(syntax);
}

export function fixtureInput(id: ts.Identifier, binding: ts.Node, includeLocal: boolean) {
  const source = indices.get(id.getSourceFile());
  const input = source?.factoryInput(id, binding);
  if (input) return { name: input.name.text, key: valueKey(input.value) };
  if (includeLocal && (localValue(binding) || hookState(binding)))
    return { name: id.text, key: valueKey(binding) };
  if (includeLocal && ts.isBindingElement(binding)) {
    const key = fieldKey(binding, id.text);
    if (key) return { name: id.text, key };
  }
  if (!ts.isImportSpecifier(binding)) return;
  const item = indices.get(id.getSourceFile())?.fixture(binding);
  if (!item) return;
  const name = item.name.text;
  return { name, key: fieldKey(item.value, name) ?? valueKey(item.value) };
}

// Only a call through a known binding can carry a helper's own assertions.
// A matching declaration in an unused file is insufficient.
export function calledFixture(id: ts.Identifier) {
  const ref = lexicalBinding(id);
  if (!ref) return;
  const source = indices.get(id.getSourceFile());
  const value =
    source?.factoryInput(id, ref)?.value ?? (ts.isImportSpecifier(ref) ? source?.fixture(ref)?.value : ref);
  if (!value || !ts.isFunctionDeclaration(value) || !value.name || !localValue(value)) return;
  return { fn: value, key: valueKey(value) };
}

// Keep a local alias of a resolved fixture out of structural comparisons.
// Input keys above still distinguish different implementations.
export function moveSyntax(node: ts.Node, omit?: ts.Node | ReadonlySet<ts.Node>) {
  const source = indices.get(node.getSourceFile());
  if (!source?.hasAliases) return syntaxKey(node, omit);
  const names = new Map<ts.Node, ts.Node>();
  visit(node, (n) => {
    if (!reference(n)) return;
    const d = lexicalBinding(n);
    const member = d && source.factoryInput(n, d);
    if (
      member &&
      d &&
      ts.isVariableDeclaration(d) &&
      ts.isPropertyAccessExpression(n.parent) &&
      n.parent.expression === n
    ) {
      names.set(n.parent, member.name);
      return;
    }
    if (!d || !ts.isImportSpecifier(d) || ts.isShorthandPropertyAssignment(n.parent)) return;
    const fixture = source.fixture(d);
    if (fixture && fixture.name.text !== n.text) names.set(n, fixture.name);
  });
  return syntaxKey(node, omit, names);
}

export function deferredHook(expr: ts.Expression): expr is ts.CallExpression {
  if (
    !ts.isCallExpression(expr) ||
    expr.questionDotToken ||
    !ts.isIdentifier(expr.expression) ||
    !names.test(frameworkName(expr.expression)) ||
    expr.arguments.length !== 1
  )
    return false;
  const callback = expr.arguments[0]!;
  return ts.isArrowFunction(callback) || ts.isFunctionExpression(callback);
}

function registrationKey(call: ts.CallExpression) {
  if (call.questionDotToken) return;
  if (ts.isIdentifier(call.expression) && names.test(frameworkName(call.expression))) return boundKey(call);
  const target = call.expression;
  if (
    !ts.isPropertyAccessExpression(target) ||
    target.questionDotToken ||
    !ts.isIdentifier(target.expression) ||
    !/^(?:rstest|rs|vi|jest)$/.test(frameworkName(target.expression)) ||
    !/^(?:mock|doMock|mockRequire|doMockRequire|unmock|doUnmock|hoisted|stubEnv|stubGlobal|useFakeTimers|useRealTimers)$/.test(
      target.name.text,
    )
  )
    return;
  return boundKey(call);
}

export function initializedMock(decl: ts.VariableDeclaration) {
  if (decl.initializer && ts.isCallExpression(decl.initializer)) {
    const key = registrationKey(decl.initializer);
    if (key) return digest([syntaxKey(decl.name), key]);
  }
  return;
}

function installerBody(decl: Value) {
  if (ts.isFunctionDeclaration(decl)) return decl;
  if (ts.isClassDeclaration(decl)) return;
  const fn = decl.initializer;
  if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return fn;
  return;
}

export type FixtureInitializer = {
  position: number;
  key: string;
  issue: string;
  opaque?: boolean;
  inlineImport?: boolean;
  emptyCollection?: boolean;
};
function bindingKey(clause: ts.ImportClause | ts.NamedExportBindings) {
  // Import declaration order matters, but named specifiers within one
  // declaration do not affect execution. Retain aliases and type modifiers.
  if (ts.isImportClause(clause) && clause.namedBindings && ts.isNamedImports(clause.namedBindings))
    return [
      clause.name?.text,
      clause.isTypeOnly,
      clause.namedBindings.elements.map((s) => syntaxKey(s)).sort(),
    ];
  return syntaxKey(clause);
}

function externalSetup(stmt: ts.ImportDeclaration | ts.ExportDeclaration, base: string, position: number) {
  const declaration = ts.isImportDeclaration(stmt) ? stmt.importClause : stmt.exportClause;
  const kind = ts.isExportDeclaration(stmt)
    ? "re-export"
    : declaration
      ? "setup module"
      : "side-effect import";
  return {
    position,
    key: digest([
      "external setup",
      kind,
      !!stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        relative(stmt.moduleSpecifier.text),
      base,
      declaration && bindingKey(declaration),
      stmt.attributes && syntaxKey(stmt.attributes),
    ]),
    issue: issueAt(stmt, "has an unresolved " + kind + " outside the changed files"),
    opaque: true,
  };
}
type ModuleSetup = Installer & {
  values: Map<string, Fixture>;
  forwards: Map<string, string>;
  initializers: FixtureInitializer[];
  issue?: string;
};
function issueAt(node: ts.Node, detail: string) {
  const source = node.getSourceFile();
  const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  return source.fileName + ":" + line + " " + detail + ".";
}

type Imports = ReadonlyMap<string, ts.ImportDeclaration>;

// Missing ordinary dependencies are common in a diff. Only explain a
// difference when an otherwise plausible move has already failed to match.
export function unmatchedImport(parent: Imports, candidate: Imports) {
  if (parent === candidate) return;
  const detail = "has an unmatched relative import outside the changed files";
  for (const [path, statement] of candidate)
    if (!parent.has(path)) return "Candidate setup in " + issueAt(statement, detail);
  for (const [path, statement] of parent)
    if (!candidate.has(path)) return "Parent setup in " + issueAt(statement, detail);
  return;
}

const emptyImport = {
  keys: [] as string[],
  installers: [] as ts.SourceFile[],
  initializers: [] as FixtureInitializer[],
  issue: undefined,
  unresolved: new Map<string, ts.ImportDeclaration>(),
  fixtures: false,
  factory: undefined,
  factoryOnlyHooks: false,
};
function runtimeImport(s: ts.ImportDeclaration) {
  const c = s.importClause;
  if (!c) return true;
  if (c.isTypeOnly) return false;
  const list = c.namedBindings;
  return (
    !!c.name ||
    !list ||
    ts.isNamespaceImport(list) ||
    !list.elements.length ||
    list.elements.some((e) => !e.isTypeOnly)
  );
}

function typeOnlyExport(stmt: ts.ExportDeclaration) {
  const clause = stmt.exportClause;
  return (
    stmt.isTypeOnly ||
    !!(
      clause &&
      ts.isNamedExports(clause) &&
      clause.elements.length &&
      clause.elements.every((spec) => spec.isTypeOnly)
    )
  );
}

function passive(node: ts.Node): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  // Creating a stand-alone spy does not register a module mock. Compare
  // its implementation and captures as fixture inputs. Calls in the
  // arguments still run immediately and need independent verification.
  if (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    node.expression.name.text === "fn" &&
    ts.isIdentifier(node.expression.expression) &&
    /^(?:rstest|rs|vi|jest)$/.test(frameworkName(node.expression.expression))
  )
    return node.arguments.every(passive);
  if (
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isClassExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) ||
    ts.isDeleteExpression(node) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
  )
    return false;
  return !node.forEachChild((c) => !passive(c));
}

// A constructor or imported factory can run code. Never discard it as a
// passive declaration. Require the same bound initializer at the same point
// between registrations on the other side, even when no test reads it.
function comparableInitializer(expr: ts.Expression, nested = false): boolean {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr)
  )
    expr = expr.expression;
  // Keep the entire declaration as one ordered step. An allocation in one
  // field cannot vouch for a call, spread or computed key in another.
  if (ts.isObjectLiteralExpression(expr))
    return expr.properties.every((p) =>
      ts.isShorthandPropertyAssignment(p)
        ? !p.objectAssignmentInitializer
        : ts.isPropertyAssignment(p) &&
          !ts.isComputedPropertyName(p.name) &&
          comparableInitializer(p.initializer, true),
    );
  if (ts.isArrayLiteralExpression(expr))
    return expr.elements.every((item) => !ts.isSpreadElement(item) && comparableInitializer(item, true));
  if (!ts.isNewExpression(expr) && !ts.isCallExpression(expr)) return nested && passive(expr);
  if (ts.isCallExpression(expr) && expr.questionDotToken) return false;
  if (ts.isCallExpression(expr) && passive(expr)) return nested;
  const target = expr.expression;
  const member = ts.isPropertyAccessExpression(target) && !target.questionDotToken ? target : undefined;
  const id = member?.expression ?? target;
  if (!ts.isIdentifier(id)) return false;
  const binding = lexicalBinding(id);
  // Only fresh literals can be frozen or cloned here. Freezing an existing
  // reference or transferring a buffer can change state outside the fixture.
  if (
    !binding &&
    ts.isCallExpression(expr) &&
    ((!member && id.text === "structuredClone") || (id.text === "Object" && member?.name.text === "freeze"))
  ) {
    const [arg] = expr.arguments;
    return (
      expr.arguments.length === 1 &&
      !!arg &&
      (ts.isObjectLiteralExpression(arg) || ts.isArrayLiteralExpression(arg)) &&
      comparableInitializer(arg, true)
    );
  }
  if (
    binding &&
    !member &&
    ts.isCallExpression(expr) &&
    expr.arguments.length === 1 &&
    directoryURL(expr.arguments[0]!)
  ) {
    const imported = namedImport(id);
    return (
      !!imported &&
      !imported.local &&
      /^(?:node:)?url$/.test(imported.module) &&
      imported.name === "fileURLToPath"
    );
  }
  if (expr.arguments?.some((arg) => !passive(arg))) return false;
  if (binding) {
    return (
      !nested &&
      (!!importIdentity(id, binding) ||
        (ts.isNamespaceImport(binding) && !binding.parent.isTypeOnly && !!member))
    );
  }
  if (ts.isNewExpression(expr))
    return !member && /^(?:Map|Set|WeakMap|WeakSet|Date|URL|AbortController)$/.test(id.text);
  if (id.text === "String" && member?.name.text === "fromCharCode")
    return expr.arguments.every(ts.isNumericLiteral);
  if (id.text === "Symbol") return !member || member.name.text === "for";
  return id.text === "Date" && member?.name.text === "UTC";
}

function fixtureInitializer(d: ts.VariableDeclaration, position: number): FixtureInitializer | undefined {
  if (
    (!moduleVariable(d, ts.NodeFlags.Const) && !hookState(d)) ||
    !d.initializer ||
    !comparableInitializer(d.initializer)
  )
    return;
  const label = ts.isIdentifier(d.name) ? d.name.text : "the destructured fixture";
  return {
    position,
    key: valueKey(d),
    emptyCollection:
      ts.isNewExpression(d.initializer) &&
      !d.initializer.arguments?.length &&
      ts.isIdentifier(d.initializer.expression) &&
      /^(Map|Set|WeakMap|WeakSet)$/.test(d.initializer.expression.text) &&
      !lexicalBinding(d.initializer.expression),
    issue: issueAt(
      d,
      "has no matching initializer for " + label + " with the same inputs and registration order",
    ),
  };
}

function fixtureFunction(node: ts.Expression) {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  if (!ts.isIdentifier(node)) return false;
  const d = lexicalBinding(node);
  if (!d) return false;
  if (ts.isImportSpecifier(d)) return !!importIdentity(node, d);
  if (!localValue(d)) return false;
  return (
    ts.isFunctionDeclaration(d) ||
    (ts.isVariableDeclaration(d) &&
      d.end < node.pos &&
      !!d.initializer &&
      (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)))
  );
}

// A fresh plain object can have one of its own function properties
// initialized immediately after declaration. Include the complete literal,
// the write and the function's captures in the ordered setup comparison.
// Do not generalize this to setters, computed keys or assignments on aliases.
export function fixtureAssignment(expr: ts.Expression) {
  if (
    !ts.isBinaryExpression(expr) ||
    expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(expr.left) ||
    !ts.isIdentifier(expr.left.expression) ||
    !fixtureFunction(expr.right) ||
    !ts.isExpressionStatement(expr.parent) ||
    !ts.isSourceFile(expr.parent.parent)
  )
    return;
  const decl = lexicalBinding(expr.left.expression);
  if (
    !decl ||
    !ts.isVariableDeclaration(decl) ||
    !localValue(decl) ||
    !decl.initializer ||
    !ts.isObjectLiteralExpression(decl.initializer) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    decl.parent.declarations.length !== 1
  )
    return;
  const names = new Set<string>();
  for (const p of decl.initializer.properties) {
    if (
      !ts.isPropertyAssignment(p) ||
      !ts.isIdentifier(p.name) ||
      p.name.text === "__proto__" ||
      names.has(p.name.text) ||
      !(ts.isArrowFunction(p.initializer) || ts.isFunctionExpression(p.initializer))
    )
      return;
    names.add(p.name.text);
  }
  const stmts = expr.parent.parent.statements;
  const i = stmts.indexOf(expr.parent);
  if (
    !names.has(expr.left.name.text) ||
    stmts[i - 1] !== decl.parent.parent ||
    stmts
      .slice(0, i - 1)
      .some(
        (s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && testName(s.expression),
      )
  )
    return;
  return boundKey(expr);
}

// Keep opaque actions in the ordered comparison. Matching syntax and bindings
// can establish a possible relocation, but cannot prove what the action does.
export function inlineEffect(node: ts.VariableDeclaration | ts.ExpressionStatement, position: number) {
  if (ts.isVariableDeclaration(node) && indices.get(node.getSourceFile())?.construction.has(node)) return;
  const expression = ts.isVariableDeclaration(node) ? node.initializer : node.expression;
  if (!expression) return;
  // Even an identifier can invoke a getter or iterator when destructured.
  if (
    passive(expression) &&
    (!ts.isVariableDeclaration(node) || ts.isIdentifier(node.name) || literalFields(node.name, expression))
  )
    return;
  if (ts.isVariableDeclaration(node)) {
    const step = fixtureInitializer(node, position);
    if (step) return step;
  }
  const label =
    ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? " for " + node.name.text : "";
  return {
    position,
    key: digest(["inline", ts.isVariableDeclaration(node) ? valueKey(node) : boundKey(node)]),
    issue: issueAt(
      node,
      ts.isVariableDeclaration(node)
        ? "has an unverified initializer" + label
        : "has an unverified setup action",
    ),
    opaque: true,
  };
}

// One instance per side of a single change. No resolver, filesystem access
// or target code is involved. Only modules needed for setup are parsed.
export class HookSources {
  private readonly files = new Map<string, ts.SourceFile>();
  private readonly modules = new Map<string, ModuleSetup>();
  private readonly fixtures = new WeakMap<ts.ImportSpecifier, Fixture>();
  readonly forwarded = new WeakMap<ts.ImportSpecifier, string>();
  private readonly returned = new WeakMap<ts.Node, Fixture>();
  private readonly consumers = new WeakSet<ts.SourceFile>();
  readonly construction = new WeakSet<ts.VariableDeclaration>();
  private readonly resolved = new Map<string, string[]>();
  private readonly installers = new Map<string, Installer | undefined>();
  private readonly uses = new WeakMap<ts.SourceFile, Map<ts.Node, number>>();
  hasAliases = false;
  constructor(
    private readonly texts: Map<string, string>,
    private readonly candidate: (path: string) => boolean,
    private readonly support: ReadonlySet<string>,
    private readonly standalone: boolean,
  ) {}

  cached(path: string) {
    return this.files.get(path);
  }

  // The text check is only a fast negative. A comment containing "before",
  // "after" or "mock" cannot turn production code into a test fixture.
  hasSetup(path: string) {
    const text = this.texts.get(path);
    if (
      !text ||
      !/\b(?:(?:before|after)(?:Each|All)?|mock|doMock|hoisted|stubEnv|stubGlobal|useFakeTimers|useRealTimers|unmock|doUnmock|mockRequire|doMockRequire)\b/.test(
        text,
      )
    )
      return false;
    // Hook installers are resolved separately at their call sites. Merely
    // exporting one does not cause the hooks inside it to run on import.
    const seen = new Set<ts.Node>();
    function invoked(expr: ts.Expression): boolean {
      while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
      if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return registers(expr.body);
      if (!ts.isIdentifier(expr)) return false;
      const decl = lexicalBinding(expr);
      if (!decl || !localValue(decl)) return false;
      const body = installerBody(decl)?.body;
      return !!body && registers(body);
    }
    function registers(n: ts.Node): boolean {
      if (ts.isFunctionLike(n) || seen.has(n)) return false;
      seen.add(n);
      // Calls through another function are plausible setup, but only the
      // direct registrations in module() can be used to prove equivalence.
      if (
        ts.isCallExpression(n) &&
        (registrationKey(n) || invoked(n.expression) || n.arguments.some(invoked))
      )
        return true;
      return !!n.forEachChild(registers);
    }
    return registers(this.parse(path));
  }

  parse(path: string) {
    let file = this.files.get(path);
    if (!file) {
      file = parseSource(path, this.texts.get(path)!);
      this.files.set(path, file);
      indices.set(file, this);
    }
    return file;
  }

  fixture(binding: ts.ImportSpecifier) {
    return this.fixtures.get(binding);
  }

  factoryInput(id: ts.Identifier, binding: ts.Node) {
    return this.returned.get(id) ?? this.returned.get(binding);
  }

  // A suite-local helper may close over another named fixture in the split.
  // Outside a construction, preserve the normal imported binding identity.
  factoryCapture(binding: ts.ImportSpecifier) {
    return this.consumers.has(binding.getSourceFile()) ? this.fixture(binding) : undefined;
  }

  private resolve(base: string) {
    if (!this.resolved.has(base)) {
      const matches = [...hookModulePaths(base)].filter((p) => this.texts.has(p) && isSource(p));
      this.resolved.set(base, matches);
    }
    return this.resolved.get(base)!;
  }

  private references(source: ts.SourceFile) {
    let uses = this.uses.get(source);
    if (!uses) {
      const counts = new Map<ts.Node, number>();
      this.uses.set(source, counts);
      uses = counts;
      function count(n: ts.Node) {
        if (ts.isImportDeclaration(n) || ts.isTypeNode(n) || ts.isExportDeclaration(n)) return;
        if (reference(n)) {
          const d = lexicalBinding(n);
          if (d && ts.isImportSpecifier(d)) counts.set(d, (counts.get(d) ?? 0) + 1);
        }
        n.forEachChild(count);
      }
      count(source);
    }
    return uses;
  }

  // Export lists may precede their local declarations. Resolve those names
  // after the scan, without following re-exports or evaluating the module.
  private module(path: string) {
    const known = this.modules.get(path);
    if (known) return known;
    const source = this.parse(path);
    const keys: string[] = [],
      initializers: FixtureInitializer[] = [],
      locals = new Map<string, Fixture>(),
      imports = new Map<string, string>(),
      forwards = new Map<string, string>(),
      values = new Map<string, Fixture>(),
      unsafe = new Map<ts.Node, string>(),
      exports: ts.ExportSpecifier[] = [];
    const error = (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics?.[0];
    let issue =
      error &&
      path +
        ":" +
        (source.getLineAndCharacterOfPosition(error.start ?? 0).line + 1) +
        " contains a parse error.";
    const expose = (name: ts.ModuleExportName, item?: Fixture) => {
      if (!item) issue ??= issueAt(name, "exports a value without a verified local declaration");
      else if (values.has(name.text)) issue ??= issueAt(name, "has a duplicate export");
      else values.set(name.text, item);
    };
    const declare = (value: Value, name: ts.BindingName | undefined, visible: boolean) => {
      if (!name || !ts.isIdentifier(name) || locals.has(name.text)) {
        issue ??= issueAt(value, "has an ambiguous fixture declaration");
        return;
      }
      const item = { name, value };
      locals.set(name.text, item);
      if (visible) expose(name, item);
    };
    for (const stmt of source.statements) {
      if (ts.isImportDeclaration(stmt)) {
        if (!runtimeImport(stmt)) continue;
        const spec = stmt.moduleSpecifier;
        if (!ts.isStringLiteral(spec)) issue ??= issueAt(stmt, "has an unresolved side-effect import");
        else if (relative(spec.text) && this.resolve(posix.join(posix.dirname(path), spec.text)).length)
          issue ??= issueAt(stmt, "imports another changed module, possibly through a cycle");
        else if (
          !stmt.importClause ||
          (relative(spec.text) && /\.(?:testing|setup)(?:\.[cm]?[jt]sx?)?$/.test(spec.text))
        )
          initializers.push(externalSetup(stmt, origin(source, spec.text).module, keys.length));
        else if (
          !stmt.attributes &&
          stmt.importClause.namedBindings &&
          ts.isNamedImports(stmt.importClause.namedBindings)
        ) {
          // A local export list may forward a named binding. Preserve the
          // original module and export, even across aliases and directories.
          for (const binding of stmt.importClause.namedBindings.elements) {
            const identity = importIdentity(binding.name, binding);
            if (!identity) continue;
            if (imports.has(binding.name.text)) issue ??= issueAt(binding, "has a duplicate import");
            imports.set(binding.name.text, identity);
          }
        }
      } else if (ts.isExportDeclaration(stmt)) {
        if (typeOnlyExport(stmt)) continue;
        const spec = stmt.moduleSpecifier;
        if (
          spec &&
          ts.isStringLiteral(spec) &&
          (!relative(spec.text) || !this.resolve(posix.join(posix.dirname(path), spec.text)).length)
        )
          initializers.push(externalSetup(stmt, origin(source, spec.text).module, keys.length));
        else if (spec || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause))
          issue ??= issueAt(stmt, "has an unresolved re-export");
        else for (const spec of stmt.exportClause.elements) if (!spec.isTypeOnly) exports.push(spec);
      } else if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
        const key = fixtureAssignment(stmt.expression);
        if (key) keys.push(key);
        else issue ??= issueAt(stmt, "has an unverified assignment to a fixture");
      } else if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
        const key = registrationKey(stmt.expression);
        if (key) keys.push(key);
        else {
          const step = inlineEffect(stmt, keys.length);
          if (step) initializers.push(step);
        }
      } else if (
        (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
        localValue(stmt) &&
        !has(stmt, ts.SyntaxKind.DefaultKeyword)
      ) {
        declare(stmt, stmt.name, exported(stmt));
      } else if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          const key = initializedMock(d);
          if (key) keys.push(key);
          const step = !key && inlineEffect(d, keys.length);
          if (step) initializers.push(step);
          if (mutableSlot(d) && writtenOutsideHooks(d))
            unsafe.set(d, issueAt(d, "has a fixture reassigned outside the compared hooks"));
          const fields = localValue(d) || mutableSlot(d) ? [d.name] : fixtureFields(d);
          if (!fields) issue ??= issueAt(d, "has an unsupported or reassigned fixture declaration");
          else for (const name of fields) declare(d, name, exported(stmt));
        }
      } else if (
        !ts.isInterfaceDeclaration(stmt) &&
        !ts.isTypeAliasDeclaration(stmt) &&
        !ts.isEmptyStatement(stmt)
      )
        issue ??= issueAt(
          stmt,
          ts.isIfStatement(stmt)
            ? "has a conditional setup statement"
            : "has an unsupported top-level " + ts.SyntaxKind[stmt.kind],
        );
    }
    for (const spec of exports) {
      const local = (spec.propertyName ?? spec.name).text;
      const identity = imports.get(local);
      if (forwards.has(spec.name.text) || values.has(spec.name.text))
        issue ??= issueAt(spec, "has a duplicate export");
      else if (identity && !locals.has(local)) forwards.set(spec.name.text, identity);
      else if (identity) issue ??= issueAt(spec, "has an ambiguous imported binding");
      else expose(spec.name, locals.get(local));
    }
    issue ??= stateIssues(source, unsafe, values);
    const item = { source, values, forwards, keys, initializers, issue };
    this.modules.set(path, item);
    return item;
  }

  private factory(source: ts.SourceFile) {
    if (!this.standalone) return;
    const call = firstConstruction(source);
    const ref = call && namedImport(call.name);
    if (!call || !ref?.local) return;
    const paths = this.resolve(ref.module);
    const path = paths[0];
    if (!path || paths.length !== 1 || path === source.fileName) return;
    const mod = this.module(path);
    const fn = mod.values.get(ref.name)?.value;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body) return;
    // Once the called export is known to register hooks, unsupported shapes
    // must not fall through as ordinary passive imports on both sides.
    function registers(n: ts.Node): boolean {
      if (ts.isFunctionLike(n)) return false;
      if (
        ts.isCallExpression(n) &&
        ts.isIdentifier(n.expression) &&
        names.test(frameworkName(n.expression))
      )
        return true;
      return !!n.forEachChild(registers);
    }
    if (!registers(fn.body)) return;
    const invalid = { invalid: issueAt(call.name, "calls an unsupported setup construction") };
    if (
      mod.issue ||
      mod.keys.length ||
      !factoryBody(fn.body) ||
      this.references(source).get(ref.decl) !== 1
    )
      return invalid;
    const result = factoryBindings(call.declaration, fn.body);
    if (!result) return invalid;
    const keys: string[] = [];
    const initializers: FixtureInitializer[] = [];
    for (const stmt of fn.body.statements.slice(0, -1)) {
      if (ts.isExpressionStatement(stmt) && deferredHook(stmt.expression)) {
        keys.push(registrationKey(stmt.expression)!);
      } else if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          if (!localValue(d) && !hookState(d)) return invalid;
          const step = inlineEffect(d, keys.length);
          if (step) initializers.push(step);
        }
      } else if (
        !ts.isFunctionDeclaration(stmt) &&
        !ts.isTypeAliasDeclaration(stmt) &&
        !ts.isInterfaceDeclaration(stmt) &&
        !ts.isEmptyStatement(stmt)
      )
        return invalid;
    }
    if (!keys.length) return invalid;
    const fields = new Map<ts.Node, Fixture>();
    for (const [node, name] of [...result.members, ...result.bindings]) {
      const value = lexicalBinding(name);
      if (!value || (!localValue(value) && !hookState(value))) return invalid;
      fields.set(node, { name, value });
    }
    for (const [node, field] of fields) this.returned.set(node, field);
    this.consumers.add(source);
    for (const d of result.skip) this.construction.add(d);
    this.hasAliases ||= result.members.size > 0;
    return {
      target: ref.module,
      keys,
      initializers,
      issue: issueAt(call.name, "constructs setup in a returned fixture scope"),
    };
  }

  imports(source: ts.SourceFile) {
    const seen = new Set<string>();
    const unresolved = new Map<string, ts.ImportDeclaration>();
    let fixtures = false;
    const called = new Set<string>();
    const setup = this.factory(source);
    const factory = setup && !("invalid" in setup) ? setup : undefined;
    if (factory) called.add(factory.target);
    for (const step of source.statements) {
      if (!ts.isExpressionStatement(step) || !ts.isCallExpression(step.expression)) continue;
      const call = step.expression;
      if (!ts.isIdentifier(call.expression) || call.arguments.length) continue;
      const ref = namedImport(call.expression);
      if (ref?.local && this.lookup(call, ref)) called.add(ref.module);
    }
    const keys: string[] = [],
      installers: ts.SourceFile[] = [],
      initializers: FixtureInitializer[] = [];
    let issue = setup && "invalid" in setup ? setup.invalid : undefined;
    for (const stmt of source.statements) {
      if (
        ts.isExportDeclaration(stmt) &&
        !typeOnlyExport(stmt) &&
        stmt.moduleSpecifier &&
        ts.isStringLiteral(stmt.moduleSpecifier)
      ) {
        const target = origin(source, stmt.moduleSpecifier.text);
        if (!target.local || !this.resolve(target.module).length)
          initializers.push(externalSetup(stmt, target.module, keys.length));
        else issue ??= issueAt(stmt, "has an unresolved re-export from a changed module");
        continue;
      }
      if (
        !ts.isImportDeclaration(stmt) ||
        !runtimeImport(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier)
      )
        continue;
      const spec = stmt.moduleSpecifier.text;
      if (!relative(spec)) {
        // A package import in a test is relevant when comparing a setup
        // extraction. It alone does not identify a shared setup module.
        if (!stmt.importClause)
          initializers.push({ ...externalSetup(stmt, spec, keys.length), inlineImport: true });
        continue;
      }
      const base = posix.join(posix.dirname(source.fileName), spec);
      const paths = this.resolve(base);
      const clause = stmt.importClause;
      if (paths.length !== 1 || paths[0] === source.fileName) {
        if (
          !paths.length &&
          (!clause || /\.(?:testing|setup)(?:\.[cm]?[jt]sx?)?$/.test(spec)) &&
          ![...hookModulePaths(base)].some((p) => this.candidate(p))
        ) {
          // The module may be unchanged and outside this diff. Account for
          // its position and resolved path without claiming to know its hooks.
          initializers.push(externalSetup(stmt, base, keys.length));
        } else if (
          !clause ||
          paths.length ||
          [...hookModulePaths(base)].some((p) => this.candidate(p)) ||
          /\.(?:testing|setup)(?:\.[cm]?[jt]sx?)?$/.test(spec)
        )
          issue ??= issueAt(
            stmt,
            paths.length > 1
              ? "matches multiple changed setup modules"
              : paths.length
                ? "imports its own setup"
                : "has no matching setup module in the changed files",
          );
        else if (!unresolved.has(base)) unresolved.set(base, stmt);
        continue;
      }
      const path = paths[0]!;
      if (clause && !this.candidate(path) && !called.has(base)) {
        const setup = /\.(?:testing|setup)\./.test(path);
        if (!setup && !this.support.has(path)) continue;
        const helper = this.module(path);
        // Only follow passive support files through used named exports.
        // Their full declaration keys, captures and table data must match.
        if (
          !setup &&
          (helper.issue ||
            helper.initializers.length ||
            clause.name ||
            !clause.namedBindings ||
            !ts.isNamedImports(clause.namedBindings) ||
            !clause.namedBindings.elements.some((b) => !b.isTypeOnly && this.references(source).has(b)))
        )
          continue;
        issue ??= helper.issue;
        if (!helper.initializers.length && !helper.values.size && !helper.forwards.size) continue;
      }
      const module = this.module(path);
      issue ??= module.issue;
      if (clause) {
        const names = clause.namedBindings;
        if (!names || !ts.isNamedImports(names) || clause.name) {
          issue ??= issueAt(stmt, "uses a default or namespace import for setup");
          continue;
        }
        const uses = this.references(source);
        let loaded = false;
        for (const binding of names.elements) {
          if (binding.isTypeOnly || !uses.has(binding)) continue;
          const name = (binding.propertyName ?? binding.name).text;
          const forward = module.forwards.get(name);
          if (forward) {
            loaded = true;
            this.forwarded.set(binding, forward);
            continue;
          }
          const value = module.values.get(name);
          if (!value) {
            issue ??= issueAt(binding, "imports a value with no verified export in " + path);
            continue;
          }
          issue ??= value.issue;
          loaded = true;
          fixtures = true;
          this.fixtures.set(binding, value);
          if (value.name.text !== binding.name.text) this.hasAliases = true;
        }
        if (!loaded) {
          issue ??= issueAt(stmt, "does not use a verified runtime binding from " + path);
          continue;
        }
      } else if (!module.keys.length && !module.initializers.length)
        issue ??= issueAt(stmt, "loads " + path + " without a verified registration");
      if (seen.has(path)) continue;
      seen.add(path);
      for (const step of module.initializers)
        initializers.push({ ...step, position: keys.length + step.position });
      keys.push(...module.keys);
      if (module.keys.length && !module.issue && !module.initializers.some((s) => s.opaque))
        installers.push(module.source);
    }
    if (factory) {
      for (const step of factory.initializers)
        initializers.push({ ...step, position: keys.length + step.position });
      keys.push(...factory.keys);
    }
    return {
      keys,
      installers,
      initializers,
      issue,
      fixtures,
      unresolved,
      factory: factory?.issue,
      factoryOnlyHooks: !!factory && keys.length === factory.keys.length,
    };
  }

  private read(path: string, name: string): Installer | undefined {
    const module = this.module(path);
    const fixture = module.values.get(name);
    if (module.issue || !fixture || fixture.issue || !localValue(fixture.value)) return;
    const value = fixture.value;
    const fn = installerBody(value);
    if (
      !fn?.body ||
      !ts.isBlock(fn.body) ||
      fn.parameters.length ||
      fn.asteriskToken ||
      has(fn, ts.SyntaxKind.AsyncKeyword)
    )
      return;
    const keys: string[] = [];
    for (const stmt of fn.body.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return;
      const key = registrationKey(stmt.expression);
      if (!key) return;
      keys.push(key);
    }
    if (keys.length) return { source: module.source, keys };
    return;
  }

  lookup(call: ts.CallExpression, ref: NonNullable<ReturnType<typeof namedImport>>) {
    const paths = this.resolve(ref.module);
    const path = paths[0],
      source = call.getSourceFile();
    if (
      paths.length !== 1 ||
      !path ||
      source.fileName === path ||
      call.questionDotToken ||
      call.arguments.length
    )
      return;
    if (this.references(source).get(ref.decl) !== 1) return;
    const id = JSON.stringify([path, ref.name]);
    if (!this.installers.has(id)) this.installers.set(id, this.read(path, ref.name));
    return this.installers.get(id);
  }
}

export function importedSetup(file: ts.SourceFile) {
  return indices.get(file)?.imports(file) ?? emptyImport;
}

export function hookRegistration(
  call: ts.CallExpression,
): { keys: string[]; installer?: ts.SourceFile; issue?: string } | undefined {
  const key = registrationKey(call);
  if (key) return { keys: [key] };
  if (!ts.isIdentifier(call.expression) || call.arguments.length) return;
  const ref = namedImport(call.expression);
  if (!ref?.local) return;
  const resolved = indices.get(call.getSourceFile())?.lookup(call, ref);
  if (resolved) return { keys: resolved.keys, installer: resolved.source };
  return {
    keys: [JSON.stringify(["unknown", ref.module, ref.name])],
    issue: issueAt(call, "calls an imported function that cannot be verified as a hook installer"),
  };
}
