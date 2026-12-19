import ts from "typescript";
import { digest } from "../core.js";
import { frameworkName, lexicalBinding, syntaxKey } from "./syntax.js";

// Bun's named imports are enough to recognize a direct test fixture here.
// This does not opt Bun into the other frameworks' runner semantics.
function fixtureName(node: ts.Expression) {
  if (!ts.isIdentifier(node)) return;
  const binding = lexicalBinding(node);
  if (binding && ts.isImportSpecifier(binding)) {
    const source = binding.parent.parent.parent.moduleSpecifier;
    if (
      !binding.isTypeOnly &&
      !binding.parent.parent.isTypeOnly &&
      ts.isStringLiteral(source) &&
      source.text === "bun:test"
    )
      return (binding.propertyName ?? binding.name).text;
  }
  return frameworkName(node);
}

// Recognize a coordinated edit to an application's CLI input and the checks
// on that input. Only identifier arguments checked later in the same test can
// vary. Switches, other input, setup, test title and assertion shapes must agree.
export function argumentFixture(node: ts.BinaryExpression) {
  const target = node.left.getText();
  if (
    !/^process\.env\.[A-Z][A-Z0-9_]*_ARGS$/.test(target) ||
    /(?:NODE|BUN|TEST|JEST|RUNNER|CI_|MOCHA|PLAYWRIGHT|CYPRESS|UNSLOP|COVERAGE|SKIP|DISABLE)/.test(
      target,
    ) ||
    !ts.isStringLiteral(node.right) ||
    !ts.isExpressionStatement(node.parent)
  )
    return;
  const block = node.parent.parent;
  if (!ts.isBlock(block)) return;
  const fn = block.parent;
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return;
  const call = fn.parent;
  if (
    !ts.isCallExpression(call) ||
    !/^(?:it|test)$/.test(fixtureName(call.expression) ?? "") ||
    call.arguments[1] !== fn ||
    !ts.isStringLiteral(call.arguments[0]!)
  )
    return;
  const args = node.right.text.split(/([\w.-]+)/);
  const tokens = new Set(args);
  const checked = new Map<string, number>();
  const omit = new Set<ts.Node>([node.right]);
  for (const step of block.statements) {
    if (step.pos < node.end || !ts.isExpressionStatement(step)) continue;
    const check = step.expression;
    if (!ts.isCallExpression(check) || !ts.isPropertyAccessExpression(check.expression)) continue;
    let root = check.expression.expression;
    if (ts.isPropertyAccessExpression(root) && root.name.text === "not") root = root.expression;
    const arg = check.arguments[0];
    if (
      !ts.isCallExpression(root) ||
      fixtureName(root.expression) !== "expect" ||
      !/^(?:toContain|toBe|toEqual)$/.test(check.expression.name.text) ||
      !arg ||
      !ts.isStringLiteral(arg) ||
      !/^[A-Za-z_]\w*$/.test(arg.text) ||
      /^(?:true|false|on|off|skip|ignore|disable|disabled|only)$/i.test(arg.text) ||
      !tokens.has(arg.text)
    )
      continue;
    if (checked.has(arg.text)) return;
    checked.set(arg.text, checked.size);
    omit.add(arg);
  }
  if (!checked.size) return;
  return digest([syntaxKey(call, omit), args.map((token) => checked.get(token) ?? token)]);
}

// A narrow local advisory exception for recognizable test-data destinations.
// Unknown targets, source, runner settings, and destructive operations keep
// their existing classification. This is syntax inspection, not path validation.
export function testDataWrite(call: ts.CallExpression) {
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    !/^(?:writeFile|appendFile)(?:Sync)?$/.test(call.expression.name.text)
  )
    return false;
  const target = call.arguments[0];
  const seen = new Set<ts.Node>();
  function data(n: ts.Expression): boolean {
    if (seen.has(n) || seen.size > 20) return false;
    seen.add(n);
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) {
      const name = ts.isTemplateExpression(n) ? n.templateSpans.at(-1)?.literal.text : n.text;
      if (
        !name ||
        /(?:^|[\\/])(?:\.{1,2}|\.github|\.agents|\.unslop|__snapshots__|src)(?:[\\/]|$)/i.test(
          n.getText().slice(1, -1),
        )
      )
        return false;
      return (
        /\.(?:txt|log|csv|jsonl|ndjson|zst|gz|bin|dat|wav|png|jpg)$/i.test(name) ||
        /(?:^|[\\/])(?:fixture|sample|data|input|output)(?:-\w+)?\.json$/i.test(name)
      );
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      /^(join|resolve|path)$/.test(n.expression.name.text)
    ) {
      if (
        n.arguments
          .slice(0, -1)
          .some((a) => /(?:\.github|\.agents|\.unslop|__snapshots__|["']src["']|\.\.)/.test(a.getText()))
      )
        return false;
      const last = n.arguments.at(-1);
      return !!last && data(last);
    }
    if (!ts.isIdentifier(n)) return false;
    for (let parent: ts.Node | undefined = n.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent) && parent.parameters.some((p) => p.name.getText() === n.text)) {
        const map = parent.parent;
        if (
          !ts.isCallExpression(map) ||
          !ts.isPropertyAccessExpression(map.expression) ||
          map.expression.name.text !== "map" ||
          parent.parameters[0]?.name.getText() !== n.text
        )
          return false;
        const values = map.expression.expression;
        return (
          ts.isArrayLiteralExpression(values) && !!values.elements.length && values.elements.every(data)
        );
      }
      if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) continue;
      for (const s of parent.statements) {
        if (!ts.isVariableStatement(s)) continue;
        for (const d of s.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === n.text)
            return (
              !!(s.declarationList.flags & ts.NodeFlags.Const) && !!d.initializer && data(d.initializer)
            );
        }
      }
    }
    return false;
  }
  return !!target && data(target);
}
