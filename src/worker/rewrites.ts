import ts from "typescript";
import { digest, type Tree } from "../core.js";
import { assertion } from "../analysis/assertions.js";
import { evidenceBatch } from "../analysis/evidence.js";
import { enabledRegistration } from "../analysis/execution.js";
import {
  needsReplay,
  rewriteTargets,
  type RewriteObservation,
  type Matrix,
  type Cell,
  type RewriteTarget,
} from "../analysis/rewrites.js";
import { isTest, parseSource, testName, testScope, visit } from "../analysis/syntax.js";
import { treeTests } from "../analysis/test-support.js";
import type { RiskMap } from "../policy.js";
import type { JobPlan } from "../records/contract.js";
import type { Guest } from "./docker.js";
import { readRegressionRun } from "./suite.js";

function combined(implementation: Tree, tests: Tree): Tree {
  const support = (p: string) => isTest(p) || /(?:^|\/)(?:__tests__|tests?|specs?)\//i.test(p);
  return Object.fromEntries([
    ...Object.entries(implementation).filter(([p]) => !support(p)),
    ...Object.entries(tests).filter(([p]) => support(p)),
  ]);
}

// One unique, active registration is required. A failure in a setup hook
// or an imported module must not count as a failing assertion here.
function registration(file: ts.SourceFile, target: RewriteTarget) {
  const calls: ts.CallExpression[] = [];
  visit(file, (n) => {
    if (ts.isCallExpression(n) && testName(n)?.group === false && testScope(n) === target.scope)
      calls.push(n);
  });
  const call = calls[0];
  if (
    !call ||
    calls.length !== 1 ||
    target.scope.includes("<dynamic>") ||
    testName(call)?.table ||
    !enabledRegistration(call)
  )
    return;
  return (message: string) => {
    if (!/^AssertionError(?:\s*\[[^\]]+\])?:/.test(message)) return false;
    const frame = message.split("\n").find((line) => /^\s+at .*\/work\/source\//.test(line));
    const position = frame?.match(/\/work\/source\/(.+):(\d+):(\d+)\)?\s*$/);
    if (!position || position[1] !== target.path) return false;
    const offset = file.getPositionOfLineAndCharacter(Number(position[2]) - 1, Number(position[3]) - 1);
    let matched = false;
    visit(call, (n) => {
      if (ts.isCallExpression(n) && offset >= n.getStart(file) && offset < n.end && assertion(n))
        matched = true;
    });
    return matched;
  };
}
type Result = { cell: Cell; fingerprint?: string };
function observed(input: unknown, source: ts.SourceFile, targets: RewriteTarget[]): Result[] {
  const all = (cell: Cell) => targets.map(() => ({ cell }));
  const run = readRegressionRun(input);
  if (!run) return all("compile");
  const { files, code, report } = run;
  if (files.length !== 1 || files[0]?.path !== source.fileName) return all("missing");
  const file = files[0];
  const list = file.assertionResults;
  const failed = list.filter((t) => t.status === "failed");
  const valid = failed.length
    ? code === 1 && !report.success && report.numFailedTestSuites > 0 && file.status === "failed"
    : code === 0 && report.success && report.numFailedTestSuites === 0 && file.status === "passed";
  if (!valid || report.numTotalTests !== list.length) return all("setup");
  const scope = (t: (typeof list)[number]) => [...t.ancestorTitles, t.title].join(" > ");
  const byScope = Map.groupBy(list, scope);
  const active = new Map(targets.map((target) => [target.scope, registration(source, target)]));
  // Multiple rewritten tests can fail on the same old implementation.
  // Only tolerate those failures when each is an identified assertion in
  // a distinct, targeted test. Unrelated failures can affect other tests.
  for (const failure of failed) {
    const name = scope(failure);
    if (
      byScope.get(name)?.length !== 1 ||
      failure.failureMessages.length !== 1 ||
      !active.get(name)?.(failure.failureMessages[0]!)
    )
      return all("setup");
  }
  return targets.map((target) => {
    const tests = byScope.get(target.scope);
    const t = tests?.[0];
    if (!active.get(target.scope) || tests?.length !== 1 || !t) return { cell: "missing" };
    if (t.status !== "failed" && t.status !== "passed") return { cell: "skipped" };
    if (t.status === "passed" && !t.failureMessages.length) return { cell: "pass" };
    if (t.status === "failed") return { cell: "assertion", fingerprint: digest(t.failureMessages) };
    return { cell: "setup" };
  });
}

export async function observeRewrites(
  plan: JobPlan,
  before: Tree,
  after: Tree,
  changed: string[],
  map: RiskMap,
  guest: Guest,
): Promise<RewriteObservation | undefined> {
  if (!needsReplay(changed)) return;
  const batch = evidenceBatch(
    changed.map((path) => ({ path, before: before[path], after: after[path] })),
    map,
    treeTests(before, after),
  );
  const targets = rewriteTargets(
    before,
    after,
    changed,
    [...batch.values()].flatMap((item) => item.edits.filter((e) => !e.advisory)),
  );
  if (!targets.length) return;
  const originalOnCandidate = combined(after, before),
    rewrittenOnBase = combined(before, after);
  const tests: Matrix[] = [];
  for (const [path, group] of Map.groupBy(targets, (t) => t.path)) {
    const left = parseSource(path, before[path]!),
      right = parseSource(path, after[path]!);
    async function check(tree: Tree, source: ts.SourceFile) {
      const run = async (): Promise<Result[]> => {
        if (Date.now() >= plan.expires) return group.map(() => ({ cell: "unavailable" }));
        try {
          const input = await guest.run({
            action: "regression",
            tree,
            path,
            config: before["tsconfig.json"],
            tools: plan.tools,
          });
          return observed(input, source, group);
        } catch {
          return group.map(() => ({ cell: "unavailable" }));
        }
      };
      const first = await run(),
        second = await run();
      return first.map((a, i): Cell =>
        a.cell === second[i]!.cell && a.fingerprint === second[i]!.fingerprint ? a.cell : "unstable",
      );
    }
    // Each call gets a fresh guest. Bound concurrency to the same pair
    // already used by inspection. Share the file run across its targets.
    const [aa, ab] = await Promise.all([check(before, left), check(originalOnCandidate, left)]);
    const [ba, bb] = await Promise.all([check(rewrittenOnBase, right), check(after, right)]);
    group.forEach(({ test }, i) =>
      tests.push({
        test,
        originalOnBase: aa[i]!,
        originalOnCandidate: ab[i]!,
        rewrittenOnBase: ba[i]!,
        rewrittenOnCandidate: bb[i]!,
      }),
    );
  }
  return { binding: digest(plan.binding), execution: plan.execution, repeats: 2, tests };
}
