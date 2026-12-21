import { z } from "zod";
import {
  digest,
  distinct,
  filePath,
  gitSha,
  hash,
  id,
  reason,
  requireThat,
  unique,
  type Risk,
  type Tree,
} from "../core.js";
import { imported, isSource, isTest, parseSource, resolveFrom, testsIn } from "./syntax.js";

export type Range = { path: string; first: number; last: number };
export function changedRanges(path: string, unified: string): Range[] {
  const ranges: Range[] = [];
  for (const [, start, length] of unified.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    if (length === "0") continue;
    ranges.push({ path, first: Number(start), last: Number(start) + Number(length ?? 1) - 1 });
  }
  return ranges;
}
export function scopeMutation(
  tree: Tree,
  changed: string[],
  ranges: Range[],
  treeHash: string,
  target = 25,
) {
  const mapping: { test: string; targets: string[]; reason?: string }[] = [];
  const mandatory = new Set<string>();
  for (const path of changed.filter((p) => isTest(p) && Object.hasOwn(tree, p))) {
    const visited = new Set<string>();
    const scan = (p: string) => {
      if (visited.has(p)) return;
      visited.add(p);
      for (const name of imported(parseSource(p, tree[p]!)).targets) {
        const resolved = resolveFrom(tree, p, name);
        if (resolved && isSource(resolved)) scan(resolved);
      }
    };
    scan(path);
    const targets = [...visited].filter((p) => !isTest(p) && !p.endsWith(".d.ts")).sort();
    targets.forEach((t) => mandatory.add(t));
    const tests = testsIn(path, tree[path]!).tests;
    for (const test of tests.length ? tests : [path])
      mapping.push({
        test,
        targets,
        ...(!targets.length ? { reason: "no statically resolvable production target" } : {}),
      });
  }
  const required = [...mandatory]
    .sort()
    .map((path) => ({ path, first: 1, last: tree[path]!.split("\n").length }));
  const optional = ranges
    .filter(
      (r) =>
        Object.hasOwn(tree, r.path) &&
        isSource(r.path) &&
        !isTest(r.path) &&
        !mandatory.has(r.path) &&
        !r.path.endsWith(".d.ts"),
    )
    .sort((a, b) => digest([treeHash, a]).localeCompare(digest([treeHash, b])));
  const chosen = [...required];
  let estimated = required.reduce((n, r) => n + r.last, 0);
  for (const range of optional) {
    if (estimated >= target) break;
    chosen.push(range);
    estimated += range.last - range.first + 1;
  }
  const mutate = chosen.map((r) => {
    requireThat(!/[*?![\]{}()]/.test(r.path), "unsafe-mutation-glob");
    return r.path + ":" + r.first + "-" + r.last;
  });
  return {
    tree: treeHash,
    target,
    mapping,
    mandatory: required,
    requested: [...required, ...optional],
    chosen,
    mutate,
  };
}
export type MutationScope = ReturnType<typeof scopeMutation>;
export function strykerConfig(scope: MutationScope) {
  return {
    mutate: scope.mutate,
    coverageAnalysis: "perTest",
    disableBail: true,
    incremental: false,
    testRunner: "vitest",
    concurrency: 2,
    reporters: ["json"],
    jsonReporter: { fileName: "mutation-report.json" },
    vitest: { related: false, configFile: "vitest.config.mjs" },
    thresholds: { break: null },
    allowEmpty: true,
    plugins: ["@stryker-mutator/vitest-runner"],
    timeoutMS: 10000,
    cleanTempDir: true,
  };
}
const position = z.object({ line: z.int().positive(), column: z.int().positive() });
export const rawMutant = z.object({
  id: z.string(),
  mutatorName: z.string(),
  location: z.object({ start: position, end: position }),
  replacement: z.string().optional(),
  status: z.enum([
    "Killed",
    "Survived",
    "Timeout",
    "NoCoverage",
    "CompileError",
    "RuntimeError",
    "Pending",
    "Ignored",
  ]),
  coveredBy: z.array(z.string()).optional(),
  killedBy: z.array(z.string()).optional(),
  testsCompleted: z.int().nonnegative().optional(),
});
const reportSchema = z.object({
  files: z.record(z.string(), z.object({ mutants: z.array(rawMutant) })),
  testFiles: z
    .record(z.string(), z.object({ tests: z.array(z.object({ id: z.string(), name: z.string() })) }))
    .optional(),
});
export const categories = {
  Killed: "killed",
  Survived: "survived",
  Timeout: "timedOut",
  NoCoverage: "uncovered",
  CompileError: "invalid",
  RuntimeError: "invalid",
  Pending: "pending",
  Ignored: "ignored",
} as const;
export type Mutant = {
  id: string;
  path: string;
  line: number;
  mutation: string;
  status: (typeof categories)[keyof typeof categories];
  covered?: string[];
  killed?: string[];
  runs: number;
};
const rangeSchema = z
  .strictObject({ path: filePath, first: z.int().positive(), last: z.int().positive() })
  .refine((r) => r.first <= r.last);
