import { posix } from "node:path";
import ts from "typescript";
import { digest } from "../core.js";
import {
  exported,
  frameworkName,
  has,
  isSource,
  lexicalBinding,
  parseSource,
  syntaxKey,
  visit,
} from "./syntax.js";

type Installer = { source: ts.SourceFile; keys: string[] };
const indices = new WeakMap<ts.SourceFile, HookSources>();
const names = /^(before|after)(Each|All)?$/;
const extensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

// Scoped scans must consider every changed candidate, including a second
// file that would make an otherwise unique import ambiguous.
export function hookModulePaths(base: string) {
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  return new Set([base, ...extensions.flatMap((ext) => [stem + ext, stem + "/index" + ext])]);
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
type Value = ts.VariableDeclaration | ts.FunctionDeclaration;
type Fixture = { value: Value; name: ts.Identifier };
function moduleVariable(node: ts.Node, flag: ts.NodeFlags): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & flag) &&
    ts.isVariableStatement(node.parent.parent) &&
    ts.isSourceFile(node.parent.parent.parent)
  );
}
function localValue(node: ts.Node): node is Value {
  if (ts.isFunctionDeclaration(node)) return !!node.body && ts.isSourceFile(node.parent);
  return moduleVariable(node, ts.NodeFlags.Const) && ts.isIdentifier(node.name) && !!node.initializer;
}

