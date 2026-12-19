import ts from "typescript";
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

// Only describe statically visible properties. The whole config remains
// protected even when values come from functions, spreads or other files.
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
