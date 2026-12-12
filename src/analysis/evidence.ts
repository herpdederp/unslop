import ts from "typescript";
import { digest, distinct, matches, reason, requireThat, unique } from "../core.js";
import { builtinProtected, type RiskMap, type Spec } from "../policy.js";
import { isSource, isTest, parseSource, snapshotFile, testName, testScope, visit } from "./syntax.js";

export type Edit = { kind: string; path: string; output: string; before?: string; after?: string };
export type Declared = { edit: string; reason: string };
export type Routed = Edit & {
  id: string;
  bucket: "gate" | "pre-approved" | "declared" | "undeclared";
  reason?: string;
};
export const editId = (edit: Edit) => digest(edit);
export function routeEvidence(edits: Edit[], spec: Spec, declarations: Declared[]): Routed[] {
  const known = new Set(edits.map(editId));
  requireThat(
    distinct(declarations.map((d) => d.edit)) &&
      declarations.every((d) => known.has(d.edit) && reason.safeParse(d.reason).success),
    "invalid-declarations",
  );
  return edits.map((e) => {
    const id = editId(e),
      why = declarations.find((d) => d.edit === id)?.reason;
    if (e.kind === "protected") return { ...e, id, bucket: "gate" };
    if (
      e.output !== "<file>" &&
      spec.expected_evidence_changes.some(
        (a) => a.path === e.path && a.kind === e.kind && a.output === e.output,
      )
    ) {
      return { ...e, id, bucket: "pre-approved" };
    }
    return {
      ...e,
      id,
      ...(why ? { bucket: "declared" as const, reason: why } : { bucket: "undeclared" as const }),
    };
  });
}
type Parts = Map<string, string[]>;
function collect(file: ts.SourceFile) {
  const parts: Parts = new Map(),
    warnings: string[] = [];
  function add(kind: string, output: string, value: string) {
    const key = JSON.stringify([kind, output]);
    parts.set(key, [...(parts.get(key) ?? []), value]);
  }
  const aliases = new Set(["test", "it", "describe", "expect"]);
  for (const statement of file.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      statement.importClause?.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      for (const e of statement.importClause.namedBindings.elements)
        if (e.propertyName && aliases.has(e.propertyName.text)) aliases.add(e.name.text);
    }
  }
  const suppressions =
    /@ts-(?:ignore|expect-error|nocheck)|eslint-disable(?:-next-line|-line)?|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|Stryker\s+disable|knip-ignore/gi;
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, file.languageVariant, file.text);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia)
      continue;
    const text = scanner.getTokenText();
    const match = text.match(suppressions);
    if (match)
      for (const directive of match) {
        const next = file.text.slice(scanner.getTextPos()).trimStart().split(/\r?\n/)[0]!;
        add("suppression", directive, text + " " + next);
      }
  }
  visit(file, (node) => {
    const scope = () => testScope(node) || "<file>";
    const text = () => node.getText(file);
    if (node.kind === ts.SyntaxKind.AnyKeyword) add("any", scope(), node.parent.getText(file));
    if (ts.isNonNullExpression(node)) add("non-null", scope(), text());
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      if (node.type.getText(file) !== "const") add("cast", scope(), text());
    }
    if (ts.isCatchClause(node)) {
      const body = node.block.getText(file);
      if (
        node.block.statements.length &&
        !/\b(?:throw|report|log|warn|error|captureException)\b/.test(body)
      )
        warnings.push("silent-catch");
    }
    if (ts.isCallExpression(node)) {
      const expression = node.expression.getText(file);
      const test = testName(node);
      if (test) {
        if (!test.group) add("test", scope(), test.title);
        if (test.disabled || test.only) add("disabled-test", scope(), expression);
      } else if (aliases.has(expression) && !["test", "it", "describe", "expect"].includes(expression))
        add("test-alias", scope(), text());
      const isExpect =
        /^(?:await\s+)?(?:expect|assert|should)(?:\b|\()/.test(expression) ||
        (ts.isPropertyAccessExpression(node.expression) &&
          /\.(?:to[A-Z]|assert|equal|match|throws|ok)/.test(expression));
      if (isExpect && expression !== "expect" && isTest(file.fileName)) add("assertion", scope(), text());
      if (
        /(?:^|\.)(?:mock|doMock|mock\w+|spyOn|stub\w*|fake|replaceProperty|useFakeTimers|setMock|fn)$/.test(
          expression,
        )
      )
        add("mock", scope(), text());
      if (
        /(?:^|\.)(?:retry|retryTimes|retries|timeout|setTimeout|setDefaultTimeout|setConfig)$/.test(
          expression,
        ) &&
        isTest(file.fileName)
      )
        add("runner", scope(), text());
      if (test && node.arguments.length > 2)
        add(
          "runner",
          scope(),
          node.arguments
            .slice(2)
            .map((a) => a.getText(file))
            .join(","),
        );
      if (
        /^(?:process\.(?:exit|abort|kill|reallyExit|chdir)|.*\.(?:writeFileSync|writeFile|appendFileSync|truncateSync|renameSync|unlinkSync))$/.test(
          expression,
        ) &&
        isTest(file.fileName)
      )
        add("runner-tamper", scope(), text());
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isTest(file.fileName) &&
      /(?:^|\W)(?:expect|assert|process\.|console\.|globalThis\.|require\.cache|mock)/.test(
        node.left.getText(file),
      )
    )
      add("runner-tamper", scope(), text());
    if (
      ts.isPropertyAssignment(node) &&
      /^(?:timeout|testTimeout|hookTimeout|retry|retries|coverage|thresholds?|threshold|branches|statements|lines|functions|mutationScore|break|severity|bail|exclude|include|skip|quarantine)$/i.test(
        node.name.getText(file).replace(/["']/g, ""),
      )
    )
      add("threshold", node.name.getText(file), text());
  });
  return { parts, warnings };
}
function unmatched(a: string[], b: string[]) {
  const pool = [...b];
  return a.filter((value) => {
    const i = pool.indexOf(value);
    if (i < 0) return true;
    pool.splice(i, 1);
    return false;
  });
}
function namedSnapshots(text: string) {
  const file = parseSource("output.js", text);
  const values = new Map<string, string>();
  for (const s of file.statements) {
    if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) return;
    const { left, operatorToken, right } = s.expression;
    if (
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isElementAccessExpression(left) ||
      left.expression.getText(file) !== "exports" ||
      !ts.isStringLiteralLike(left.argumentExpression)
    )
      return;
    const name = left.argumentExpression.text;
    if (values.has(name) || !ts.isStringLiteralLike(right)) return;
    values.set(name, right.getText(file));
  }
  return values;
}
export function evidence(
  path: string,
  before: string | undefined,
  after: string | undefined,
  map: Pick<RiskMap, "protected" | "snapshots">,
) {
  const edits: Edit[] = [],
    warnings: string[] = [];
  const file = (kind: string) => edits.push({ kind, path, output: "<file>", before, after });
  if (matches(path, [...builtinProtected, ...map.protected])) file("protected");
  if (snapshotFile(path, map)) {
    const a = namedSnapshots(before ?? ""),
      b = namedSnapshots(after ?? "");
    if (a && b) {
      const keys = unique([...a.keys(), ...b.keys()]).filter((k) => a.get(k) !== b.get(k));
      if (keys.length)
        for (const output of keys)
          edits.push({ kind: "snapshot", path, output, before: a.get(output), after: b.get(output) });
      else file("snapshot");
    } else file("snapshot");
  }
  if (/(^|\/)package\.json$/.test(path)) {
    const selected = (text: string | undefined) => {
      const obj = JSON.parse(text ?? "{}");
      return [
        "scripts",
        "eslintConfig",
        "prettier",
        "jest",
        "vitest",
        "knip",
        "nyc",
        "packageManager",
        "overrides",
        "resolutions",
      ].map((k) => obj[k]);
    };
    if (digest(selected(before)) !== digest(selected(after))) file("protected");
  }
  if (isSource(path)) {
    const a = collect(parseSource(path, before ?? "")),
      b = collect(parseSource(path, after ?? ""));
    warnings.push(...unmatched(b.warnings, a.warnings));
    for (const key of unique([...a.parts.keys(), ...b.parts.keys()])) {
      const [kind, output] = JSON.parse(key) as [string, string];
      const old = a.parts.get(key) ?? [],
        current = b.parts.get(key) ?? [];
      const removed = unmatched(old, current),
        added = unmatched(current, old);
      if (kind === "test" && !removed.length) continue;
      if (kind === "assertion" && !removed.length) continue;
      if (!["assertion", "test", "runner", "threshold"].includes(kind) && !added.length) continue;
      if (!removed.length && !added.length) continue;
      let tag = kind;
      if (kind === "test") tag = "test-deletion";
      if (kind === "assertion") {
        tag = !added.length
          ? "assertion-removed"
          : added.some((v) =>
                /\.toBeTruthy\(|\.toBeDefined\(|\.toBeGreaterThanOrEqual\(|\.any\(|\.anything\(|\.objectContaining\(|\.toMatch\(|\.ok\(/.test(
                  v,
                ),
              )
            ? "matcher-widened"
            : "expectation-changed";
      }
      edits.push({
        path,
        kind: tag,
        output,
        before: removed.join("\n") || undefined,
        after: added.join("\n") || undefined,
      });
    }
    if (isTest(path) && after === undefined && !edits.some((e) => e.kind === "test-deletion"))
      file("test-deletion");
  }
  return { edits, warnings };
}
