import ts from "typescript";
import { has } from "../analysis/syntax.js";
import { sha256 } from "../core.js";
import { deref, unwrap, type Named } from "./syntax.js";
import type { Program } from "./snapshot.js";
import { probe, type Probe } from "./probes.js";

const globals = new Set([
  "undefined",
  "NaN",
  "Infinity",
  "Number",
  "String",
  "Boolean",
  "Array",
  "Object",
  "Math",
  "JSON",
  "Promise",
  "Date",
  "Map",
  "Set",
  "RegExp",
  "Intl",
  "Error",
  "RangeError",
  "TypeError",
  "SyntaxError",
  "parseFloat",
  "parseInt",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "BigInt",
  "ArrayBuffer",
  "Uint8Array",
]);
type Decl = ts.FunctionDeclaration | ts.VariableDeclaration;
type Edge = { name: string; target: Decl };
type Part = { decl: Decl; code?: string; edges: Edge[]; mutable: boolean };
type Status = { reason: string } | Part;
const located = (root: ts.Node, n: ts.Node) =>
  n.getSourceFile() === root.getSourceFile() && root.pos <= n.pos && n.end <= root.end;
function topLevel(n: ts.Declaration | undefined): n is Decl {
  if (!n) return false;
  if (ts.isFunctionDeclaration(n)) return !!n.name && !!n.body && ts.isSourceFile(n.parent);
  return (
    ts.isVariableDeclaration(n) &&
    ts.isIdentifier(n.name) &&
    ts.isVariableDeclarationList(n.parent) &&
    ts.isVariableStatement(n.parent.parent) &&
    ts.isSourceFile(n.parent.parent.parent) &&
    !has(n.parent.parent, ts.SyntaxKind.DeclareKeyword) &&
    !n.exclamationToken
  );
}
export function valueRef(id: ts.Identifier) {
  const n = id.parent;
  if (ts.isPropertyAccessExpression(n) && n.name === id) return false;
  if (ts.isBindingElement(n) && (n.name === id || n.propertyName === id)) return false;
  if (ts.isShorthandPropertyAssignment(n)) return true;
  if (
    ("name" in n && n.name === id) ||
    ts.isLabeledStatement(n) ||
    ts.isBreakStatement(n) ||
    ts.isContinueStatement(n)
  )
    return false;
  return true;
}
function compile(decl: Decl, program: Program, allowed: Set<ts.SourceFile>): Status {
  const { checker } = program;
  if (!allowed.has(decl.getSourceFile())) return { reason: "unavailable-dependency" };
  if (decl.end - decl.pos > 30000) return { reason: "large-declaration" };
  const edges = new Map<string, Decl>();
  let mutable =
    ts.isVariableDeclaration(decl) &&
    ts.isVariableDeclarationList(decl.parent) &&
    !(decl.parent.flags & ts.NodeFlags.Const);
  let reason = "";
  function inspect(n: ts.Node) {
    if (reason || ts.isTypeNode(n)) return;
    if (
      (ts.isFunctionLike(n) && "asteriskToken" in n && n.asteriskToken) ||
      ts.isClassExpression(n) ||
      ts.isClassDeclaration(n) ||
      ts.isDecorator(n) ||
      ts.isJsxElement(n) ||
      ts.isJsxSelfClosingElement(n) ||
      ts.isJsxFragment(n) ||
      ts.isMetaProperty(n) ||
      [ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.SuperKeyword, ts.SyntaxKind.ImportKeyword].includes(n.kind)
    ) {
      reason = "unsupported-syntax";
      return;
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      ["random", "now", "constructor", "__proto__", "prototype"].includes(n.name.text)
    ) {
      reason = "unstable-or-reflective";
      return;
    }
    if (
      (ts.isNewExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === "Date" &&
        !n.arguments?.length) ||
      (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "Date")
    ) {
      reason = "clock";
      return;
    }
    if (ts.isIdentifier(n) && valueRef(n)) {
      const sym = ts.isShorthandPropertyAssignment(n.parent)
        ? checker.getShorthandAssignmentValueSymbol(n.parent)
        : deref(checker, n);
      const d = sym?.valueDeclaration;
      if (d && located(decl, d)) return;
      if (globals.has(n.text) && (!d || d.getSourceFile().isDeclarationFile)) return;
      if (!topLevel(d) || !d.name || !ts.isIdentifier(d.name)) {
        reason = !d
          ? "unresolved-binding"
          : d.getSourceFile().isDeclarationFile
            ? "ambient-binding"
            : "unsupported-binding";
        return;
      }
      if (edges.has(n.text) && edges.get(n.text) !== d) {
        reason = "ambiguous-dependency";
        return;
      }
      edges.set(n.text, d);
    }
    ts.forEachChild(n, inspect);
  }
  inspect(decl);
  if (reason) return { reason };
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = unwrap(decl.initializer);
    if (ts.isNewExpression(init) || ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init))
      mutable = true;
  }
  return { decl, edges: [...edges].map(([name, target]) => ({ name, target })), mutable };
}
function transpile(decl: Decl, text = decl.getText()) {
  // Only the referenced declarations are emitted. No import statements,
  // project initializers, test setup, configuration or Node bindings.
  const raw = ts.isVariableDeclaration(decl)
    ? (ts.isVariableDeclarationList(decl.parent) && decl.parent.flags & ts.NodeFlags.Const
        ? "const "
        : "let ") +
      text +
      ";"
    : text.replace(/^export\s+(?:default\s+)?/, "");
  const result = ts.transpileModule(raw, {
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2024,
      removeComments: true,
      isolatedModules: true,
      ignoreDeprecations: "6.0",
    },
  });
  if (
    result.diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error) ||
    !result.outputText.trim()
  )
    return;
  return result.outputText;
}
export type Slice = {
  async: boolean;
  source: string;
  hash: string;
  mutable: boolean;
  files: string[];
  probe?: Probe;
  module?: boolean;
  guard?: string[];
};
// An empty declaration is not the initialized value when a separate module
// statement populates it. Decline those slices rather than running setup.
function setupDependencies(file: ts.SourceFile, checker: ts.TypeChecker) {
  const affected = new Set<Decl>();
  const seen = new Set<Decl>();
  const visit = (n: ts.Node) => {
    if (ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n) && valueRef(n)) {
      const decl = deref(checker, n)?.valueDeclaration;
      if (topLevel(decl) && decl.getSourceFile() === file && !seen.has(decl)) {
        seen.add(decl);
        if (ts.isVariableDeclaration(decl)) {
          const value = decl.initializer && unwrap(decl.initializer);
          if (!value || (!ts.isFunctionExpression(value) && !ts.isArrowFunction(value))) affected.add(decl);
        }
        decl.forEachChild(visit);
      }
    }
    n.forEachChild(visit);
  };
  for (const stmt of file.statements) {
    if (
      ts.isExpressionStatement(stmt) ||
      ts.isIterationStatement(stmt, false) ||
      ts.isIfStatement(stmt) ||
      ts.isTryStatement(stmt) ||
      ts.isSwitchStatement(stmt) ||
      ts.isBlock(stmt)
    )
      visit(stmt);
  }
  return affected;
}
export function slicer(program: Program) {
  const allowed = new Set(program.sources);
  const parts = new Map<Decl, Status>();
  const setup = new Map<ts.SourceFile, Set<Decl>>();
  function part(d: Decl) {
    if (!parts.has(d)) {
      const file = d.getSourceFile();
      if (!setup.has(file)) setup.set(file, setupDependencies(file, program.checker));
      parts.set(
        d,
        setup.get(file)!.has(d) ? { reason: "module-initialization" } : compile(d, program, allowed),
      );
    }
    return parts.get(d)!;
  }
  return (f: Named, inspectOnly = false): Slice | { reason: string } => {
    // Each original module has its own lexical scope. Import aliases refer to
    // the same local instance, even when several callers import one module.
    type Module = { decls: Set<Decl>; imports: Map<string, Decl>; index: number };
    const modules = new Map<ts.SourceFile, Module>();
    let reason = "",
      bytes = 0,
      mutable = false;
    function collect(d: Decl, depth: number) {
      if (reason) return;
      const file = d.getSourceFile();
      const m = modules.get(file) ?? {
        decls: new Set<Decl>(),
        imports: new Map<string, Decl>(),
        index: modules.size,
      };
      modules.set(file, m);
      if (m.decls.has(d)) return;
      const p = part(d);
      if ("reason" in p) {
        reason = p.reason;
        return;
      }
      if (!inspectOnly) {
        p.code ??= transpile(d);
        if (!p.code) {
          reason = "unsupported-transpile";
          return;
        }
      }
      bytes += p.code?.length ?? d.end - d.pos;
      if (depth > 24 || modules.size > 12 || bytes > 64000) {
        reason = "dependency-limit";
        return;
      }
      m.decls.add(d);
      mutable ||= p.mutable;
      for (const edge of p.edges) {
        if (edge.target.getSourceFile() !== file) m.imports.set(edge.name, edge.target);
        collect(edge.target, depth + 1);
      }
    }
    collect(f.decl, 0);
    if (reason) return { reason };
    const done = new Set<Module>(),
      stack = new Set<Module>();
    const lines: string[] = [];
    const sites = inspectOnly ? undefined : probe(f, true);
    let measured: string | undefined;
    function emit(m: Module) {
      if (stack.has(m)) {
        reason = "cyclic-import";
        return;
      }
      if (done.has(m)) return;
      stack.add(m);
      const aliases: string[] = [];
      for (const [name, t] of m.imports) {
        const other = modules.get(t.getSourceFile())!;
        if (
          !ts.isIdentifier(t.name!) ||
          t.name!.getText().startsWith("__unslop") ||
          name.startsWith("__unslop")
        ) {
          reason = "unsupported-name";
          return;
        }
        emit(other);
        if (!inspectOnly)
          aliases.push("const " + name + "=__unslop" + other.index + "." + t.name!.getText() + ";");
      }
      const decls = [...m.decls].sort((a, b) => a.pos - b.pos);
      if (decls.some((d) => d.name!.getText().startsWith("__unslop"))) {
        reason = "unsupported-name";
        return;
      }
      stack.delete(m);
      done.add(m);
      if (inspectOnly) return;
      const names = decls.map((d) => d.name!.getText());
      const prefix = "const __unslop" + m.index + "=(()=>{\n" + aliases.join("\n") + "\n";
      const suffix = "\nreturn {" + names.join(",") + "};\n})();";
      const codes = decls.map((d) => (part(d) as Part).code);
      lines.push(prefix + codes.join("\n") + suffix);
      if (m.index === 0 && sites?.source) {
        const code = transpile(f.decl, sites.source);
        if (code) measured = prefix + codes.with(decls.indexOf(f.decl), code).join("\n") + suffix;
      }
    }
    emit(modules.get(f.fn.getSourceFile())!);
    if (reason) return { reason };
    if (inspectOnly)
      return { mutable, async: has(f.fn, ts.SyntaxKind.AsyncKeyword), source: "", hash: "", files: [] };
    const source = lines.join("\n") + "\nreturn __unslop0." + f.name + ";";
    if (sites)
      sites.source = measured
        ? lines.with(-1, measured).join("\n") + "\nreturn __unslop0." + f.name + ";"
        : undefined;
    return {
      source,
      hash: sha256(source),
      probe: sites,
      async: has(f.fn, ts.SyntaxKind.AsyncKeyword),
      mutable,
      files: [...modules.keys()].map((f) => f.fileName).sort(),
    };
  };
}
