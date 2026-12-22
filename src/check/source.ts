import ts from "typescript";
import { bodyFingerprint } from "../analysis/duplicates.js";
import { comments, lexicalBinding, syntaxKey, visit } from "../analysis/syntax.js";
import { digest } from "../core.js";
import type { Issue } from "./findings.js";

export type Copy = { key: string; path: string; line: number; name: string };
const lineOf = (file: ts.SourceFile, offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;

export function owner(node: ts.Node): string {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.name && ts.isIdentifier(n.name)) {
      const cls = n.parent;
      return ts.isClassLike(cls) && cls.name ? cls.name.text + "." + n.name.text : n.name.text;
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) return n.name.text;
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name)) return n.name.text;
  }
  return "<anonymous>";
}

function unwrap(expr: ts.Expression) {
  while (
    ts.isAsExpression(expr) ||
    ts.isParenthesizedExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  )
    expr = expr.expression;
  return expr;
}

function placeholder(expr: ts.Expression, stub = false) {
  const node = unwrap(expr);
  return (
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isNumericLiteral(node) && node.text === "0") ||
    (ts.isStringLiteralLike(node) && !node.text) ||
    (ts.isObjectLiteralExpression(node) && !node.properties.length) ||
    (ts.isArrayLiteralExpression(node) && !node.elements.length) ||
    (stub && ts.isIdentifier(node) && node.text === "undefined" && !lexicalBinding(node))
  );
}

// Restrict this to literal recovery with no observable handling. Leave empty
// handlers and explicit undefined to the existing silent-catch evidence rule.
function recovery(call: ts.CallExpression) {
  const argument = call.arguments[0];
  if (!argument || call.arguments.length !== 1) return;
  const target = call.expression;
  if (
    !(ts.isPropertyAccessExpression(target) && target.name.text === "catch") &&
    !(
      ts.isElementAccessExpression(target) &&
      ts.isStringLiteral(target.argumentExpression) &&
      target.argumentExpression.text === "catch"
    )
  )
    return;
  const handler = unwrap(argument);
  if (
    (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) ||
    handler.asteriskToken ||
    handler.parameters.some((p) => p.initializer || !ts.isIdentifier(p.name))
  )
    return;
  const body = handler.body;
  const first = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : undefined;
  const result = ts.isBlock(body) ? first && ts.isReturnStatement(first) && first.expression : body;
  return result && placeholder(result) ? handler : undefined;
}

function unimplemented(expr: ts.Expression) {
  let message = expr;
  if (ts.isNewExpression(expr) || ts.isCallExpression(expr)) {
    const name = expr.expression,
      argument = expr.arguments?.[0];
    if (!ts.isIdentifier(name) || name.text !== "Error" || lexicalBinding(name) || !argument) return false;
    message = argument;
  }
  return (
    ts.isStringLiteralLike(message) &&
    /^(?:(?:function|method|feature) )?not (?:yet )?implemented(?: yet)?[.!]?$/i.test(message.text.trim())
  );
}

const omission =
  /^(?:\.{3}|…)\s*(?:the\s+)?(?:(?:rest|remainder)(?:\s+of\s+(?:the\s+)?)?|existing\s+|remaining\s+)(?:code|implementation|logic|methods?|functions?)(?:\s+(?:stays? (?:the )?same|remains? unchanged|unchanged|goes here|here|omitted))?[\s.…]*$/i;
const todo = /\b(?:TODO|FIXME)\b/i;

