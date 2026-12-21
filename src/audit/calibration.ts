import ts from "typescript";
import type { Change } from "../analysis/evidence.js";
import { frameworkName, isTest, parseSource, testName, testScope, visit } from "../analysis/syntax.js";

export const calibrationMetrics = [
  { id: "growth-test", label: "Test file growth over 100 lines" },
  { id: "growth-other", label: "Non-test file growth over 100 lines" },
  { id: "new-conditional", label: "New conditional test or suite" },
  { id: "existing-conditional", label: "Conditional guard on existing or ambiguous scope" },
  { id: "platform-conditional", label: "Platform reference in a test guard" },
  { id: "unconditional-test", label: "Unconditional skip, focus or expected failure" },
  { id: "calibrated-weakening", label: "Weakening excluding new conditional tests" },
  { id: "calibrated-blocked", label: "Any blocker excluding new conditional tests" },
];

export const weakeningKinds: ReadonlySet<string> = new Set([
  "test-deletion",
  "disabled-test",
  "runtime-skip",
  "parameter-rows-removed",
  "assertion-removed",
  "assertion-swallowed",
  "assertion-unreachable",
  "assertion-bypassed",
  "mock-on-changed-module",
  "property-runs-reduced",
  "matcher-widened",
  "literal-assertion",
  "self-comparison",
]);

type Finding = {
  kind: string;
  severity: string;
  path: string;
  line?: number;
  side?: string;
  output: string;
};

// Inspect the builder chain of a recognized test. Rows supplied to .each(),
// comments, and the test body are not part of the execution condition.
function guard(call: ts.CallExpression) {
  let expression = call.expression;
  let conditional = false,
    platform = false;
  while (!ts.isIdentifier(expression)) {
    if (ts.isPropertyAccessExpression(expression)) {
      if (/^(skip|only|todo|fails)$/.test(expression.name.text)) return "unconditional";
      expression = expression.expression;
    } else if (ts.isTaggedTemplateExpression(expression)) expression = expression.tag;
    else if (ts.isCallExpression(expression)) {
      const callee = expression.expression;
      if (ts.isPropertyAccessExpression(callee) && /^(skipIf|runIf)$/.test(callee.name.text)) {
        let arg = expression.arguments[0];
        if (!arg || expression.arguments.length !== 1) return;
        while (ts.isParenthesizedExpression(arg) || ts.isAsExpression(arg) || ts.isSatisfiesExpression(arg))
          arg = arg.expression;
        const skip = callee.name.text === "skipIf";
        if (arg.kind === (skip ? ts.SyntaxKind.TrueKeyword : ts.SyntaxKind.FalseKeyword))
          return "unconditional";
        conditional = true;
        visit(arg, (node) => {
          if (ts.isIdentifier(node) && /(?:^platform|Platform)$/.test(node.text)) platform = true;
        });
      }
      expression = callee;
    } else return;
  }
  if (/^[fx]/.test(frameworkName(expression))) return "unconditional";
  if (conditional) return platform ? "platform" : "conditional";
  return;
}

function tests(path: string, text: string | undefined) {
  const calls = new Map<string, ts.CallExpression[]>();
  if (!text) return calls;
  visit(parseSource(path, text), (node) => {
    if (!ts.isCallExpression(node) || !testName(node)) return;
    const key = testScope(node) || "<file>";
    const group = calls.get(key);
    if (group) group.push(node);
    else calls.set(key, [node]);
  });
  return calls;
}

// A suite can delegate to a function that registers pre-existing tests.
// A new suite name alone cannot establish that it adds new coverage.
function opaqueSuite(call: ts.CallExpression) {
  if (!testName(call)?.group) return false;
  let nestedTest = false;
  for (const arg of call.arguments.slice(1)) {
    if (!ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)) continue;
    visit(arg.body, (node) => {
      if (ts.isCallExpression(node) && testName(node)?.group === false) nestedTest = true;
    });
  }
  return !nestedTest;
}

// Only omit a guard from the narrower measure when its static scope is new
// and unique. A new suite can still wrap old tests moved in this landing.
function classifyGuards(change: Change, findings: Finding[], active: Set<string>) {
  const before = tests(change.path, change.before);
  const after = tests(change.path, change.after);
  const moves = findings.filter(
    (f) => f.kind === "test-moved" || f.kind === "test-moved-unverified" || f.kind === "test-renamed",
  );
  for (const f of findings) {
    if (f.kind !== "disabled-test" || f.severity !== "blocking") continue;
    const calls = after.get(f.output) ?? [];
    const candidates = calls.filter(
      (n) =>
        f.side === "after" &&
        n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1 === f.line,
    );
    const call = candidates.length === 1 ? candidates[0] : undefined;
    const kind = call && guard(call);
    if (kind === "unconditional") active.add("unconditional-test");
    else if (call && kind) {
      if (kind === "platform") active.add("platform-conditional");
      const end = call.getSourceFile().getLineAndCharacterOfPosition(call.end).line + 1;
      const moved = moves.some((m) => !m.line || (m.line >= f.line! && m.line <= end));
      if (
        !before.has(f.output) &&
        calls.length === 1 &&
        !/<dynamic>|<file>/.test(f.output) &&
        !moved &&
        !opaqueSuite(call)
      ) {
        active.add("new-conditional");
        continue;
      }
      active.add("existing-conditional");
    }
    active.add("calibrated-weakening");
  }
}

// Add context only to historical comparisons. Every original finding, its
// severity, and the standalone checker's decisions stay intact.
export function calibrate(changes: Change[], findings: Finding[]): string[] {
  const active = new Set<string>();
  const guarded = new Set<string>();
  for (const f of findings) {
    if (f.kind === "growth") active.add(isTest(f.path) ? "growth-test" : "growth-other");
    if (f.severity !== "blocking" || !weakeningKinds.has(f.kind)) continue;
    if (f.kind === "disabled-test") guarded.add(f.path);
    else active.add("calibrated-weakening");
  }
  if (guarded.size) {
    const perFile = Map.groupBy(findings, (f) => f.path);
    for (const change of changes)
      if (guarded.delete(change.path)) classifyGuards(change, perFile.get(change.path)!, active);
    if (guarded.size) active.add("calibrated-weakening");
  }
  if (
    active.has("calibrated-weakening") ||
    findings.some((f) => f.severity === "blocking" && !weakeningKinds.has(f.kind))
  )
    active.add("calibrated-blocked");
  return [...active];
}
