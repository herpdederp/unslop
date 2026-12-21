import ts from "typescript";
import type { Named } from "./syntax.js";

// Positive IDs are source lines. Negative IDs are distinct decision outcomes.
// Instrument the target body only, never its setup, nested closures or dependencies.
// The original implementation remains the authority on all reported observations.
export type Sites = { lines: number[]; branches: number[] };
export type Probe = Sites & { source?: string };

export function probe(f: Named, instrument = false): Probe {
  const file = f.fn.getSourceFile(),
    lines = new Set<number>(),
    branches: number[] = [];
  const edits = new Map<number, string[]>();
  const write = (pos: number, value: string) => {
    if (!instrument) return;
    const before = edits.get(pos) ?? [];
    before.push(value);
    edits.set(pos, before);
  };
  const start = (n: ts.Node) => n.getStart(file);
  const line = (n: ts.Node) => file.getLineAndCharacterOfPosition(start(n)).line + 1;
  const mark = (n: ts.Node) => {
    const id = line(n);
    lines.add(id);
    return "__unslopHit(" + id + ")";
  };
  function walk(n: ts.Node, expression = false, test?: "truthy" | "nullish") {
    if (
      ts.isFunctionLike(n) ||
      ts.isTypeNode(n) ||
      ts.isInterfaceDeclaration(n) ||
      ts.isTypeAliasDeclaration(n)
    )
      return;
    if (ts.isBlock(n)) {
      for (const s of n.statements) walk(s);
      return;
    }
    if (ts.isCaseClause(n) || ts.isDefaultClause(n)) {
      // An entered clause includes fall-through. Empty labels share the next body.
      if (n.statements.length) {
        const index = branches.push(line(n));
        write(start(n.statements[0]!), ";__unslopHit(-" + index + ");");
      }
      for (const s of n.statements) walk(s);
      return;
    }
    let end = "";
    if (
      ts.isStatement(n) &&
      !ts.isEmptyStatement(n) &&
      !ts.isLabeledStatement(n.parent) &&
      !(ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression))
    ) {
      const list = ts.isBlock(n.parent) || ts.isCaseClause(n.parent) || ts.isDefaultClause(n.parent);
      write(start(n), (list ? ";" : "{") + mark(n) + ";");
      if (!list) end = "}";
    }
    if (expression) {
      write(start(n), "(" + mark(n) + ",(");
      end = "))" + end;
    }
    if (test) {
      const index = branches.length;
      branches.push(line(n), line(n));
      write(start(n), "__unslopBranch(" + index + ",(");
      end = ")," + (test === "nullish") + ")" + end;
    }
    n.forEachChild((child) => {
      if (
        ((ts.isIfStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)) &&
          child === n.expression) ||
        ((ts.isForStatement(n) || ts.isConditionalExpression(n)) && child === n.condition)
      ) {
        walk(child, true, "truthy");
      } else if (ts.isConditionalExpression(n) && (child === n.whenTrue || child === n.whenFalse)) {
        walk(child, true);
      } else if (
        ts.isBinaryExpression(n) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(n.operatorToken.kind) &&
        (child === n.left || child === n.right)
      ) {
        walk(
          child,
          true,
          child === n.left
            ? n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
              ? "nullish"
              : "truthy"
            : undefined,
        );
      } else walk(child);
    });
    if (end) write(n.end, end);
  }
  const body = f.fn.body!;
  walk(body, !ts.isBlock(body));
  const result: Probe = { lines: [...lines].sort((a, b) => a - b), branches };
  if (
    !instrument ||
    edits.size > 3000 ||
    file.text.includes("__unslopHit") ||
    file.text.includes("__unslopBranch") ||
    file.text.includes("__unslopTrace")
  )
    return result;
  let cursor = start(f.decl),
    raw = "";
  for (const [at, changes] of [...edits].sort(([a], [b]) => a - b)) {
    raw += file.text.slice(cursor, at) + changes.join("");
    cursor = at;
  }
  result.source = raw + file.text.slice(cursor, f.decl.end);
  return result;
}
