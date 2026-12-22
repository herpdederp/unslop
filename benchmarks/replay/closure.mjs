// Extra exploratory set. Isolate exported functions whose value
// dependencies all resolve inside the same module. Never simulate a
// missing import. Results are kept apart from whole-module examples.
import ts from "typescript";
const allowed = new Set(
  "NaN Infinity undefined String Boolean Number Math Array ArrayBuffer Object Date BigInt RegExp Set Map WeakSet WeakMap JSON Symbol BigInt Uint8Array Intl Error TypeError URIError RangeError SyntaxError parseFloat parseInt encodeURIComponent decodeURIComponent encodeURI decodeURI isNaN isFinite".split(
    " ",
  ),
);
const omit = new Set(["__proto__", "constructor", "prototype", "eval", "Function"]);
function simple(n) {
  if (!n) return false;
  if (ts.isArrowFunction(n) || ts.isFunctionExpression(n))
    return !n.asteriskToken && !(n.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
  if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) return simple(n.expression);
  if (ts.isPrefixUnaryExpression(n))
    return (
      [
        ts.SyntaxKind.PlusToken,
        ts.SyntaxKind.MinusToken,
        ts.SyntaxKind.ExclamationToken,
        ts.SyntaxKind.TildeToken,
      ].includes(n.operator) && simple(n.operand)
    );
  if (
    ts.isLiteralExpression(n) ||
    ts.isIdentifier(n) ||
    [ts.SyntaxKind.NullKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword].includes(n.kind)
  )
    return true;
  if (ts.isObjectLiteralExpression(n))
    return n.properties.every(
      (p) =>
        (ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && simple(p.initializer)) ||
        ts.isShorthandPropertyAssignment(p),
    );
  if (ts.isArrayLiteralExpression(n)) return n.elements.every(simple);
  if (
    ts.isNewExpression(n) &&
    ts.isIdentifier(n.expression) &&
    ["Set", "Map", "RegExp"].includes(n.expression.text)
  )
    return (n.arguments ?? []).every(simple);
  if (ts.isBinaryExpression(n))
    return (
      !(
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) &&
      simple(n.left) &&
      simple(n.right)
    );
  return false;
}
function permitted(node) {
  if (ts.isFunctionDeclaration(node))
    return (
      !!node.body &&
      !node.asteriskToken &&
      !(node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
    );
  if (!ts.isVariableStatement(node)) return false;
  const { flags, declarations } = node.declarationList;
  return (
    !!(flags & ts.NodeFlags.Const) &&
    declarations.every((d) => ts.isIdentifier(d.name) && simple(d.initializer))
  );
}
function identifier(node) {
  const p = node.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === node) return false;
  if (ts.isPropertyAssignment(p) && p.name === node) return false;
  if (ts.isMethodDeclaration(p) && p.name === node) return false;
  if (ts.isBindingElement(p) && p.propertyName === node) return false;
  return true;
}
function typed(source, name) {
  if (source.length > 145000) return;
  const opts = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    allowJs: true,
    noCheck: true,
    jsx: ts.JsxEmit.React,
    removeComments: true,
  };
  const r = ts.transpileModule(source, {
    fileName: name.replace(/\.[mc]([jt]sx?)$/, ".$1"),
    compilerOptions: opts,
    reportDiagnostics: true,
  });
  if (r.diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error)) return;
  // No disk-based compiler host. Only the syntax of the one JS file is visible.
  const f = "module.ts";
  const file = ts.createSourceFile(f, r.outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  if (file.parseDiagnostics.length) return;
  const host = {
    getSourceFile: (p) => (p === f ? file : undefined),
    readFile: () => undefined,
    fileExists: (p) => p === f,
    getDefaultLibFileName: () => "",
    writeFile() {
      throw Error("no emit");
    },
    getCurrentDirectory: () => "",
    getDirectories: () => [],
    getCanonicalFileName: (p) => p,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const prg = ts.createProgram([f], { ...opts, noLib: true, noEmit: true, noResolve: true }, host);
  const checker = prg.getTypeChecker();
  const sym = checker.getSymbolAtLocation(file);
  if (!sym) return;
  const root = (d) => {
    while (d && d.parent !== file) d = d.parent;
    return d;
  };
  const exports = checker.getExportsOfModule(sym);
  return (fn) => {
    const entry = exports.find((s) => s.getName() === fn);
    if (!entry?.valueDeclaration || fn === "default") return;
    const top = root(entry.valueDeclaration);
    if (!top || !permitted(top)) return;
    const retain = new Set([top]);
    let bad = false;
    function scan(n) {
      if (bad) return;
      if (
        n.kind === ts.SyntaxKind.ImportKeyword ||
        n.kind === ts.SyntaxKind.MetaProperty ||
        n.kind === ts.SyntaxKind.ThisKeyword ||
        n.kind === ts.SyntaxKind.SuperKeyword
      ) {
        bad = true;
        return;
      }
      if (ts.isIdentifier(n) && identifier(n)) {
        if (omit.has(n.text)) {
          bad = true;
          return;
        }
        const s = ts.isShorthandPropertyAssignment(n.parent)
          ? checker.getShorthandAssignmentValueSymbol(n.parent)
          : checker.getSymbolAtLocation(n);
        if (!s?.declarations?.length) {
          if (!allowed.has(n.text)) bad = true;
        } else
          for (const d of s.declarations) {
            const t = root(d);
            if (!t || !permitted(t)) {
              bad = true;
              break;
            }
            retain.add(t);
          }
      }
      ts.forEachChild(n, scan);
    }
    for (const d of retain) {
      scan(d);
      if (bad || retain.size > 36) return;
    }
    // Decline modules with any other top-level statement that can
    // change one of the retained declarations during initialization.
    function outside(n) {
      if (ts.isFunctionLike(n)) return;
      if (ts.isIdentifier(n) && identifier(n)) {
        const s = checker.getSymbolAtLocation(n);
        if (s?.declarations?.some((d) => retain.has(root(d)))) bad = true;
      }
      ts.forEachChild(n, outside);
    }
    for (const d of file.statements) if (!retain.has(d)) outside(d);
    if (bad) return;
    return file.statements
      .filter((t) => retain.has(t))
      .map((t) => t.getText(file))
      .join("\n");
  };
}
export function closure(source, name) {
  return typed(source, name) ?? (() => null);
}
