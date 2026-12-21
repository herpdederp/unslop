import ts from "typescript";
import { digest, type Tree } from "../core.js";
import { assertion } from "../analysis/assertions.js";
import { evidenceBatch } from "../analysis/evidence.js";
import { enabledRegistration } from "../analysis/execution.js";
import { snapshotOwner, snapshotMismatch, snapshotAt } from "../analysis/snapshots.js";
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

function combined(implementation: Tree, tests: Tree, helpers: Set<string>): Tree {
  const support = (p: string) =>
    helpers.has(p) || isTest(p) || !!snapshotOwner(p) || /(?:^|\/)(?:__tests__|tests?|specs?)\//i.test(p);
  return Object.fromEntries([
    ...Object.entries(implementation).filter(([p]) => !support(p)),
    ...Object.entries(tests).filter(([p]) => support(p)),
  ]);
}

type Phase = "before" | "after";
// Require one active registration and an assertion inside it or inside
// its verified helper with a matching caller frame. Exclude setup failures.
function registration(file: ts.SourceFile, target: RewriteTarget, tree: Tree, phase: Phase) {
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
    const key = snapshotMismatch(message.split(/\r?\n/, 1)[0]!);
    if (!key && !/^AssertionError(?:\s*\[[^\]]+\])?:/.test(message)) return false;
    const frames = message
      .split("\n")
      .filter((line) => /^\s+at .*\/work\/source\//.test(line))
      .map((line) => line.match(/\/work\/source\/(.+):(\d+):(\d+)\)?\s*$/));
    const position = frames[0];
    if (!position) return false;
    if (position[1] !== target.path) {
      if (key) return false;
      const path = position[1]!;
      const caller = frames[1];
      if (!tree[path] || caller?.[1] !== target.path) return false;
      const site = file.getPositionOfLineAndCharacter(Number(caller[2]) - 1, Number(caller[3]) - 1);
      if (site < call.getStart() || site >= call.end) return false;
      const offset = parseSource(path, tree[path]).getPositionOfLineAndCharacter(
        Number(position[2]) - 1,
        Number(position[3]) - 1,
      );
      return !!target.helpers?.some(
        (h) => h.path === path && h[phase].some(([start, end]) => offset >= start && offset < end),
      );
    }
    const offset = file.getPositionOfLineAndCharacter(Number(position[2]) - 1, Number(position[3]) - 1);
    if (key) return snapshotAt(file, key, offset, target.scope);
    let matched = false;
    visit(call, (n) => {
      if (ts.isCallExpression(n) && offset >= n.getStart(file) && offset < n.end && assertion(n))
        matched = true;
    });
    return matched;
  };
}
type Result = { cell: Cell; fingerprint?: string };
function observed(
  input: unknown,
  source: ts.SourceFile,
  targets: RewriteTarget[],
  tree: Tree,
  phase: Phase,
): Result[] {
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
  const active = new Map(
    targets.map((target) => [target.scope, registration(source, target, tree, phase)]),
  );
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
  const targets = rewriteTargets(before, after, changed, batch);
  if (!targets.length) return;
  const active = targets.filter((t) => !t.uncertain);
  const helpers = new Set(active.flatMap((t) => t.helpers?.map((h) => h.path) ?? []));
  const rows = new Map<string, Matrix>();
  for (const { test } of targets)
    rows.set(test, {
      test,
      originalOnBase: "unavailable",
      originalOnCandidate: "unavailable",
      rewrittenOnBase: "unavailable",
      rewrittenOnCandidate: "unavailable",
    });
  async function replay(phase: Phase, base: Tree, candidate: Tree) {
    // A move can split a file or join several. Group each version separately
    // so that sibling failures are attributed to the right registrations.
    const version = active.map((t) => (phase === "before" && t.original ? { ...t, ...t.original } : t));
    for (const [path, group] of Map.groupBy(version, (t) => t.path)) {
      const source = parseSource(path, base[path]!);
      async function check(tree: Tree) {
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
            return observed(input, source, group, tree, phase);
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
      const [a, b] = await Promise.all([check(base), check(candidate)]);
      group.forEach(({ test }, i) => {
        const row = rows.get(test)!;
        if (phase === "before") {
          row.originalOnBase = a[i]!;
          row.originalOnCandidate = b[i]!;
        } else {
          row.rewrittenOnBase = a[i]!;
          row.rewrittenOnCandidate = b[i]!;
        }
      });
    }
  }
  await replay("before", before, combined(after, before, helpers));
  await replay("after", combined(before, after, helpers), after);
  const tests = [...rows.values()];
  return { binding: digest(plan.binding), execution: plan.execution, repeats: 2, tests };
}
