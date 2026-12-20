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
function namedImport(id: ts.Identifier) {
  const decl = lexicalBinding(id);
  if (!decl || !ts.isImportSpecifier(decl) || decl.isTypeOnly || decl.parent.parent.isTypeOnly) return;
  const spec = decl.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(spec)) return;
  const local = relative(spec.text);
  const module = local ? posix.join(posix.dirname(id.getSourceFile().fileName), spec.text) : spec.text;
  return { decl, module, local, name: (decl.propertyName ?? decl.name).text };
}

export function importIdentity(id: ts.Identifier) {
  const ref = namedImport(id);
  return ref && JSON.stringify([ref.local, ref.module, ref.name]);
}

// An extracted fixture is still the same input if its declaration and the
// values it closes over agree. Compare references by binding, never by
// evaluating an initializer or following imports outside the changed files.
type Value = ts.VariableDeclaration | ts.FunctionDeclaration;
function localValue(node: ts.Node): node is Value {
  if (ts.isFunctionDeclaration(node)) return !!node.body && ts.isSourceFile(node.parent);
  return (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    !!node.initializer &&
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & ts.NodeFlags.Const) &&
    ts.isVariableStatement(node.parent.parent) &&
    ts.isSourceFile(node.parent.parent.parent)
  );
}

function hoistedNames(decl: ts.VariableDeclaration) {
  const init = decl.initializer;
  if (
    !ts.isObjectBindingPattern(decl.name) ||
    !ts.isVariableDeclarationList(decl.parent) ||
    !(decl.parent.flags & ts.NodeFlags.Const) ||
    !ts.isVariableStatement(decl.parent.parent) ||
    !ts.isSourceFile(decl.parent.parent.parent) ||
    !init ||
    !ts.isCallExpression(init) ||
    !ts.isPropertyAccessExpression(init.expression) ||
    init.expression.name.text !== "hoisted" ||
    !ts.isIdentifier(init.expression.expression) ||
    !/^(?:rstest|rs|vi)$/.test(frameworkName(init.expression.expression))
  )
    return;
  const fields: string[] = [];
  for (const part of decl.name.elements) {
    if (
      !ts.isIdentifier(part.name) ||
      part.initializer ||
      part.dotDotDotToken ||
      (part.propertyName && !ts.isIdentifier(part.propertyName))
    )
      return;
    fields.push(part.name.text);
  }
  return fields;
}

function hoistedKey(binding: ts.Node, name: string, depth = 0) {
  const parent = ts.isBindingElement(binding) ? binding.parent.parent : binding;
  if (ts.isVariableDeclaration(parent) && hoistedNames(parent)?.includes(name))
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
  const key = boundKey(decl, depth);
  valueKeys.set(decl, key);
  return key;
}

function boundKey(node: ts.Node, depth = 0) {
  const bindings = new Map<ts.Node, ts.Node | null>();
  let dynamic = false;
  if (ts.isFunctionDeclaration(node)) {
    for (const m of node.modifiers ?? []) if (m.kind === ts.SyntaxKind.ExportKeyword) bindings.set(m, null);
  }
  visit(node, (n) => {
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
          const local = relative(arg.text);
          const name = local ? posix.join(posix.dirname(n.getSourceFile().fileName), arg.text) : arg.text;
          bindings.set(arg, ts.factory.createStringLiteral(JSON.stringify([local, name])));
        } else if (!arg || !ts.isCallExpression(arg) || arg.expression.kind !== ts.SyntaxKind.ImportKeyword)
          dynamic = true;
      }
    }
    if (!reference(n)) return;
    const decl = lexicalBinding(n);
    if (!decl || (decl.pos >= node.pos && decl.end <= node.end)) return;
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
        const local = relative(spec.text);
        const module = local ? posix.join(posix.dirname(n.getSourceFile().fileName), spec.text) : spec.text;
        bindings.set(
          n.parent,
          ts.factory.createStringLiteral(JSON.stringify([local, module, n.parent.name.text])),
        );
        return;
      }
    }
    // A hoisted mock can bind several names. Keep the complete pattern and
    // the selected name so changes to either the producer or a field count.
    const hoisted = hoistedKey(decl, n.text, depth + 1);
    if (hoisted) {
      bindings.set(n, ts.factory.createStringLiteral(hoisted));
      return;
    }
    const key = localValue(decl)
      ? valueKey(decl, depth + 1)
      : (importIdentity(n) ?? JSON.stringify([n.getSourceFile().fileName, n.text, syntaxKey(decl)]));
    bindings.set(n, ts.factory.createStringLiteral(key));
  });
  const syntax = syntaxKey(node, undefined, bindings);
  return dynamic ? digest([syntax, posix.dirname(node.getSourceFile().fileName)]) : digest(syntax);
}