// A hook can own a mutable slot (for example a handle created before each
// test). Only its declaration and writes inside direct hooks travel with it.
// Do not treat assignments in tests, guards or other functions as equivalent.
const untrackedWrites = new WeakMap<ts.SourceFile, Set<ts.Node>>();
function writtenOutsideHooks(decl: ts.VariableDeclaration) {
  const file = decl.getSourceFile();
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

function hookState(node: ts.Node): node is ts.VariableDeclaration {
  return (
    moduleVariable(node, ts.NodeFlags.Let) &&
    ts.isIdentifier(node.name) &&
    (!node.initializer || passive(node.initializer)) &&
    !writtenOutsideHooks(node)
  );
}

function fixtureFields(decl: ts.VariableDeclaration) {
  const init = decl.initializer;
  if (!ts.isObjectBindingPattern(decl.name) || !moduleVariable(decl, ts.NodeFlags.Const) || !init) return;
  const hoisted =
    ts.isCallExpression(init) &&
    ts.isPropertyAccessExpression(init.expression) &&
    init.expression.name.text === "hoisted" &&
    ts.isIdentifier(init.expression.expression) &&
    /^(?:rstest|rs|vi)$/.test(frameworkName(init.expression.expression));
  if (!hoisted && !comparableFactory(init)) return;
  const fields: ts.Identifier[] = [];
  for (const part of decl.name.elements) {
    if (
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
  const key = ts.isVariableDeclaration(decl) && hookState(decl) ? digest(["let", syntax]) : syntax;
  valueKeys.set(decl, key);
  return key;
}

function boundKey(node: ts.Node, depth = 0) {
  const bindings = new Map<ts.Node, ts.Node | null>();
  let directory = false,
    file = false;
  if (ts.isFunctionDeclaration(node)) {
    for (const m of node.modifiers ?? []) if (m.kind === ts.SyntaxKind.ExportKeyword) bindings.set(m, null);
  }
  visit(node, (n) => {
    if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) {
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.name.text === "dirname") directory = true;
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
    const key =
      localValue(decl) || hookState(decl)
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

// Keep a local alias of a resolved fixture out of structural comparisons.
// Input keys above still distinguish different implementations.
export function moveSyntax(node: ts.Node, omit?: ts.Node | ReadonlySet<ts.Node>) {
  const source = indices.get(node.getSourceFile());
  if (!source?.hasAliases) return syntaxKey(node, omit);
  const names = new Map<ts.Node, ts.Node>();
  visit(node, (n) => {
    if (!reference(n)) return;
    const d = lexicalBinding(n);
    if (!d || !ts.isImportSpecifier(d) || ts.isShorthandPropertyAssignment(n.parent)) return;
    const fixture = source.fixture(d);
    if (fixture && fixture.name.text !== n.text) names.set(n, fixture.name);
  });
  return syntaxKey(node, omit, names);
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
  const fn = decl.initializer;
  if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return fn;
  return;
}

export type FixtureInitializer = { position: number; key: string; issue: string };
type ModuleSetup = Installer & {
  values: Map<string, Fixture>;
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
function comparableFactory(expr: ts.Expression): boolean {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr)
  )
    expr = expr.expression;
  if (!ts.isNewExpression(expr) && !ts.isCallExpression(expr)) return false;
  if (
    (ts.isCallExpression(expr) && (expr.questionDotToken || passive(expr))) ||
    expr.arguments?.some((arg) => !passive(arg))
  )
    return false;
  const target = expr.expression;
  const member = ts.isPropertyAccessExpression(target) && !target.questionDotToken ? target : undefined;
  const id = member?.expression ?? target;
  if (!ts.isIdentifier(id)) return false;
  const binding = lexicalBinding(id);
  if (binding) {
    return (
      !!importIdentity(id, binding) ||
      (ts.isNamespaceImport(binding) && !binding.parent.isTypeOnly && !!member)
    );
  }
  if (ts.isNewExpression(expr))
    return !member && /^(?:Map|Set|WeakMap|WeakSet|Date|URL|AbortController)$/.test(id.text);
  return !!member && id.text === "Symbol" && member.name.text === "for";
}

function fixtureInitializer(d: ts.VariableDeclaration, position: number): FixtureInitializer | undefined {
  if (!moduleVariable(d, ts.NodeFlags.Const) || !d.initializer || !comparableFactory(d.initializer)) return;
  const label = ts.isIdentifier(d.name) ? d.name.text : "the destructured fixture";
  return {
    position,
    key: valueKey(d),
    issue: issueAt(
      d,
      "has no matching initializer for " + label + " with the same inputs and registration order",
    ),
  };
}

// An opaque action cannot move into a verified helper. If it stays inline,
// keep it in the comparison so that deleting it cannot prove a clean split.
export function inlineEffect(node: ts.VariableDeclaration | ts.ExpressionStatement, position: number) {
  const expression = ts.isVariableDeclaration(node) ? node.initializer : node.expression;
  if (!expression || passive(expression)) return;
  if (ts.isVariableDeclaration(node)) {
    const step = fixtureInitializer(node, position);
    if (step) return step;
  }
  return {
    position,
    key: digest(["inline", boundKey(node)]),
    issue: issueAt(node, "has an unmatched inline setup action"),
  };
}

// One instance per side of a single change. No resolver, filesystem access
// or target code is involved. Only modules needed for setup are parsed.
export class HookSources {
  private readonly files = new Map<string, ts.SourceFile>();
  private readonly modules = new Map<string, ModuleSetup>();
  private readonly fixtures = new WeakMap<ts.ImportSpecifier, Fixture>();
  private readonly resolved = new Map<string, string[]>();
  private readonly installers = new Map<string, Installer | undefined>();
  private readonly uses = new WeakMap<ts.SourceFile, Map<ts.Node, number>>();
  hasAliases = false;
  constructor(
    private readonly texts: Map<string, string>,
    private readonly candidate: (path: string) => boolean,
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
      values = new Map<string, Fixture>(),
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
        if (!stmt.importClause || !ts.isStringLiteral(spec))
          issue ??= issueAt(stmt, "has an unresolved side-effect import");
        else if (relative(spec.text) && this.resolve(posix.join(posix.dirname(path), spec.text)).length)
          issue ??= issueAt(stmt, "imports another changed module, possibly through a cycle");
      } else if (ts.isExportDeclaration(stmt)) {
        if (stmt.isTypeOnly) continue;
        if (stmt.moduleSpecifier || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause))
          issue ??= issueAt(stmt, "has an unresolved re-export");
        else for (const spec of stmt.exportClause.elements) if (!spec.isTypeOnly) exports.push(spec);
      } else if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
        const key = registrationKey(stmt.expression);
        if (key) keys.push(key);
        else issue ??= issueAt(stmt, "calls a function outside a recognized hook or mock registration");
      } else if (
        ts.isFunctionDeclaration(stmt) &&
        localValue(stmt) &&
        !has(stmt, ts.SyntaxKind.DefaultKeyword)
      ) {
        declare(stmt, stmt.name, exported(stmt));
      } else if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          const key = initializedMock(d);
          if (key) keys.push(key);
          if (!key && d.initializer && !passive(d.initializer)) {
            const step = fixtureInitializer(d, keys.length);
            if (step) initializers.push(step);
            else {
              const name = ts.isIdentifier(d.name) ? " for " + d.name.text : "";
              issue ??= issueAt(d, "has an unverified initializer" + name);
            }
          }
          const fields = localValue(d) || hookState(d) ? [d.name] : fixtureFields(d);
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
    for (const spec of exports) expose(spec.name, locals.get((spec.propertyName ?? spec.name).text));
    const item = { source, values, keys, initializers, issue };
    this.modules.set(path, item);
    return item;
  }

  imports(source: ts.SourceFile) {
    const seen = new Set<string>();
    const unresolved = new Map<string, ts.ImportDeclaration>();
    let fixtures = false;
    const called = new Set<string>();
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
    let issue: string | undefined;
    for (const stmt of source.statements) {
      if (
        !ts.isImportDeclaration(stmt) ||
        !runtimeImport(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier)
      )
        continue;
      const spec = stmt.moduleSpecifier.text;
      if (!relative(spec)) continue;
      const base = posix.join(posix.dirname(source.fileName), spec);
      const paths = this.resolve(base);
      const clause = stmt.importClause;
      if (paths.length !== 1 || paths[0] === source.fileName) {
        if (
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
        if (!/\.(?:testing|setup)\./.test(path)) continue;
        const helper = this.module(path);
        issue ??= helper.issue;
        if (!helper.initializers.length) continue;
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
          const value = module.values.get((binding.propertyName ?? binding.name).text);
          if (!value) {
            issue ??= issueAt(binding, "imports a value with no verified export in " + path);
            continue;
          }
          loaded = true;
          fixtures = true;
          this.fixtures.set(binding, value);
          if (value.name.text !== binding.name.text) this.hasAliases = true;
        }
        if (!loaded) {
          issue ??= issueAt(stmt, "does not use a verified runtime binding from " + path);
          continue;
        }
      } else if (!module.keys.length)
        issue ??= issueAt(stmt, "loads " + path + " without a verified registration");
      if (seen.has(path)) continue;
      seen.add(path);
      for (const step of module.initializers)
        initializers.push({ ...step, position: keys.length + step.position });
      keys.push(...module.keys);
      if (module.keys.length && !module.issue) installers.push(module.source);
    }
    return {
      keys,
      installers,
      initializers,
      issue,
      fixtures,
      unresolved,
    };
  }

  private read(path: string, name: string): Installer | undefined {
    const module = this.module(path);
    const value = module.values.get(name)?.value;
    if (module.issue || !value || !localValue(value)) return;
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
