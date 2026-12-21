import ts from "typescript";
import { exported } from "../analysis/syntax.js";
import type { Loc } from "./model.js";
export type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
export type Named = {
  fn: Fn;
  name: string;
  loc: Loc;
  public: boolean;
  symbol: ts.Symbol;
  decl: ts.VariableDeclaration | ts.FunctionDeclaration;
};
export function location(node: ts.Node, name: string): Loc {
  const f = node.getSourceFile();
  return {
    path: f.fileName,
    line: f.getLineAndCharacterOfPosition(node.getStart(f)).line + 1,
    name: name.slice(0, 180),
  };
}
export function deref(checker: ts.TypeChecker, id: ts.Node) {
  const sym = checker.getSymbolAtLocation(id);
  return sym && sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
}
export function unwrap(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr)
  )
    expr = expr.expression;
  return expr;
}
export function functions(files: ts.SourceFile[], checker: ts.TypeChecker) {
  const all: Named[] = [];
  for (const f of files) {
    function record(fn: Fn, decl: Named["decl"], visible: boolean) {
      if (!fn.body || !decl.name || !ts.isIdentifier(decl.name)) return;
      const name = decl.name.text,
        symbol = deref(checker, decl.name);
      if (symbol) all.push({ fn, name, symbol, decl, loc: location(decl, name), public: visible });
    }
    for (const s of f.statements) {
      if (ts.isFunctionDeclaration(s)) record(s, s, exported(s));
      else if (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const)
        for (const d of s.declarationList.declarations) {
          const init = d.initializer && unwrap(d.initializer);
          if (init && (ts.isFunctionExpression(init) || ts.isArrowFunction(init)))
            record(init, d, exported(s));
        }
    }
  }
  return all;
}
export function enclosing(n: ts.Node) {
  return ts.findAncestor(n.parent, (x) => ts.isFunctionLike(x));
}
export function callerName(n: ts.Node | undefined) {
  if (!n) return "<module>";
  if (ts.isFunctionLike(n) && n.name) return n.name.getText();
  if (n.parent && ts.isVariableDeclaration(n.parent)) return n.parent.name.getText();
  return "<anonymous>";
}
export function ownNodes(fn: Fn, cb: (n: ts.Node) => void) {
  const walk = (n: ts.Node) => {
    if (ts.isFunctionLike(n) || ts.isTypeNode(n)) return;
    cb(n);
    n.forEachChild(walk);
  };
  if (fn.body) walk(fn.body);
}
export function numberValue(n: ts.Expression) {
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (
    ts.isPrefixUnaryExpression(n) &&
    ts.isNumericLiteral(n.operand) &&
    n.operator === ts.SyntaxKind.MinusToken
  )
    return -Number(n.operand.text);
  return undefined;
}
