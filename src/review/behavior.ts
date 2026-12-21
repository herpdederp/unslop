import { z } from "zod";
import { digest, distinct, filePath, hash, requireThat, unique } from "../core.js";
import { checkEvidence } from "../evidence/check.js";
import { applyFault, chooseFaults, faultInput, faultSpec, focusOf } from "./faults.js";
import { graph, reachable, selectTests, type Graph, type Project } from "./project.js";
import {
  observation,
  reproducible,
  unknownRun,
  type Observation,
  type Runner,
  type runtime,
} from "./runner.js";

export type RunOptions = {
  file?: string[];
  target?: string[];
  faults?: z.infer<typeof faultInput>[];
  limit?: number;
  only?: string;
  execution?: {
    run: Runner;
    identity: ReturnType<typeof runtime>["identity"];
    timeout: number;
    cache?: Map<string, Observation>;
  };
};

export function seal<T extends object>(payload: T) {
  return { ...payload, fingerprint: digest(payload) };
}
export function checkSeal(value: unknown) {
  const { fingerprint, ...payload } = z.looseObject({ fingerprint: hash }).parse(value);
  requireThat(digest(payload) === fingerprint, "edited-review-report");
}
export function testedOn(control: Observation, challenge: Observation) {
  return (
    control.status === "passed" &&
    (challenge.status === "passed" || challenge.status === "assertion") &&
    control.count === challenge.count &&
    control.tests === challenge.tests
  );
}

const matrixSchema = z.strictObject({
  oldBase: observation,
  newBase: observation,
  oldHead: observation,
  newHead: observation,
});
type Matrix = z.infer<typeof matrixSchema>;
function crossCheck(m: Matrix) {
  if (m.oldBase.status !== "passed" || m.newHead.status !== "passed") return "failed-or-missing-controls";
  if (!testedOn(m.oldBase, m.oldHead) || !testedOn(m.newHead, m.newBase)) return "inconclusive";
  if (m.oldHead.status === "assertion")
    return m.newBase.status === "assertion" ? "expectations-switched" : "old-only-rejection";
  return m.newBase.status === "assertion" ? "new-only-rejection" : "both-accept";
}
function outcome(m: Matrix, old: Observation, next: Observation) {
  // Always compare the very same mutation of HEAD under the two suites.
  if (
    m.oldBase.status !== "passed" ||
    !testedOn(m.oldBase, m.oldHead) ||
    !testedOn(m.newHead, m.newBase) ||
    !testedOn(m.oldHead, old) ||
    !testedOn(m.newHead, next)
  )
    return "inconclusive";
  if (old.status === "assertion") return next.status === "passed" ? "lost" : "retained";
  return next.status === "passed" ? "survived" : "gained";
}
function describe(g: Graph) {
  return {
    hash: digest(g.files),
    tests: g.tests,
    dynamic: g.dynamic,
    unresolved: g.unresolved,
    mapping: g.tests.map((test) => ({ test, targets: reachable(g, [test]) })),
  };
}

export function behavior(p: Project, options: RunOptions = {}) {
  const started = performance.now();
  const selection = selectTests(p, options.file, options.target);
  const { selected } = selection;
  requireThat(selected.length, "no-tests-found-use-file");
  const prepare = (suite: Project["base"], source: Project["base"]) =>
    graph(p.repo, suite, source, selected);
  const oldBase = prepare(p.base, p.base),
    newBase = prepare(p.head, p.base);
  const oldHead = prepare(p.base, p.head),
    newHead = prepare(p.head, p.head);
  const files = { ...oldHead.files, ...newHead.files };
  const available = unique([...reachable(oldHead, selected), ...reachable(newHead, selected)]);
  const targets = options.target?.length ? unique(options.target) : available;
  requireThat(
    targets.every((t) => available.includes(t)),
    "target-not-reachable",
  );
  const focus = focusOf(p.changes.filter((c) => selected.includes(c.path)));
  const direct = unique(
    selected.flatMap((t) => [...(oldHead.links[t] ?? []), ...(newHead.links[t] ?? [])]),
  );
  const faults = chooseFaults(
    files,
    targets,
    direct,
    focus,
    options.faults ?? [],
    options.limit ?? 6,
    options.only,
  );
  const context = {
    kind: "unslop-behavior-v1" as const,
    base: p.base.version,
    head: p.head.version,
    omitted: p.omitted,
    selection,
    changedTests: focus.tests,
    targets,
    scopes: {
      oldBase: describe(oldBase),
      newBase: describe(newBase),
      oldHead: describe(oldHead),
      newHead: describe(newHead),
    },
    evidence: checkEvidence(p.changes, [], !!p.omitted.length),
  };
  if (!options.execution) return seal({ ...context, state: "plan" as const, faults });
  const { run, identity, timeout } = options.execution;
  const { observe, stats } = reproducible(run, options.execution.cache);
  const matrix = {
    oldBase: observe(oldBase),
    newBase: observe(newBase),
    oldHead: observe(oldHead),
    newHead: observe(newHead),
  };
  const canCompare =
    matrix.oldBase.status === "passed" &&
    testedOn(matrix.oldBase, matrix.oldHead) &&
    matrix.oldHead.status === "passed" &&
    testedOn(matrix.newHead, matrix.newBase);
  const trials = faults.map((fault) => {
    function challenge(g: Graph) {
      if (!canCompare) return unknownRun("failed-or-missing-controls");
      // Keep the implementation fixed even if the new suite stopped importing
      // the subject. Do not replay the original against its own dependencies.
      const same = { ...g, files: { ...g.files, [fault.path]: files[fault.path]! } };
      return observe(applyFault(same, fault));
    }
    const old = challenge(oldHead),
      next = challenge(newHead);
    return { fault, old, next, outcome: outcome(matrix, old, next) };
  });
  return seal({
    ...context,
    state: "executed" as const,
    identity,
    timeout,
    matrix,
    transition: crossCheck(matrix),
    trials,
    stats: { ...stats, elapsedMs: Math.max(1, Math.ceil(performance.now() - started)) },
  });
}

const revision = z.string().regex(/^(?:[a-f0-9]{40}|worktree-[a-f0-9]{64})$/);
const suiteSelection = z.object({
  selected: z.array(filePath),
  unselected: z.array(filePath),
  unscanned: z.array(z.string()),
});
export const behaviorSchema = z.object({
  kind: z.literal("unslop-behavior-v1"),
  fingerprint: hash,
  state: z.literal("executed"),
  base: revision,
  head: revision,
  omitted: z.array(z.string()),
  selection: suiteSelection,
  scopes: z.object({ newHead: z.object({ hash }) }),
  targets: z.array(filePath),
  transition: z.string(),
  matrix: matrixSchema,
  trials: z.array(
    z.object({
      fault: faultSpec,
      old: observation,
      next: observation,
      outcome: z.enum(["lost", "retained", "survived", "gained", "inconclusive"]),
    }),
  ),
});
export function readBehavior(value: unknown) {
  checkSeal(value);
  const report = behaviorSchema.parse(value);
  requireThat(
    report.transition === crossCheck(report.matrix) &&
      distinct(report.trials.map((t) => t.fault.id)) &&
      report.trials.every(
        (t) => t.outcome === outcome(report.matrix, t.old, t.next) && report.targets.includes(t.fault.path),
      ),
    "invalid-behavior-results",
  );
  return report;
}
