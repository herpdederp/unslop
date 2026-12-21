import ts from "typescript";
import { assertion } from "./assertions.js";
import { lexicalBinding, syntaxKey, testName, visit } from "./syntax.js";

function wrapper(n: ts.Node) {
  return (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isTypeAssertionExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isNonNullExpression(n)
  );
}

export function tableExpression(node: ts.Expression) {
  while (wrapper(node)) node = node.expression;
  return node;
}

function readOnlyUse(id: ts.Identifier) {
  let n: ts.Node = id;
  while (wrapper(n.parent)) n = n.parent;
  const p = n.parent;
  if (ts.isForOfStatement(p) && p.expression === n) return true;
  if (ts.isTypeQueryNode(p) || ts.isExportSpecifier(p) || ts.isExportAssignment(p)) return true;
  if (
    ts.isCallExpression(p) &&
    p.arguments.length === 1 &&
    p.arguments[0] === n &&
    ts.isPropertyAccessExpression(p.expression) &&
    /^(each|for)$/.test(p.expression.name.text)
  ) {
    for (
      let call: ts.Node = p;
      ts.isCallExpression(call) || ts.isPropertyAccessExpression(call);
      call = call.parent
    )
      if (ts.isCallExpression(call) && testName(call)) return true;
  }
  if (
    ts.isPropertyAccessExpression(p) &&
    p.expression === n &&
    p.name.text === "slice" &&
    ts.isCallExpression(p.parent) &&
    p.parent.expression === p &&
    !p.parent.arguments.length
  )
    return true;
  return false;
}

// Const protects the binding, not the array. A write, alias or unknown call
// can change its length. Check all uses once, including uses in nested scopes.
const unsafe = new WeakMap<ts.SourceFile, Set<ts.Node>>();
export function stableTable(binding: ts.Node) {
  const file = binding.getSourceFile();
  let escaped = unsafe.get(file);
  if (!escaped) {
    const set = new Set<ts.Node>();
    visit(file, (id) => {
      if (!ts.isIdentifier(id)) return;
      const p = id.parent;
      if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === id) return;
      const declaration = lexicalBinding(id);
      if (!declaration || declaration === p || readOnlyUse(id)) return;
      set.add(declaration);
    });
    unsafe.set(file, (escaped = set));
  }
  return !escaped.has(binding);
}

export function literalTable(source: ts.Expression) {
  let table = tableExpression(source);
  if (
    ts.isCallExpression(table) &&
    ts.isPropertyAccessExpression(table.expression) &&
    table.expression.name.text === "slice" &&
    table.arguments.length === 0
  )
    table = tableExpression(table.expression.expression);
  if (ts.isIdentifier(table)) {
    const decl = lexicalBinding(table);
    if (
      !decl ||
      !ts.isVariableDeclaration(decl) ||
      !ts.isIdentifier(decl.name) ||
      !ts.isVariableDeclarationList(decl.parent) ||
      !(decl.parent.flags & ts.NodeFlags.Const) ||
      !decl.initializer ||
      decl.end > table.pos ||
      !stableTable(decl)
    )
      return;
    table = tableExpression(decl.initializer);
  }
  if (
    ts.isArrayLiteralExpression(table) &&
    !table.elements.some((row) => ts.isSpreadElement(row) || ts.isOmittedExpression(row))
  )
    return table;
  return;
}

export function filteredTable(source: ts.Expression) {
  const table = tableExpression(source);
  return (
    ts.isCallExpression(table) &&
    ts.isPropertyAccessExpression(table.expression) &&
    table.expression.name.text === "filter" &&
    table.arguments.length > 0
  );
}

// Tie the assertion to this loop's binding. A check that does not use a
// row, or one inside a nested callback, is not proof of parameter coverage.
export function checkedLoop(loop: ts.ForOfStatement) {
  const list = loop.initializer;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return;
  if (list.declarations.length !== 1) return;
  const decl = list.declarations[0]!;
  const derived = new Map<ts.VariableDeclaration, boolean>();
  function used(n: ts.Node): boolean {
    if (ts.isFunctionLike(n)) return false;
    if (ts.isIdentifier(n)) {
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return false;
      const binding = lexicalBinding(n);
      if (
        binding &&
        binding !== decl &&
        ts.isVariableDeclaration(binding) &&
        binding.initializer &&
        ts.isIdentifier(binding.name) &&
        binding.pos >= loop.statement.pos &&
        binding.end <= n.pos &&
        ts.isVariableDeclarationList(binding.parent) &&
        binding.parent.flags & ts.NodeFlags.Const
      ) {
        if (!derived.has(binding)) derived.set(binding, used(binding.initializer));
        return derived.get(binding)!;
      }
      return (
        !!binding &&
        (binding === decl ||
          (ts.isBindingElement(binding) && binding.pos >= decl.name.pos && binding.end <= decl.name.end))
      );
    }
    return !!ts.forEachChild(n, used);
  }
  function checked(n: ts.Node): string | undefined {
    if (ts.isFunctionLike(n)) return;
    if (ts.isCallExpression(n)) {
      const check = assertion(n);
      // A row mentioned only in an expect diagnostic is not an input.
      if (check?.expression && (used(check.expression) || (check.argument && used(check.argument)))) {
        // Compare the same axis across revisions. Six rows turned into
        // two nested loops of lengths three and two can still run six times.
        const axes = [];
        for (let p: ts.Node = n; p && !ts.isFunctionLike(p); p = p.parent)
          if (ts.isIterationStatement(p, false))
            axes.push(ts.isForOfStatement(p) ? syntaxKey(p.initializer) : p.kind);
        return JSON.stringify([syntaxKey(loop.initializer), axes]);
      }
    }
    return ts.forEachChild(n, checked);
  }
  return checked(loop.statement);
}

// Show positions rather than copying fixture values into reports. Consume
// one matching occurrence at a time so repeated rows retain their weight.
export function missingRows(before: ts.ArrayLiteralExpression, after: ts.ArrayLiteralExpression) {
  const counts = new Map<string, number>();
  for (const row of after.elements) {
    const key = syntaxKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const removed: number[] = [];
  for (const [i, row] of before.elements.entries()) {
    const key = syntaxKey(row);
    const n = counts.get(key) ?? 0;
    if (n) counts.set(key, n - 1);
    else removed.push(i + 1);
  }
  if (!removed.length) return "";
  return (
    " Original row" +
    (removed.length === 1 ? " " : "s ") +
    removed.slice(0, 8).join(", ") +
    (removed.length > 8 ? " and others" : "") +
    (removed.length === 1 ? " has" : " have") +
    " no exact match."
  );
}
