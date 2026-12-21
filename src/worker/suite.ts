import { z } from "zod";
import { digest, distinct, filePath, requireThat, sameSet, type Tree } from "../core.js";
import type { Suite } from "../policy.js";
import { completeSuite, type JobPlan, type SuiteReport } from "../records/contract.js";
import { isTest, testsIn } from "../analysis/syntax.js";
import type { Guest } from "./docker.js";

const output = z.object({ code: z.int(), events: z.unknown() });
const list = z.array(z.object({ name: z.string(), file: z.string() }));
const suite = z.object({
  numTotalTests: z.int().nonnegative(),
  numFailedTestSuites: z.int().nonnegative(),
  success: z.boolean(),
  testResults: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      assertionResults: z.array(
        z.object({
          title: z.string(),
          ancestorTitles: z.array(z.string()),
          status: z.string(),
          failureMessages: z.array(z.string()),
        }),
      ),
    }),
  ),
});
const relative = (p: string) => filePath.parse(p.replace(/^\/work\/source\//, ""));
export function observeSuite(expected: Suite, tree: Tree, discovery: unknown, execution: unknown) {
  const collected = output.parse(discovery),
    result = output.parse(execution);
  const discovered = list
    .parse(collected.events)
    .map((t) => relative(t.file) + " > " + t.name)
    .sort();
  const report = suite.parse(result.events);
  const executed: string[] = [],
    skipped: string[] = [],
    failed: string[] = [];
  const seen: string[] = [];
  for (const file of report.testResults) {
    for (const t of file.assertionResults) {
      const name = relative(file.name) + " > " + [...t.ancestorTitles, t.title].join(" > ");
      seen.push(name);
      if (Object.hasOwn(expected.quarantine, name)) continue;
      if (t.status === "passed" || t.status === "failed") executed.push(name);
      else skipped.push(name);
      if (t.status === "failed") failed.push(name);
    }
  }
  const reportData: SuiteReport = {
    planned: expected.expected,
    discovered,
    executed: executed.sort(),
    skipped,
    failed,
    excluded: expected.quarantine,
    inventory: digest(discovered),
  };
  // A zero exit, a report file, or a runner-supplied test count on its own never suffices.
  const independent = Object.keys(tree)
    .filter(isTest)
    .flatMap((path) => testsIn(path, tree[path]!).tests);
  const ok =
    collected.code === 0 &&
    result.code === 0 &&
    report.success &&
    report.numFailedTestSuites === 0 &&
    report.testResults.every((f) => f.status === "passed") &&
    report.numTotalTests === seen.length &&
    distinct(seen) &&
    sameSet(discovered, seen) &&
    independent.every((t) => t.includes("<dynamic>") || seen.includes(t)) &&
    completeSuite(expected, reportData);
  return { ok, report: reportData };
}
export const regressionFixture = z.strictObject({
  path: filePath,
  files: z.record(filePath, z.string()),
  test: z.string().min(1),
});
export type RegressionFixture = z.infer<typeof regressionFixture>;
export function readRegressionRun(value: unknown) {
  const run = output.extend({ compiled: z.boolean() }).parse(value);
  if (!run.compiled) return;
  const report = suite.parse(run.events);
  return {
    code: run.code,
    report,
    files: report.testResults.map((file) => ({ ...file, path: relative(file.name) })),
  };
}
export type Regression = {
  fixture: string;
  check: string;
  symptom: string;
  interface: string;
  base: string;
  tree: string;
  before: "symptom" | "compile" | "setup" | "other" | "pass" | "unavailable";
  after: "pass" | "fail";
};
async function regressionRun(
  tree: Tree,
  plan: JobPlan,
  fixture: RegressionFixture,
  guest: Guest,
  config?: string,
): Promise<Regression["before"]> {
  try {
    const scenario = { ...tree, ...fixture.files };
    const out = output.extend({ compiled: z.boolean() }).parse(
      await guest.run({
        action: "regression",
        path: fixture.path,
        tree: scenario,
        config,
        tools: plan.tools,
      }),
    );
    if (!out.compiled) return "compile";
    const report = suite.parse(out.events);
    const file = report.testResults.find((f) => relative(f.name) === fixture.path);
    const checks =
      file?.assertionResults.filter((t) => [...t.ancestorTitles, t.title].join(" > ") === fixture.test) ??
      [];
    if (
      checks.length !== 1 ||
      report.testResults.length !== 1 ||
      file?.assertionResults.some((t) => t !== checks[0] && t.status !== "passed")
    )
      return "setup";
    if (report.success && out.code === 0 && checks[0]!.status === "passed") return "pass";
    const messages = checks[0]!.failureMessages;
    if (
      checks[0]!.status === "failed" &&
      out.code !== 0 &&
      messages.length === 1 &&
      messages[0]!.includes("AssertionError: " + plan.regression!.symptom + ":")
    )
      return "symptom";
    return "other";
  } catch {
    return "setup";
  }
}
export async function observeRegression(
  plan: JobPlan,
  before: Tree,
  after: Tree,
  fixture: RegressionFixture,
  guest: Guest,
): Promise<Regression> {
  requireThat(
    plan.regression &&
      plan.regression.fixture === digest(fixture) &&
      isTest(fixture.path) &&
      fixture.files[fixture.path] &&
      Object.keys(fixture.files).every((p) => p === fixture.path || /^(?:test|tests)\/fixtures\//.test(p)),
    "regression-fixture-mismatch",
  );
  return {
    ...plan.regression,
    base: plan.binding.base,
    tree: plan.binding.tree,
    before: await regressionRun(before, plan, fixture, guest, before["tsconfig.json"]),
    after:
      (await regressionRun(after, plan, fixture, guest, before["tsconfig.json"])) === "pass"
        ? "pass"
        : "fail",
  };
}
