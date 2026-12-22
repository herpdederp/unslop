import { z } from "zod";
import { digest, distinct, filePath, hash, requireThat, unique } from "../core.js";
import { isSource } from "../analysis/syntax.js";
import {
  applyFault,
  planFaults,
  completion,
  completionSchema,
  validateCompletion,
  faultSpec,
  focusOf,
} from "./faults.js";
import {
  graph,
  graphHash,
  projectEvidence,
  reachable,
  selectTests,
  sourceFiles,
  testAsset,
  type Graph,
  type Project,
} from "./project.js";
import { checkSeal, seal, testedOn, type RunOptions } from "./behavior.js";
import { observation, reproducible, unknownRun, type Observation } from "./runner.js";
import { contracts, coverageHints, expand, generatedTests, type Contracts } from "./contracts.js";

type Probe = ReturnType<typeof expand>[number];
export function probeStatus(run: Observation, probes: Pick<Probe, "id">[], test: string) {
  if (!probes.length) return "unknown";
  const names = probes.map((p) => JSON.stringify([test, p.id])).sort();
  return run.tests === digest(names) &&
    run.count === names.length &&
    run.failures.every((f) => probes.some((p) => p.id === f.name))
    ? run.status
    : "unknown";
}
function checkCases(probes: Pick<Probe, "id">[], test: string, base: Observation, head: Observation) {
  const status = (run: Observation) => probeStatus(run, probes, test);
  const previous = status(base),
    current = status(head);
  return probes.map((p) => {
    const before = base.failures.find((f) => f.name === p.id),
      after = head.failures.find((f) => f.name === p.id);
    const result =
      current === "unknown"
        ? "inconclusive"
        : after
          ? previous === "unknown"
            ? "current"
            : before
              ? "existing"
              : "introduced"
          : previous !== "unknown" && before
            ? "resolved"
            : "met";
    return { id: p.id, result, before, after };
  });
}

function challengeResult(
  existing: Observation,
  mutated: Observation,
  reference: Observation,
  challenged: Observation,
) {
  if (!testedOn(existing, mutated)) return "inconclusive";
  if (mutated.status === "assertion") return "caught";
  if (reference.status === "empty") return "survivor";
  if (!testedOn(reference, challenged)) return "inconclusive";
  return challenged.status === "assertion" ? "gap" : "survived-both";
}

