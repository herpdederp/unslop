import ts from "typescript";
import { z } from "zod";
import { digest, filePath, requireThat, type Tree } from "../core.js";
import { lexicalBinding, symbolIndex, syntaxKey, visit } from "./syntax.js";
import type { Range } from "./mutation.js";

// One fingerprint per substantial function body. Normalize the names of
// parameters and locals by binding. Keep literals, property names, globals,
// shorthand keys and operator order. Never execute the audited code.
export function bodyFingerprint(body: ts.Block) {
  const fn = body.parent;
  if (!ts.isFunctionLike(fn) || body.statements.length < 3) return;
  const replacements = new Map<ts.Node, ts.Node>();
  const slots = new Map<ts.Node, ts.Node>();
  visit(body, (n) => {
    if (
      !ts.isIdentifier(n) ||
      ((ts.isPropertyAssignment(n.parent) ||
        ts.isPropertyAccessExpression(n.parent) ||
        ts.isMethodDeclaration(n.parent)) &&
        n.parent.name === n) ||
      ts.isShorthandPropertyAssignment(n.parent) ||
      ts.isTypeNode(n.parent)
    )
      return;
    const decl = lexicalBinding(n);
    if (
      !decl ||
      !(ts.isVariableDeclaration(decl) || ts.isParameter(decl)) ||
      !ts.isIdentifier(decl.name) ||
      decl.pos < fn.pos ||
      decl.end > fn.end
    )
      return;
    let slot = slots.get(decl);
    if (!slot) {
      slot = ts.factory.createStringLiteral("local-" + slots.size);
      slots.set(decl, slot);
    }
    replacements.set(n, slot);
  });
  return digest(syntaxKey(body, undefined, replacements));
}

const side = z.object({
  name: z.string(),
  start: z.int().nonnegative().default(1),
  end: z.int().nonnegative().optional(),
});
const results = z.object({ duplicates: z.array(z.object({ firstFile: side, secondFile: side })) });
export const match = z.object({
  path: filePath,
  line: z.int().positive(),
  symbol: z.string().max(240).optional(),
});
export function changedDuplicates(raw: unknown, tree: Tree, changed: string[], ranges: Range[]) {
  const index = symbolIndex(tree);
  function location(file: z.infer<typeof side>) {
    const path = filePath.parse(file.name.replaceAll("\\", "/").replace(/^(\.\/|\/work\/source\/)/, ""));
    requireThat(Object.hasOwn(tree, path), "unknown-duplicate-path");
    const line = Math.max(1, file.start);
    const symbol = index.findLast((s) => s.path === path && s.line <= line)?.name;
    return { path, line, symbol };
  }
  function touches(file: z.infer<typeof side>, path: string) {
    const lines = ranges.filter((r) => r.path === path);
    return (
      changed.includes(path) &&
      (!lines.length || lines.some((r) => r.first <= (file.end ?? Infinity) && r.last >= file.start))
    );
  }
  return results.parse(raw).duplicates.flatMap((pair) => {
    const a = location(pair.firstFile),
      b = location(pair.secondFile);
    if (touches(pair.firstFile, a.path)) return [{ changed: a, match: b }];
    if (touches(pair.secondFile, b.path)) return [{ changed: b, match: a }];
    return [];
  });
}
