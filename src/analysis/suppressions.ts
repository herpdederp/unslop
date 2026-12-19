import type ts from "typescript";
import { comments } from "./syntax.js";

const directives =
  /@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint)-disable(?:-next-line|-line)?|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|Stryker\s+disable|knip-ignore/gi;
const biome = /^[ \t]*(?:\*+[ \t]*)?biome[-_]ignore(?:-(all|start|end))?[ \t]+([^\r\n:\u2028\u2029]+)/gim;
const categories = /^(?:(?:lint|assist|format|syntax)(?:\/[\w.-]+)*(?:\([^)]*\))?(?: |$))+$/;
type Suppression = { output: string; value: string; line: number };

export function suppressions(file: ts.SourceFile) {
  const results: Suppression[] = [];
  if (file.text.search(directives) < 0 && !/biome[-_]ignore/i.test(file.text)) return results;

  const fixture = /\.type-tests\.tsx?$/i.test(file.fileName);
  const lineAt = (pos: number) => file.getLineAndCharacterOfPosition(pos).line + 1;
  // Ranges for different rules can overlap. Keep the opening location and
  // pair only matching rules, even when the explanations are different.
  const ranges = new Map<string, Suppression[]>();
  for (const range of comments(file)) {
    const text = file.text.slice(range.pos, range.end);
    const next = () => file.text.slice(range.end).trimStart().split(/\r?\n/, 1)[0]!;
    const biomeLines = new Set<number>();
    const body = text.slice(2, text.startsWith("/*") ? -2 : undefined);
    for (const match of body.matchAll(biome)) {
      const scope = match[1]?.toLowerCase();
      const rule = match[2]!.trim().replace(/\s+/g, " ");
      if (!categories.test(rule)) continue;
      const line = lineAt(range.pos + 2 + match.index);
      biomeLines.add(line);
      if (scope === "end") {
        const start = ranges.get(rule)?.pop();
        if (start) {
          start.output = "biome-ignore-start [range] " + rule;
          // Widening a range matters, shifting both ends together does not.
          start.value += "\n" + (line - start.line) + " " + text;
        } else results.push({ output: "biome-ignore-end [unmatched end] " + rule, value: text, line });
      } else if (scope === "start") {
        const start = {
          output: "biome-ignore-start [unmatched start] " + rule,
          value: text + " " + next(),
          line,
        };
        const stack = ranges.get(rule) ?? [];
        stack.push(start);
        ranges.set(rule, stack);
        results.push(start);
      } else if (scope === "all") {
        results.push({ output: "biome-ignore-all [file] " + rule, value: text, line });
      } else results.push({ output: "biome-ignore [next line] " + rule, value: text + " " + next(), line });
    }
    for (const match of text.matchAll(directives)) {
      const line = lineAt(range.pos + match.index);
      // A Biome reason can mention a previous suppression from another tool.
      if (biomeLines.has(line)) continue;
      const negative = fixture && match[0].toLowerCase() === "@ts-expect-error";
      results.push({
        output: negative ? "@ts-expect-error [negative type test]" : match[0],
        value: text + " " + next(),
        line,
      });
    }
  }
  return results;
}