export function gaps(p: Project, options: RunOptions & { contracts?: Contracts; cases?: string[] } = {}) {
  const started = performance.now();
  const rules = options.contracts ? contracts.parse(options.contracts).rules : [];
  const probes = expand({ rules }).filter((probe) => !options.cases || options.cases.includes(probe.id));
  requireThat(!options.cases || options.cases.length === probes.length, "unknown-or-duplicate-case");
  const generated = generatedTests(probes);
  const requested = unique([
    ...(options.target ?? []),
    ...probes.flatMap((probe) => [probe.subject.path, ...(probe.peer ? [probe.peer.path] : [])]),
  ]);
  const { callers, support, mixed, evidence } = projectEvidence(p);
  const selection = selectTests(p, options.file, requested, 12, callers);
  const suite = graph(p.repo, p.head, p.head, selection.selected, {}, support);
  const changed = p.changes
    .map((c) => c.path)
    .filter((path) => isSource(path) && !testAsset(path) && !support.has(path) && p.head.entries.has(path));
  const covered = reachable(suite, suite.tests);
  const targets = requested.length ? requested : unique([...changed, ...covered]);
  requireThat(targets.length > 0, "supply-target-or-contracts");
  const files = sourceFiles(p, targets);
  const focus = focusOf(p.changes);
  for (const rule of rules) focus.names.add(rule.subject.export);
  const plan = planFaults(
    files,
    targets,
    requested,
    focus,
    options.faults ?? [],
    options.limit ?? 4,
    options.only,
  );
  const { faults } = plan;
  const partial = !!(
    selection.unselected.length ||
    selection.unscanned.length ||
    p.omitted.length ||
    evidence.counts.incomplete ||
    targets.some((path) => !covered.includes(path) || mixed.has(path)) ||
    suite.unresolved.length ||
    suite.dynamic.length
  );
  const context = {
    kind: "unslop-gaps-v1" as const,
    base: p.base.version,
    head: p.head.version,
    selection,
    omitted: p.omitted,
    targets,
    hints: coverageHints(files, targets),
    probes,
    generated,
    sourceHash: digest(files),
    suiteHash: graphHash(suite),
  };
  if (!options.execution)
    return seal({ ...context, state: "plan" as const, faults, completion: completion(plan, partial) });
  const { run, identity, timeout, deadline } = options.execution;
  const { observe, stats } = reproducible(run, options.execution.cache);
  const existing = observe(suite);
  const build = (version: Project["head"], items: Probe[]) =>
    graph(p.repo, version, version, [], generatedTests(items));
  const before = build(p.base, probes),
    after = build(p.head, probes);
  const base = observe(before),
    head = observe(after);
  const checks = checkCases(probes, after.tests[0] ?? "", base, head);
  // A requirement already violated by the product cannot kill a mutation.
  // Rebuild and verify only the independently passing subset for that purpose.
  const clean = probes.filter((_, i) => ["met", "resolved"].includes(checks[i]!.result));
  const referenceSuite = build(p.head, clean);
  const control = observe(referenceSuite);
  const reference =
    clean.length && probeStatus(control, clean, referenceSuite.tests[0]!) !== "passed"
      ? unknownRun("unstable-contract-subset")
      : control;
  const trials = faults.map((fault) => {
    const expired = deadline !== undefined && performance.now() >= deadline;
    function challenge(g: Graph) {
      if (expired) return unknownRun("time-budget");
      return observe(applyFault({ ...g, files: { ...g.files, [fault.path]: files[fault.path]! } }, fault));
    }
    const mutated =
      existing.status === "passed" ? challenge(suite) : unknownRun("existing-suite-unavailable");
    const challenged =
      reference.status === "passed" && testedOn(existing, mutated) && mutated.status === "passed"
        ? challenge(referenceSuite)
        : unknownRun("no-comparable-survivor");
    return {
      fault,
      mutated,
      challenged,
      outcome: challengeResult(existing, mutated, reference, challenged),
    };
  });
  return seal({
    ...context,
    state: "executed" as const,
    identity,
    timeout,
    existing,
    baseRun: base,
    headRun: head,
    reference,
    checks,
    trials,
    completion: completion(plan, partial, trials),
    stats: { ...stats, elapsedMs: Math.max(1, Math.ceil(performance.now() - started)) },
  });
}

export function readGaps(value: unknown) {
  checkSeal(value);
  const report = z
    .object({
      kind: z.literal("unslop-gaps-v1"),
      completion: completionSchema.optional(),
      fingerprint: hash,
      state: z.literal("executed"),
      base: z.string(),
      head: z.string(),
      suiteHash: hash,
      omitted: z.array(z.string()),
      selection: z.object({ unscanned: z.array(z.string()), unselected: z.array(filePath) }),
      existing: observation,
      reference: observation,
      baseRun: observation,
      headRun: observation,
      generated: z.record(filePath, z.string()),
      targets: z.array(filePath),
      probes: z.array(
        z.object({
          id: z.string(),
          kind: z.string(),
          requirement: z.string(),
          subject: z.object({ path: filePath, export: z.string() }),
        }),
      ),
      checks: z.array(
        z.object({
          id: z.string(),
          result: z.enum(["current", "existing", "introduced", "met", "resolved", "inconclusive"]),
          before: observation.shape.failures.element.optional(),
          after: observation.shape.failures.element.optional(),
        }),
      ),
      trials: z.array(
        z.object({
          fault: faultSpec,
          mutated: observation,
          challenged: observation,
          outcome: z.enum(["gap", "caught", "survivor", "survived-both", "inconclusive"]),
        }),
      ),
    })
    .parse(value);
  const files = Object.keys(report.generated);
  validateCompletion(report.completion, report.trials);
  const expected = checkCases(report.probes, files[0] ?? "", report.baseRun, report.headRun);
  requireThat(
    files.length === Number(report.probes.length > 0) &&
      distinct(report.probes.map((p) => p.id)) &&
      distinct(report.trials.map((t) => t.fault.id)) &&
      report.trials.every((t) => report.targets.includes(t.fault.path)) &&
      report.trials.every(
        (t) => t.outcome === challengeResult(report.existing, t.mutated, report.reference, t.challenged),
      ) &&
      digest(report.checks) === digest(expected),
    "invalid-gap-results",
  );
  return report;
}