const metric = z.int().nonnegative();
export const runSchema = z.strictObject({
  tree: gitSha,
  execution: id,
  config: hash,
  incremental: z.boolean(),
  complete: z.boolean(),
  scope: z.strictObject({
    tree: gitSha,
    target: z.int().positive(),
    mapping: z.array(
      z.strictObject({ test: reason, targets: z.array(filePath), reason: reason.optional() }),
    ),
    requested: z.array(rangeSchema),
    mandatory: z.array(rangeSchema),
    chosen: z.array(rangeSchema),
    mutate: z.array(reason),
  }),
  mutants: z.array(
    z.strictObject({
      id: hash,
      path: filePath,
      line: z.int().positive(),
      mutation: reason,
      status: z.enum(["killed", "survived", "timedOut", "uncovered", "invalid", "pending", "ignored"]),
      covered: z.array(reason).optional(),
      killed: z.array(reason).optional(),
      runs: metric,
    }),
  ),
});
export type Run = z.infer<typeof runSchema>;
export type Waiver = { id: string; reviewer: string; reason: string; diff: string; spec: string };
export function readMutation(
  scope: MutationScope,
  report: unknown,
  execution: string,
  completed = true,
): Run {
  const data = reportSchema.parse(report),
    tests = new Map<string, string>();
  for (const [file, suite] of Object.entries(data.testFiles ?? {})) {
    for (const test of suite.tests) {
      const path = file.replaceAll("\\", "/");
      const name = test.name.startsWith(path + " > ") ? test.name : path + " > " + test.name;
      requireThat(!tests.has(test.id), "duplicate-test-attribution");
      tests.set(test.id, name);
    }
  }
  const names = (ids?: string[]) =>
    ids?.every((i) => tests.has(i)) ? ids.map((i) => tests.get(i)!) : undefined;
  const mutants: Mutant[] = [];
  for (const [file, source] of Object.entries(data.files)) {
    const path = file.replaceAll("\\", "/");
    for (const m of source.mutants) {
      if (m.status !== "Ignored")
        requireThat(
          scope.chosen.some(
            (r) => r.path === path && r.first <= m.location.end.line && r.last >= m.location.start.line,
          ),
          "out-of-scope-mutant",
        );
      mutants.push({
        id: digest([path, m.location, m.mutatorName, m.replacement]),
        path,
        line: m.location.start.line,
        mutation: m.mutatorName,
        status: categories[m.status],
        covered: names(m.coveredBy),
        killed: names(m.killedBy),
        runs: m.testsCompleted ?? 0,
      });
    }
  }
  requireThat(distinct(mutants.map((m) => m.id)), "duplicate-mutant");
  return runSchema.parse({
    tree: scope.tree,
    execution,
    scope,
    config: digest(strykerConfig(scope)),
    incremental: false,
    complete: completed && !mutants.some((m) => m.status === "pending"),
    mutants,
  });
}
export function mutationSummary(
  raw: Run,
  tree: string,
  risk: Risk,
  changedTests: string[],
  waivers: Waiver[] = [],
  binding?: { diff: string; spec: string; authors: string[]; execution?: string },
) {
  const run = runSchema.parse(raw);
  gitSha.parse(tree);
  requireThat(
    !run.incremental &&
      (!binding?.execution || binding.execution === run.execution) &&
      run.tree === tree &&
      run.scope.tree === tree &&
      run.config === digest(strykerConfig(run.scope)),
    "stale-mutation",
  );
  const { chosen, mandatory, mutate } = run.scope;
  requireThat(
    distinct(run.mutants.map((m) => m.id)) &&
      mandatory.every((r) => chosen.some((c) => digest(c) === digest(r))) &&
      digest(mutate) === digest(chosen.map((r) => r.path + ":" + r.first + "-" + r.last)) &&
      (!run.complete || !run.mutants.some((m) => m.status === "pending")),
    "invalid-mutation-scope",
  );
  const selected = run.mutants.filter((m) => m.status !== "ignored");
  const valid = selected.filter((m) => m.status !== "invalid" && m.status !== "pending");
  requireThat(
    distinct(waivers.map((w) => w.id)) &&
      waivers.every(
        (w) =>
          binding &&
          w.diff === binding.diff &&
          w.spec === binding.spec &&
          w.reason.trim() &&
          w.reviewer &&
          !binding.authors.includes(w.reviewer) &&
          valid.some((m) => m.id === w.id),
      ),
    "invalid-mutant-waiver",
  );
  const waived = new Set(waivers.map((w) => w.id));
  const counts = { killed: 0, survived: 0, timedOut: 0, uncovered: 0, invalid: 0, waived: 0, pending: 0 };
  for (const m of selected)
    if (waived.has(m.id)) counts.waived++;
    else if (m.status !== "ignored") counts[m.status]++;
  const denominator = valid.length - waived.size;
  const attribution = unique(changedTests).map((test) => {
    const target = run.scope.mapping.find((item) => item.test === test);
    const relevant = valid.filter((m) => target?.targets.includes(m.path));
    const covered = relevant.filter((m) => m.covered?.includes(test));
    const killed = covered.filter((m) => m.killed?.includes(test));
    const missing = relevant.some(
      (m) => m.status !== "uncovered" && (!m.covered || (m.status === "killed" && !m.killed?.length)),
    );
    const reason = !run.complete
      ? "incomplete run"
      : (target?.reason ??
        (!target
          ? "target unavailable"
          : missing
            ? "missing attribution"
            : !covered.length
              ? "no attributable coverage, check mocks"
              : covered.length < 5
                ? "fewer than five covered"
                : undefined));
    return {
      test,
      covered: covered.length,
      killed: killed.length,
      reason,
      outcome: reason ? "unmeasured" : killed.length ? "measured" : "zero-kill",
    };
  });
  const executions = selected.filter((m) => ["killed", "survived", "timedOut"].includes(m.status)).length;
  return {
    requested: run.scope.requested,
    mandatory: run.scope.mandatory,
    chosen: run.scope.chosen,
    mapping: run.scope.mapping,
    execution: run.execution,
    target: run.scope.target,
    generated: run.mutants.length,
    selected: selected.length,
    valid: valid.length,
    executions,
    testExecutions: selected.reduce((n, m) => n + m.runs, 0),
    overrun: Math.max(0, executions - run.scope.target),
    selectionOverrun: Math.max(0, selected.length - run.scope.target),
    counts,
    denominator,
    score: denominator && run.complete ? counts.killed / denominator : null,
    reference: risk === "Low" ? null : risk === "Medium" ? 0.6 : 0.8,
    requestReview: waived.size > valid.length * 0.2,
    complete: run.complete,
    attribution,
    waivers,
    survivors: valid.filter((m) => m.status === "survived" && !waived.has(m.id)),
  };
}
export type MutationSummary = ReturnType<typeof mutationSummary>;
export type CleanupRun = {
  tree: string;
  primary: string;
  ids: string[];
  kills: string[];
  attributed: boolean;
  exhaustive: boolean;
  disableBail: boolean;
};
export function investigateTest(history: CleanupRun[], primary: string) {
  const targeted = history.filter((r) => r.primary === primary);
  const samples = unique(targeted.flatMap((r) => r.ids));
  const qualified =
    targeted.every((r) => r.attributed && r.disableBail && r.ids.length > 0) &&
    !history.some((r) => r.kills.length > 0) &&
    targeted.length >= 5 &&
    samples.length >= 30 &&
    samples.every((s) => hash.safeParse(s).success);
  return {
    nominate: qualified,
    investigate: qualified && targeted.at(-1)?.exhaustive === true,
    delete: false,
  };
}
