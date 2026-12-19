import ts from "typescript";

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
