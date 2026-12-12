import { z } from "zod";
import { filePath, requireThat, type Tree } from "../core.js";
import { symbolIndex } from "./syntax.js";
import type { Range } from "./mutation.js";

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
