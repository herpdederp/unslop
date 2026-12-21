import { z } from "zod";
import { diffOf, digest, paths, requireThat, sha256, type Tree } from "../core.js";
import { emittedDeclarations } from "../analysis/emitted.js";
import { changedDuplicates } from "../analysis/duplicates.js";
import { readMutation, scopeMutation, type Range } from "../analysis/mutation.js";
import type { RiskMap } from "../policy.js";
import type { Check, JobPlan } from "../records/contract.js";
import type { Task } from "./guest.js";
import type { Guest } from "./docker.js";
import { ratchet, type Finding } from "./findings.js";
import { observeRegression, observeSuite, type RegressionFixture } from "./suite.js";
import { observeRewrites } from "./rewrites.js";
import { artifact } from "./verify.js";

const finding = z.object({
  tool: z.enum(["types", "lint", "format", "boundaries"]),
  path: z.string(),
  rule: z.string(),
  message: z.string(),
  line: z.number(),
  column: z.number(),
  fingerprint: z.string(),
});
const inspection = z.object({
  findings: z.array(finding),
  emitted: z.record(z.string(), z.string()),
  skipped: z.boolean(),
});
export type Inspection = z.infer<typeof inspection>;
export type ObservedPair = { base: Inspection; candidate: Inspection };
export type BuildInputs = {
  before: Tree;
  after: Tree;
  ranges: Range[];
  map: RiskMap;
  regression?: RegressionFixture;
  trim?: (outputs: ObservedPair) => Promise<{ passed: boolean; proof: unknown }>;
};
export async function runInspection(
  guest: Guest,
  tree: Tree,
  tools: JobPlan["tools"],
  map: RiskMap,
  config?: string,
  only?: string[],
) {
  return inspection.parse(await guest.run({ action: "inspect", tree, tools, map, config, only }));
}
export function diagnostics(findings: Finding[], baseline: string[], previous?: Finding[]) {
  const result = ratchet(findings, baseline, previous);
  return { new: result.findings, retained: result.retained, resolved: result.resolved };
}
export async function supervise(plan: JobPlan, inputs: BuildInputs, guest: Guest) {
  const { before, after, ranges, map } = inputs;
  requireThat(
    plan.role === "build" &&
      plan.suite &&
      plan.worker === guest.image &&
      plan.binding.diff === digest(diffOf(before, after)),
    "wrong-worker-inputs",
  );
  const checks: Check[] = [],
    changed = paths(before, after);
  let bytes: Buffer | undefined;
  const work = { tree: after, config: before["tsconfig.json"], tools: plan.tools };
  async function observe(check: string, fn: () => Promise<Partial<Check> & Pick<Check, "status">>) {
    const start = Date.now();
    try {
      const r = await fn();
      checks.push({ ...r, check, start, end: Date.now(), ref: digest([plan.execution, check, r]) });
    } catch (error) {
      checks.push({
        check,
        start,
        end: Date.now(),
        ref: digest([plan.execution, check, "interrupted"]),
        status: "incomplete",
        detail: {
          reason:
            error instanceof Error && /^[a-z0-9-]+$/.test(error.message)
              ? error.message
              : "observation-unavailable",
        },
      });
    }
  }
  const inspectionStart = Date.now();
  const config = before["tsconfig.json"];
  const [base, candidate] = await Promise.all([
    runInspection(guest, before, plan.tools, map, config),
    runInspection(guest, after, plan.tools, map, config),
  ]);
  const violations = diagnostics(candidate.findings, map.baseline, base.findings);
  for (const check of ["types", "format", "lint", "boundaries"]) {
    const selected = violations.new.filter((f) => f.tool === check);
    const detail = {
      findings: selected,
      retained: violations.retained,
      resolved: violations.resolved,
      ...(check === "types"
        ? { declarations: emittedDeclarations(base.emitted, candidate.emitted, map) }
        : {}),
    };
    checks.push({
      check,
      start: inspectionStart,
      end: Date.now(),
      ref: digest([plan.execution, check, detail]),
      status: selected.length ? "fail" : "pass",
      detail,
    });
  }
  await observe("build", async () => {
    if (candidate.skipped) return { status: "fail" };
    bytes = artifact(candidate.emitted, after);
    return { status: "pass", artifact: sha256(bytes) };
  });
  await observe("suite", async () => {
    const [discovery, result] = await Promise.all(
      (["discover", "suite"] as const).map((action) => guest.run({ ...work, action })),
    );
    const observed = observeSuite(plan.suite!, after, discovery, result);
    const rewrites = observed.ok
      ? await observeRewrites(plan, before, after, changed, map, guest)
      : undefined;
    return {
      status: observed.ok ? "pass" : "fail",
      suite: observed.report,
      ...(rewrites && { detail: { rewrites } }),
    };
  });
  if (plan.required.includes("regression"))
    await observe("regression", async () => {
      requireThat(inputs.regression, "missing-regression");
      const detail = await observeRegression(plan, before, after, inputs.regression, guest);
      return { status: detail.after === "pass" ? "pass" : "fail", detail };
    });
  if (plan.required.includes("trim"))
    await observe("trim", async () => {
      requireThat(inputs.trim, "missing-selector");
      const result = await inputs.trim({ base, candidate });
      return { status: result.passed ? "pass" : "fail", detail: result.proof };
    });
  await observe("duplicates", async () => {
    const copies = await guest.run({ ...work, action: "duplicates" });
    return { status: "pass", detail: changedDuplicates(copies, after, changed, ranges) };
  });
  await observe("mutation", async () => {
    const scope = scopeMutation(after, changed, ranges, plan.binding.tree);
    const task: Task = { ...work, action: "mutation", scope };
    const run = readMutation(scope, await guest.run(task), plan.execution);
    return { status: run.complete ? "pass" : "incomplete", detail: run };
  });
  return { checks, bytes };
}
