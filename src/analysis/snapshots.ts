import ts from "typescript";
import { assertion } from "./assertions.js";
import { enabledRegistration } from "./execution.js";
import { isTest, parseSource, testName, testScope, visit } from "./syntax.js";

export function snapshotOwner(path: string) {
  const match = /^(.*\/)?__snapshots__\/([^/]+)\.snap$/.exec(path);
  if (!match) return;
  const test = (match[1] ?? "") + match[2]!;
  return isTest(test) ? test : undefined;
}

type Site = { scope: string; inputs: string[]; start: number; end: number };

// A conventional sidecar and exact key are both required. Do not guess the
// runtime ordinal of a loop, conditional, table or repeated assertion.
export function snapshotSites(path: string, source: string | ts.SourceFile) {
  const sites = new Map<string, Site | null>();
  const scopes = new Set<string>(),
    repeated = new Set<string>();
  const file = typeof source === "string" ? parseSource(path, source) : source;
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const name = testName(node);
    if (!name || name.group) return;
    const scope = testScope(node);
    if (scopes.has(scope)) repeated.add(scope);
    scopes.add(scope);
    if (name.table || scope.includes("<dynamic>") || !enabledRegistration(node)) return;
    const fn = node.arguments.find((arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg));
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return;
    const checks: ts.CallExpression[] = [];
    visit(fn.body, (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        /^(?:toMatchSnapshot|toThrowErrorMatchingSnapshot)$/.test(n.expression.name.text)
      )
        checks.push(n);
    });
    const check = checks[0];
    if (
      !check ||
      checks.length !== 1 ||
      check.questionDotToken ||
      !ts.isPropertyAccessExpression(check.expression)
    )
      return;
    const direct = check.parent;
    if (fn.body !== check && !(ts.isExpressionStatement(direct) && direct.parent === fn.body)) return;
    const a = assertion(check);
    if (!a?.expression || a.negated) return;
    const label = check.arguments[0];
    if (check.arguments.length > 1 || (label && !ts.isStringLiteralLike(label))) return;
    const inputs = ts.isCallExpression(a.expression)
      ? a.expression.arguments.flatMap((arg) =>
          ts.isStringLiteralLike(arg) && arg.text.length ? [arg.text] : [],
        )
      : [];
    // Vitest joins suites and a hint with " > ". Jest uses spaces and
    // a colon. Collisions under either runner are ambiguous.
    const keys = new Set([
      scope + (label ? " > " + label.text : "") + " 1",
      scope.replaceAll(" > ", " ") + (label ? ": " + label.text : "") + " 1",
    ]);
    const start = check.expression.name.getStart(),
      end = check.expression.name.end;
    for (const key of keys) sites.set(key, sites.has(key) ? null : { scope, inputs, start, end });
  });
  for (const [key, site] of sites) if (site && repeated.has(site.scope)) sites.set(key, null);
  return sites;
}

// Vitest 4 signals a mismatch using Error rather than AssertionError. Keep
// that exception local to a known key and the actual matcher token.
export function snapshotMismatch(headline: string) {
  return /^Error: Snapshot `([^`\r\n]+)` mismatched$/.exec(headline)?.[1];
}
export function snapshotAt(file: ts.SourceFile, key: string, offset: number, scope?: string) {
  const site = snapshotSites(file.fileName, file).get(key);
  return (
    !!site && (scope === undefined || scope === site.scope) && offset >= site.start && offset < site.end
  );
}

export function snapshotInputLoss(left: Site, right: Site, before: string, after: string) {
  // Never echo arbitrary snapshot contents or test inputs in a report.
  return left.inputs.some(
    (input) => right.inputs.includes(input) && before.includes(input) && !after.includes(input),
  );
}
