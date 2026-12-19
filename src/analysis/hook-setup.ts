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

function hookKey(call: ts.CallExpression) {
  if (
    !ts.isIdentifier(call.expression) ||
    call.questionDotToken ||
    !names.test(frameworkName(call.expression))
  )
    return;
  const bindings = new Map<ts.Node, ts.Node>();
  visit(call, (n) => {
    if (!ts.isIdentifier(n) || (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) return;
    const decl = lexicalBinding(n);
    if (!decl || (decl.pos >= call.pos && decl.end <= call.end)) return;
    const key = importIdentity(n) ?? JSON.stringify([n.getSourceFile().fileName, n.text, syntaxKey(decl)]);
    bindings.set(n, ts.factory.createStringLiteral(key));
  });
  return digest(syntaxKey(call, undefined, bindings));
}

// Match only a single, explicit export whose entire synchronous body is
// registrations. This also bounds the exception for a deleted helper file.
function installerBody(source: ts.SourceFile, name: string) {
  const statements = source.statements.filter((s) => !ts.isImportDeclaration(s));
  const declaration = statements[0];
  if (
    statements.length !== 1 ||
    !declaration ||
    !exported(declaration) ||
    has(declaration, ts.SyntaxKind.DefaultKeyword)
  )
    return;
  if (ts.isFunctionDeclaration(declaration) && declaration.name?.text === name) return declaration;
  if (
    !ts.isVariableStatement(declaration) ||
    !(declaration.declarationList.flags & ts.NodeFlags.Const) ||
    declaration.declarationList.declarations.length !== 1
  )
    return;
  const d = declaration.declarationList.declarations[0]!;
  if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) return;
  if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) return d.initializer;
  return;
}

// One instance per side of a single change. No resolver, filesystem access
// or target code is involved. Only modules needed for setup are parsed.
export class HookSources {
  private readonly files = new Map<string, ts.SourceFile>();
  private readonly resolved = new Map<string, string | undefined>();
  private readonly installers = new Map<string, Installer | undefined>();
  private readonly uses = new WeakMap<ts.SourceFile, Map<ts.Node, number>>();
  constructor(private readonly texts: Map<string, string>) {}

  cached(path: string) {
    return this.files.get(path);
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

  private resolve(base: string) {
    if (!this.resolved.has(base)) {
      const matches = [...hookModulePaths(base)].filter((p) => this.texts.has(p) && isSource(p));
      this.resolved.set(base, matches.length === 1 ? matches[0] : undefined);
    }
    return this.resolved.get(base);
  }

  private read(path: string, name: string): Installer | undefined {
    const source = this.parse(path);
    if (
      (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length
    )
      return;
    const fn = installerBody(source, name);
    if (
      !fn?.body ||
      !ts.isBlock(fn.body) ||
      fn.parameters.length ||
      fn.asteriskToken ||
      has(fn, ts.SyntaxKind.AsyncKeyword)
    )
      return;
    // An installer importing another changed local module could be part of
    // a cycle, re-export chain or changed dependency. Keep those for review.
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier;
      if (
        !stmt.importClause ||
        !ts.isStringLiteral(spec) ||
        (relative(spec.text) && this.resolve(posix.join(posix.dirname(path), spec.text)))
      )
        return;
    }
    const keys: string[] = [];
    for (const stmt of fn.body.statements) {
      if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return;
      const key = hookKey(stmt.expression);
      if (!key) return;
      keys.push(key);
    }
    if (keys.length) return { source, keys };
    return;
  }

  lookup(call: ts.CallExpression, ref: NonNullable<ReturnType<typeof namedImport>>) {
    const path = this.resolve(ref.module);
    const source = call.getSourceFile();
    if (!path || source.fileName === path || call.questionDotToken || call.arguments.length) return;
    let uses = this.uses.get(source);
    if (!uses) {
      uses = new Map();
      this.uses.set(source, uses);
      const counts = uses;
      visit(source, (n) => {
        if (!ts.isIdentifier(n) || ts.isImportSpecifier(n.parent)) return;
        const decl = lexicalBinding(n);
        if (decl && ts.isImportSpecifier(decl)) counts.set(decl, (counts.get(decl) ?? 0) + 1);
      });
    }
    if (uses.get(ref.decl) !== 1) return;
    const id = JSON.stringify([path, ref.name]);
    if (!this.installers.has(id)) this.installers.set(id, this.read(path, ref.name));
    return this.installers.get(id);
  }
}

export function hookRegistration(
  call: ts.CallExpression,
): { keys: string[]; installer?: ts.SourceFile; uncertain?: boolean } | undefined {
  const key = hookKey(call);
  if (key) return { keys: [key] };
  if (!ts.isIdentifier(call.expression) || call.arguments.length) return;
  const ref = namedImport(call.expression);
  if (!ref?.local) return;
  const resolved = indices.get(call.getSourceFile())?.lookup(call, ref);
  if (resolved) return { keys: resolved.keys, installer: resolved.source };
  return { keys: [JSON.stringify(["unknown", ref.module, ref.name])], uncertain: true };
}

export function sideEffectImport(s: ts.Statement) {
  return (
    ts.isImportDeclaration(s) &&
    !s.importClause &&
    ts.isStringLiteral(s.moduleSpecifier) &&
    relative(s.moduleSpecifier.text)
  );
}