export function sourceChecks(file: ts.SourceFile) {
  const path = file.fileName,
    issues: Issue[] = [],
    copies: Copy[] = [];
  const markers: { pos: number; end: number; explicit: boolean }[] = [];
  if (todo.test(file.text) || /\.{3}|…/.test(file.text)) {
    for (const range of comments(file)) {
      const raw = file.text.slice(range.pos, range.end);
      const text = raw
        .replace(/^\/[/*]+|\*\/$/g, "")
        .trim()
        .replace(/^\*\s*/gm, "")
        .trim();
      if (todo.test(text))
        markers.push({
          pos: range.pos,
          end: range.end,
          explicit: /\b(?:implement|finish|stub|placeholder)\b/i.test(text),
        });
      if (omission.test(text))
        issues.push({
          kind: "omitted-code",
          path,
          line: lineOf(file, range.pos),
          output: text.slice(0, 160),
          anchor: text.toLowerCase().replace(/\s+/g, " "),
          reason: "A source comment says part of the implementation was left out.",
        });
    }
  }
  function unfinished(fn: ts.Node, body: ts.Node) {
    const declaration =
      ts.isVariableDeclaration(fn.parent) && ts.isVariableDeclarationList(fn.parent.parent)
        ? fn.parent.parent.parent
        : fn;
    // A note outside the body needs to describe missing work and sit
    // immediately above this declaration, on its own line.
    const marked = markers.some((r) => {
      if (r.pos >= body.pos && r.end <= body.end) return true;
      if (!r.explicit || r.pos < declaration.pos || r.end > declaration.getStart(file)) return false;
      const start = file.text.lastIndexOf("\n", r.pos - 1) + 1;
      return (
        !file.text.slice(start, r.pos).trim() &&
        /^[ \t]*\r?\n[ \t]*$/.test(file.text.slice(r.end, declaration.getStart(file)))
      );
    });
    if (marked)
      issues.push({
        kind: "todo-stub",
        path,
        line: lineOf(file, fn.getStart(file)),
        output: owner(fn),
        uncertain: true,
        reason: "A TODO or FIXME accompanies a function with only a placeholder result.",
      });
  }
  visit(file, (node) => {
    if (
      markers.length &&
      ts.isArrowFunction(node) &&
      !ts.isBlock(node.body) &&
      placeholder(node.body, true)
    )
      unfinished(node, node.body);
    if (ts.isCallExpression(node)) {
      const handler = recovery(node);
      if (handler)
        issues.push({
          kind: "promise-fallback",
          path,
          line: lineOf(file, handler.getStart(file)),
          output: owner(node),
          anchor: digest([owner(node), syntaxKey(handler)]),
          uncertain: true,
          reason: "An inline rejection handler returns a default value without reporting the error.",
        });
    }
    if (!ts.isBlock(node) || !ts.isFunctionLike(node.parent)) return;
    const fn = node.parent,
      name = owner(fn),
      line = lineOf(file, fn.getStart(file));
    const key = bodyFingerprint(node);
    if (key) copies.push({ key, path, line, name });
    if (node.statements.length > 1) return;
    const stmt = node.statements[0];
    if (stmt && ts.isThrowStatement(stmt) && unimplemented(stmt.expression)) {
      issues.push({
        kind: "implementation-stub",
        path,
        line: lineOf(file, stmt.getStart(file)),
        output: name,
        reason: "The entire function throws a not-implemented error.",
      });
    } else if (
      markers.length &&
      (!stmt || (ts.isReturnStatement(stmt) && (!stmt.expression || placeholder(stmt.expression, true))))
    )
      unfinished(fn, node);
  });
  return { issues, copies };
}

// Preserve the old sites first so a copy into an alphabetically earlier file
// is attributed to the new site. The project-wide count handles moves too.
export function duplicates(copies: Copy[], previous: Copy[] = []) {
  const site = (c: Copy) => JSON.stringify([c.key, c.path, c.name]);
  const prior = new Set(previous.map(site));
  const issues: Issue[] = [];
  for (const group of Map.groupBy(copies, (c) => c.key).values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => Number(prior.has(site(b))) - Number(prior.has(site(a))));
    const first = group[0]!;
    for (const copy of group.slice(1)) {
      issues.push({
        kind: "duplicate-function",
        path: copy.path,
        line: copy.line,
        output: copy.name,
        anchor: copy.key,
        related: { path: first.path, line: first.line, name: first.name },
        uncertain: true,
        reason: "The body matches " + first.name + " after normalizing parameter and local names.",
      });
    }
  }
  return issues;
}
