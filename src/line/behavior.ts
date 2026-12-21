import { z } from "zod";
import { digest, distinct, githubId, gitSha, hash, id, reason, type Risk } from "../core.js";
import type { Analysis } from "../analysis/diff.js";
import { assessRewrites } from "../analysis/rewrites.js";
import { mutationSummary, type MutationSummary, type Run } from "../analysis/mutation.js";
import type { Execution, Records } from "../records/contract.js";
import type { Regression } from "../worker/suite.js";
import { authors, type Change, type State } from "./state.js";

const observation = z.strictObject({
  criterion: id,
  check: id,
  procedure: reason,
  observation: reason,
  reviewer: githubId,
  tree: gitSha,
  passed: z.boolean(),
});
const waiver = z.strictObject({ id: hash, reviewer: githubId, reason, diff: hash, spec: hash });
export const evidenceSchema = z.strictObject({
  declared: z.array(z.strictObject({ edit: hash, reason })).default([]),
  solo: z
    .array(z.strictObject({ edit: hash, reason, summary: hash }))
    .refine((rows) => distinct(rows.map((row) => row.edit)))
    .default([]),
  visuals: z.array(z.strictObject({ tree: gitSha, ref: reason, sha256: hash })).default([]),
  manual: z.array(observation).default([]),
  exception: z
    .strictObject({ technicalReason: reason, alternative: reason, reviewer: githubId, tree: gitSha })
    .optional(),
  waivers: z.array(waiver).default([]),
  properties: z
    .array(z.strictObject({ rule: id, ref: reason, raise: z.boolean(), finding: reason }))
    .default([]),
  evidenceTests: z.record(id, reason).default({}),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type Approval = (purpose: string, independent?: boolean, by?: string) => string | undefined;
type Mapping = {
  criterion: string;
  check: string;
  tree: string;
  source: "test" | "scenario" | "human";
  ref: string;
  author: string;
  independent: boolean;
  passed: boolean;
  unmeasured?: boolean;
};
export function verifyBehavior(
  s: State,
  c: Change,
  execution: Execution,
  analysis: Analysis,
  records: Records,
  extra: Evidence,
  approval: Approval,
  risk: Risk,
  approvedEdits: ReadonlySet<string>,
) {
  const b = execution.binding;
  const blocked: string[] = [],
    waiting: string[] = [],
    manual: string[] = [],
    findings: string[] = [],
    mapping: Mapping[] = [];
  const build = records.build?.checks ?? [],
    suite = build.find((c) => c.check === "suite");
  const scenario = records.verify?.checks.find((c) => c.check === "holdout");
  const rewrites = assessRewrites(
    analysis.rewrites ?? [],
    b,
    execution.id,
    suite?.status === "pass" && records.build?.receipt.execution === execution.id
      ? suite.detail
      : undefined,
    approvedEdits,
  );
  for (const r of rewrites)
    if (r.outcome !== "both-pass") findings.push("rewrite-" + r.outcome + "/" + r.test);
  let mutation: MutationSummary | undefined;
  const measure = build.find((c) => c.check === "mutation");
  if (measure?.status === "pass" && measure.detail) {
    try {
      const approved = extra.waivers.filter((w) => approval("waive/" + digest(w), true, w.reviewer));
      if (approved.length !== extra.waivers.length) waiting.push("waiver-approval");
      mutation = mutationSummary(measure.detail as Run, b.tree, risk, analysis.tests, approved, {
        diff: b.diff,
        spec: b.spec,
        authors: authors(c),
        execution: records.build?.receipt.execution,
      });
      if (mutation.requestReview) manual.push("waivers-over-20-percent");
      for (const t of mutation.attribution)
        if (t.outcome === "zero-kill") findings.push("zero-kill/" + t.test);
      if (mutation.reference && mutation.score !== null && mutation.score < mutation.reference)
        findings.push("mutation-below-reference");
    } catch {
      findings.push("invalid-mutation-measurement");
      if (extra.waivers.length) waiting.push("invalid-waivers");
    }
  } else findings.push("mutation-unmeasured");
  const regression = build.find((check) => check.check === "regression")?.detail as Regression | undefined;
  if (s.phase >= 2) {
    if (c.spec.bug) {
      const bug = c.spec.bug;
      if (
        !regression ||
        regression.fixture !== bug.fixture ||
        regression.check !== bug.check ||
        regression.symptom !== bug.symptom ||
        regression.base !== b.base ||
        regression.tree !== b.tree ||
        regression.interface !== bug.interface ||
        regression.after !== "pass"
      )
        blocked.push("regression-candidate");
      else if (regression.before !== "symptom") {
        const waiver = extra.exception;
        if (waiver?.tree === b.tree && approval("regression/" + digest(waiver), true, waiver.reviewer))
          manual.push("regression-exception");
        else blocked.push("regression-symptom");
      }
    }
    if (analysis.visual && !extra.visuals.some((v) => v.tree === b.tree)) waiting.push("visual-artifact");
    const independent = (actor: string) => !!actor && !authors(c).includes(actor);
    for (const ac of c.spec.acceptance) {
      const criterion = ac.id,
        check = ac.check;
      const meta = s.policy.scenarios.find((s) => s.id === check);
      const executed = scenario?.scenarios?.find((o) => o.id === check);
      if (meta) {
        if (!executed || !scenario) blocked.push("missing-scenario/" + check);
        else
          mapping.push({
            criterion,
            check,
            tree: b.tree,
            source: "scenario",
            ref: scenario.ref,
            author: meta.author,
            independent: independent(meta.author),
            passed: executed.passed && scenario.status === "pass",
          });
      }
      const candidates = suite?.suite?.executed.filter((name) => name.endsWith(" > " + check)) ?? [];
      const direct =
        s.policy.suite.criteria[check] ?? (candidates.length === 1 ? candidates[0] : undefined);
      const custom = extra.evidenceTests[check];
      if (custom && custom !== direct && !approval("test-map/" + digest({ check, test: custom }), true))
        waiting.push("mapping-approval/" + criterion);
      const test = direct ?? custom;
      if (test) {
        const path = test.split(" > ")[0]!;
        // A previously authored test can now run with the candidate's
        // assertion helper or parameter data, including a suite's table.
        const changed = analysis.changed.includes(path) || analysis.tests.includes(test);
        const author = changed ? c.author : (s.policy.suite.authors[test] ?? c.author);
        const assessment = mutation?.attribution.find((item) => item.test === test);
        const rewrite = rewrites.find((r) => r.test === test);
        const needsIntent = rewrite?.outcome === "changed-intent" && !rewrite.intentApproved;
        if (needsIntent) waiting.push("rewrite-intent/" + criterion);
        const unreliable =
          needsIntent || rewrite?.outcome === "lost-check" || rewrite?.outcome === "unverified";
        mapping.push({
          criterion,
          check,
          tree: b.tree,
          source: "test",
          ref: suite?.ref ?? "missing",
          author,
          passed:
            !!suite?.suite?.executed.includes(test) &&
            suite.status === "pass" &&
            !suite.suite.failed.includes(test),
          independent: !changed && independent(author),
          unmeasured: unreliable || (changed && (!assessment || assessment.outcome === "unmeasured")),
        });
      }
      for (const note of extra.manual.filter((m) => m.criterion === criterion && m.check === check)) {
        if (note.tree !== b.tree || !approval("human/" + digest(note), false, note.reviewer)) {
          waiting.push("human-observation/" + criterion);
          continue;
        }
        mapping.push({
          criterion,
          check,
          tree: note.tree,
          source: "human",
          ref: digest(note),
          author: note.reviewer,
          passed: note.passed,
          independent: independent(note.reviewer),
        });
        manual.push("human-only/" + criterion);
      }
      const joined = mapping.filter((record) => record.criterion === criterion);
      if (!joined.length) waiting.push("criterion/" + criterion);
      else {
        if (joined.some((r) => !r.passed)) blocked.push("criterion-failed/" + criterion);
        if (risk === "High" && !joined.some((r) => r.independent))
          waiting.push("independent-criterion/" + criterion);
        if (joined.every((r) => r.unmeasured)) waiting.push("separate-evidence/" + criterion);
      }
    }
  }
  return { blocked, waiting, manual, findings, mapping, mutation, regression, rewrites };
}
