import ts from "typescript";
import { localProgram } from "../analysis/local-program.js";
import { lexicalBinding, syntaxKey, visit } from "../analysis/syntax.js";
import { digest } from "../core.js";
import type { Issue } from "./findings.js";
import { owner } from "./source.js";

function primitive(t: ts.Type) {
  const f = ts.TypeFlags;
  if (t.flags & f.StringLike) return "string";
  if (t.flags & f.NumberLike) return "number";
  if (t.flags & f.BooleanLike) return "boolean";
  if (t.flags & f.BigIntLike) return "bigint";
  if (t.flags & f.ESSymbolLike) return "symbol";
  if (t.flags & f.Undefined) return "undefined";
  if (t.flags & f.Null) return "null";
  return undefined;
}

function constant(checker: ts.TypeChecker, left: ts.Expression, right: ts.Expression, strict: boolean) {
  const kind = ts.isTypeOfExpression(left);
  const target = kind ? left.expression : left;
  if (!ts.isIdentifier(target)) return;
  const nullish =
    right.kind === ts.SyntaxKind.NullKeyword
      ? "null"
      : ts.isIdentifier(right) && right.text === "undefined" && !lexicalBinding(right)
        ? "undefined"
        : undefined;
  if (kind ? !ts.isStringLiteralLike(right) : !nullish) return;
  const type = checker.getTypeAtLocation(target);
  const checks = new Set<boolean>();
  for (const t of type.isUnion() ? type.types : [type]) {
    const name = primitive(t);
    if (kind && ts.isStringLiteralLike(right)) {
      if (!name) return;
      checks.add((name === "null" ? "object" : name) === right.text);
    } else {
      if (!name && !(t.flags & ts.TypeFlags.Object)) return;
      checks.add(strict ? name === nullish : name === "null" || name === "undefined");
    }
  }
  if (checks.size !== 1) return;
  return { equal: checks.has(true), name: target.text };
}

function binding(name: ts.Identifier) {
  const p = name.parent;
  return (
    (ts.isVariableDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isParameter(p) ||
      ts.isImportClause(p) ||
      ts.isImportEqualsDeclaration(p) ||
      ts.isImportSpecifier(p) ||
      ts.isNamespaceImport(p) ||
      ts.isClassDeclaration(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isEnumDeclaration(p) ||
      ts.isTypeAliasDeclaration(p) ||
      ts.isInterfaceDeclaration(p)) &&
    p.name === name
  );
}

// TS6199 covers an entire statement, including its initializers. Follow
// only binding positions so names inside an initializer are not implicated.
function unusedBinding(node: ts.Identifier, unused: Map<number, number>) {
  if (!binding(node)) return false;
  const code = unused.get(node.getStart());
  if (code === 6133 || code === 6196) return true;
  let parent: ts.Node = node.parent;
  while (ts.isBindingElement(parent)) {
    const pattern = parent.parent;
    if (unused.get(pattern.getStart()) === 6198) return true;
    parent = pattern.parent;
  }
  if (ts.isVariableDeclaration(parent) && ts.isVariableDeclarationList(parent.parent))
    return unused.get(parent.parent.getStart()) === 6199;
  if (ts.isImportSpecifier(parent)) parent = parent.parent.parent;
  if (ts.isNamespaceImport(parent)) parent = parent.parent;
  return ts.isImportClause(parent) && unused.get(parent.parent.getStart()) === 6192;
}

export function conditionAnchor(node: ts.Node) {
  return digest([owner(node), syntaxKey(node)]);
}

// Only changed modules need local diagnostics. Compare with the same compiler
// options on the old source, including diagnostics spanning several bindings.
export function lint(file: ts.SourceFile, typed: boolean) {
  const path = file.fileName,
    issues: Issue[] = [];
  const program = localProgram(file, true);
  const checker = program.getTypeChecker();
  const unused = new Map<number, number>();
  for (const d of program.getSemanticDiagnostics(file)) {
    if (d.start !== undefined && [6133, 6192, 6196, 6198, 6199].includes(d.code))
      unused.set(d.start, d.code);
  }
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  visit(file, (node) => {
    if (unused.size && ts.isIdentifier(node) && unusedBinding(node, unused)) {
      const param = ts.isParameter(node.parent);
      if (param && node.text.startsWith("_")) return;
      issues.push({
        kind: param ? "unused-parameter" : "unused-local",
        path,
        line: lineOf(node),
        output: node.text,
        anchor: digest([owner(node.parent.parent), node.text]),
        reason: "TypeScript found no use for this " + (param ? "parameter." : "local binding."),
      });
    }
    if (!typed || !ts.isBinaryExpression(node)) return;
    const op = node.operatorToken.kind,
      k = ts.SyntaxKind;
    const strict = op === k.EqualsEqualsEqualsToken || op === k.ExclamationEqualsEqualsToken;
    if (!strict && op !== k.EqualsEqualsToken && op !== k.ExclamationEqualsToken) return;
    const result =
      constant(checker, node.left, node.right, strict) ?? constant(checker, node.right, node.left, strict);
    if (!result) return;
    const always = result.equal === (op === k.EqualsEqualsToken || op === k.EqualsEqualsEqualsToken);
    issues.push({
      kind: "redundant-condition",
      path,
      line: lineOf(node),
      output: result.name,
      anchor: conditionAnchor(node),
      uncertain: true,
      reason: "Under local strict TypeScript types this comparison is always " + always + ".",
    });
  });
  return issues;
}