export function fixtureKey(id: ts.Identifier, binding: ts.Node, includeLocal: boolean) {
  if (includeLocal && localValue(binding)) return valueKey(binding);
  if (includeLocal && ts.isBindingElement(binding)) return hoistedKey(binding, id.text);
  if (!ts.isImportSpecifier(binding)) return;
  const decl = indices.get(id.getSourceFile())?.fixture(binding);
  return decl && (hoistedKey(decl, (binding.propertyName ?? binding.name).text) ?? valueKey(decl));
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
    if (
      d &&
      ts.isImportSpecifier(d) &&
      d.propertyName &&
      source.fixture(d) &&
      !ts.isShorthandPropertyAssignment(n.parent)
    )
      names.set(n, d.propertyName);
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

type ModuleSetup = Installer & { values: Map<string, Value>; uncertain: boolean };
const emptyImport = {
  keys: [] as string[],
  installers: [] as ts.SourceFile[],
  uncertain: false,
  unresolved: "[]",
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

// One instance per side of a single change. No resolver, filesystem access
// or target code is involved. Only modules needed for setup are parsed.
export class HookSources {
  private readonly files = new Map<string, ts.SourceFile>();
  private readonly modules = new Map<string, ModuleSetup>();
  private readonly fixtures = new WeakMap<ts.ImportSpecifier, Value>();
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

  // Only unconditional registrations and explicit, statically bound exports
  // participate. An opaque side effect, re-export or another changed import
  // can invalidate this one-hop proof, including a cycle back into a test.
  private module(path: string) {
    const known = this.modules.get(path);
    if (known) return known;
    const source = this.parse(path);
    const keys: string[] = [],
      values = new Map<string, Value>();
    let uncertain = !!(source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics?.length;
    const expose = (value: Value) => {
      if (!value.name || !ts.isIdentifier(value.name) || values.has(value.name.text)) uncertain = true;
      else values.set(value.name.text, value);
    };
    for (const stmt of source.statements) {
      if (ts.isImportDeclaration(stmt)) {
        if (!runtimeImport(stmt)) continue;
        const spec = stmt.moduleSpecifier;
        if (
          !stmt.importClause ||
          !ts.isStringLiteral(spec) ||
          (relative(spec.text) && this.resolve(posix.join(posix.dirname(path), spec.text)).length)
        )
          uncertain = true;
      } else if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
        const key = registrationKey(stmt.expression);
        if (key) keys.push(key);
        else uncertain = true;
      } else if (
        ts.isFunctionDeclaration(stmt) &&
        localValue(stmt) &&
        !has(stmt, ts.SyntaxKind.DefaultKeyword)
      ) {
        if (exported(stmt)) expose(stmt);
      } else if (ts.isVariableStatement(stmt)) {
        for (const d of stmt.declarationList.declarations) {
          const key = initializedMock(d);
          if (key) keys.push(key);
          if (!localValue(d)) {
            const fields = key && hoistedNames(d);
            if (!fields) uncertain = true;
            else if (exported(stmt))
              for (const name of fields) {
                if (values.has(name)) uncertain = true;
                else values.set(name, d);
              }
          } else {
            if (exported(stmt)) expose(d);
            if (!key && !passive(d.initializer!)) uncertain = true;
          }
        }
      } else if (
        !ts.isInterfaceDeclaration(stmt) &&
        !ts.isTypeAliasDeclaration(stmt) &&
        !ts.isEmptyStatement(stmt) &&
        !(ts.isExportDeclaration(stmt) && stmt.isTypeOnly)
      )
        uncertain = true;
    }
    const item = { source, values, keys, uncertain };
    this.modules.set(path, item);
    return item;
  }

  imports(source: ts.SourceFile) {
    const seen = new Set<string>();
    const unresolved = new Set<string>();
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
      installers: ts.SourceFile[] = [];
    let uncertain = false;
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
          uncertain = true;
        else unresolved.add(base);
        continue;
      }
      const path = paths[0]!;
      if (clause && !this.candidate(path) && !called.has(base)) {
        if (/\.(?:testing|setup)\./.test(path) && this.module(path).uncertain) uncertain = true;
        continue;
      }
      const module = this.module(path);
      if (module.uncertain) uncertain = true;
      if (clause) {
        const names = clause.namedBindings;
        if (!names || !ts.isNamedImports(names) || clause.name) {
          uncertain = true;
          continue;
        }
        const uses = this.references(source);
        let loaded = false;
        for (const binding of names.elements) {
          if (binding.isTypeOnly || !uses.has(binding)) continue;
          const value = module.values.get((binding.propertyName ?? binding.name).text);
          if (!value) {
            uncertain = true;
            continue;
          }
          loaded = true;
          fixtures = true;
          this.fixtures.set(binding, value);
          if (binding.propertyName) this.hasAliases = true;
        }
        if (!loaded) {
          uncertain = true;
          continue;
        }
      } else if (!module.keys.length) uncertain = true;
      if (seen.has(path)) continue;
      seen.add(path);
      keys.push(...module.keys);
      if (module.keys.length && !module.uncertain) installers.push(module.source);
    }
    return { keys, installers, uncertain, fixtures, unresolved: JSON.stringify([...unresolved].sort()) };
  }

  private read(path: string, name: string): Installer | undefined {
    const module = this.module(path);
    const value = module.values.get(name);
    if (module.uncertain || !value) return;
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
): { keys: string[]; installer?: ts.SourceFile; uncertain?: boolean } | undefined {
  const key = registrationKey(call);
  if (key) return { keys: [key] };
  if (!ts.isIdentifier(call.expression) || call.arguments.length) return;
  const ref = namedImport(call.expression);
  if (!ref?.local) return;
  const resolved = indices.get(call.getSourceFile())?.lookup(call, ref);
  if (resolved) return { keys: resolved.keys, installer: resolved.source };
  return { keys: [JSON.stringify(["unknown", ref.module, ref.name])], uncertain: true };
}
