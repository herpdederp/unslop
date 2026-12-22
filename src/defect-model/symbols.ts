import ts from "typescript";
import { isTest } from "../analysis/syntax.js";

const auxiliary =
  /(?:^|\/)(?:__fixtures__|__mocks__|fixtures?|mocks?|e2e|spec|benchmarks?|stories|examples?|demos?|playgrounds?|docs?|dist|vendor|generated|__snapshots__)(?:$|\/)|\.(?:stories|generated|d|config|e2e|fixture|mock|spec|test|bench)\.[cm]?[jt]sx?$/i;
const categories = ["existing", "new", "auxiliary", "test"] as const;
export type Category = (typeof categories)[number];

export function category(path: string, diff: string): Category {
  if (isTest(path)) return "test";
  if (auxiliary.test(path)) return "auxiliary";
  return /\nnew file mode /.test(diff) ? "new" : "existing";
}

function bucket() {
  return { files: 0, lines: 0, characters: 0, names: new Map<string, number>(), shapes: new Set<string>() };
}

// Unsupervised TypeScript tokenizer for JS and TS fragments. Keep identifiers
// case sensitive. Each name counts once per file, including across hunks.
// A second vocabulary captures local syntax independently of spelling.
export function symbols() {
  const groups = { existing: bucket(), new: bucket(), auxiliary: bucket(), test: bucket() };
  let scope = 0;
  function file(path: string, diff: string, lines: number) {
    const group = groups[category(path, diff)];
    group.files++;
    group.lines += lines;
    const seen = new Set<string>();
    return (text: string, characters: number) => {
      group.characters += characters;
      if (!text) return;
      const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
      let previous: ts.SyntaxKind | undefined;
      let current = scanner.scan();
      while (current !== ts.SyntaxKind.EndOfFileToken) {
        const raw = scanner.getTokenText();
        const id = current === ts.SyntaxKind.Identifier;
        if (id) {
          const key = raw.slice(0, 140);
          if (!seen.has(key)) scope++;
          seen.add(key);
          group.names.set(key, 1 + (group.names.get(key) ?? 0));
        }
        const next = scanner.scan();
        if (
          id ||
          current === ts.SyntaxKind.StringLiteral ||
          current === ts.SyntaxKind.NumericLiteral ||
          /^(?:null|undefined|true|false|void|NaN|this|Infinity|if|else|case|switch|while|for|[?]|[?][?]|[?][.]|&&|\|\||[!=]==?|[<>]=?|typeof|instanceof|in|await|async|yield|new|delete|try|catch|throw|finally|return|break|continue|class|function|[+\-*/%]?=|\+\+|--)$/.test(
            raw,
          )
        ) {
          group.shapes.add(
            [previous, current, next === ts.SyntaxKind.EndOfFileToken ? undefined : next].join(","),
          );
        }
        previous = current;
        current = next;
      }
    };
  }
  function finish() {
    let shapes = 0,
      common = 0,
      exposure = 0;
    const distribution: Record<string, number> = {};
    for (const name of categories) {
      const g = groups[name];
      shapes += g.shapes.size;
      for (const n of g.names.values()) {
        exposure += Math.sqrt(n);
        if (n > 1) common += Math.sqrt(n);
      }
      for (const field of ["lines", "characters", "files"] as const) {
        distribution[name + "." + field] = g[field];
        for (const [key, weight] of [
          ["all", 1],
          ["primary", name === "new" || name === "existing" ? 1 : 0],
          ["weighted", name === "existing" ? 1 : name === "new" ? 0.5 : 0.25],
        ] as const) {
          const id = key + "." + field;
          distribution[id] = (distribution[id] ?? 0) + g[field] * weight;
        }
      }
    }
    return { scope, shapes, common, exposure, distribution };
  }
  return { file, finish };
}
