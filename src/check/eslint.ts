import { z } from "zod";
import ts from "typescript";
import { digest, requireThat, type Tree } from "../core.js";
import { parseSource, productionSource, visit } from "../analysis/syntax.js";
import { conditionAnchor } from "./lint.js";
import type { Issue } from "./findings.js";

const result = z.array(
  z.object({
    filePath: z.string(),
    source: z.string().optional(),
    messages: z.array(
      z.object({
        fatal: z.boolean().optional(),
        ruleId: z.string().nullable(),
        message: z.string(),
        line: z.int().positive().optional(),
        column: z.int().positive().optional(),
        endLine: z.int().positive().optional(),
        endColumn: z.int().positive().optional(),
      }),
    ),
  }),
);

// ESLint records absolute paths, often in different CI checkouts. Match a
// suffix against the snapshot and never open a path from a report.
function pathOf(input: string, tree: Tree) {
  let path = input.replaceAll("\\", "/").replace(/^\.\//, "");
  requireThat(!path.split("/").includes(".."), "unrelated-scanner-path");
  if (/^(?:[A-Za-z]:)?\//.test(path)) {
    while (!Object.hasOwn(tree, path) && path.includes("/")) path = path.slice(path.indexOf("/") + 1);
  }
  requireThat(Object.hasOwn(tree, path), "unrelated-scanner-path");
  return path;
}

function scan(raw: unknown, tree: Tree, read?: (path: string) => string) {
  const files = new Set<string>();
  const issues: Issue[] = [];
  for (const row of result.parse(raw)) {
    const path = pathOf(row.filePath, tree);
    requireThat(!files.has(path), "duplicate-eslint-file");
    files.add(path);
    requireThat(!row.messages.some((d) => d.fatal || d.ruleId === null), "incomplete-eslint-report");
    if (!productionSource(path)) continue;
    const messages = row.messages.filter((d) => d.ruleId === "@typescript-eslint/no-unnecessary-condition");
    if (!messages.length) continue;
    const text = (read ? read(path) : tree[path])?.replace(/^\uFEFF/, "");
    requireThat(
      text !== undefined && row.source?.replaceAll("\r\n", "\n").replace(/^\uFEFF/, "") === text,
      "stale-eslint-source",
    );
    const file = parseSource(path, text);
    const lines = file.getLineStarts();
    function offset(line?: number, column?: number) {
      const start = line && lines[line - 1];
      requireThat(line && column && start !== undefined, "invalid-eslint-location");
      const index = start + column - 1;
      requireThat(index <= (lines[line] ?? file.text.length), "invalid-eslint-location");
      return index;
    }
    const ranges = messages.map((m) => ({
      message: m,
      start: offset(m.line, m.column),
      end: offset(m.endLine, m.endColumn),
    }));
    const byStart = Map.groupBy(ranges, (r) => r.start);
    const expressions = new Map<number, ts.Node>();
    visit(file, (n) => {
      if (!ts.isExpression(n)) return;
      const start = n.getStart(file);
      if (byStart.get(start)?.some((r) => r.end === n.end)) expressions.set(start, n);
    });
    for (const { message, start, end } of ranges) {
      requireThat(start < end, "invalid-eslint-location");
      const expr = expressions.get(start);
      const output = text.slice(start, end);
      issues.push({
        kind: "redundant-condition",
        path,
        line: message.line,
        output: output.slice(0, 160),
        uncertain: true,
        anchor: expr && expr.end === end ? conditionAnchor(expr) : digest(["eslint", output]),
        reason: "Typed ESLint reported a redundant condition. " + message.message,
      });
    }
  }
  return { files, issues };
}

export function eslintIssues(
  reports: { base: unknown; head: unknown },
  before: Tree,
  after: Tree,
  readBase?: (path: string) => string,
  readHead?: (path: string) => string,
) {
  const a = scan(reports.base, before, readBase),
    b = scan(reports.head, after, readHead);
  requireThat(a.files.size || b.files.size, "empty-eslint-comparison");
  for (const path of new Set([...a.files, ...b.files]))
    if (Object.hasOwn(before, path) && Object.hasOwn(after, path))
      requireThat(a.files.has(path) && b.files.has(path), "mismatched-eslint-scope");
  return { before: a.issues, after: b.issues };
}
