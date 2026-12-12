import { z } from "zod";
import {
  digest,
  filePath,
  gitSha,
  hash,
  id,
  nonce,
  reason,
  requireThat,
  unique,
  type Tree,
} from "../core.js";
import {
  investigateTest,
  mutationSummary,
  readMutation,
  runSchema,
  scopeMutation,
  type Run,
} from "../analysis/mutation.js";
import { isSource, isTest, testsIn } from "../analysis/syntax.js";
import type { Policy } from "../policy.js";
import type { Journal } from "../records/store.js";
import { loadJob } from "../service/records.js";
import type { Guest } from "../worker/docker.js";

const sample = z.strictObject({
  execution: id,
  tree: gitSha,
  primary: filePath,
  ids: z.array(hash),
  kills: z.array(hash),
  attributed: z.boolean(),
  disableBail: z.literal(true),
  exhaustive: z.boolean(),
});
export type Sample = z.infer<typeof sample>;
export function readSample(run: Run, test: string, primary: string, confirmed = false): Sample | undefined {
  const summary = mutationSummary(run, run.tree, "Low", [test]);
  const relevant = run.scope.mapping.some((row) => row.test === test && row.targets.includes(primary));
  const kills = run.mutants.filter((m) => m.killed?.includes(test)).map((m) => m.id);
  if (!relevant && !kills.length) return;
  const ids = run.mutants
    .filter(
      (m) =>
        m.path === primary &&
        m.covered?.includes(test) &&
        ["killed", "survived", "timedOut"].includes(m.status),
    )
    .map((m) => m.id);
  return {
    execution: run.execution,
    tree: run.tree,
    primary,
    ids,
    kills,
    disableBail: true,
    exhaustive: confirmed,
    attributed: summary.complete && summary.attribution[0]?.outcome === "zero-kill" && ids.length > 0,
  };
}
export function nomination(test: string, primary: string, samples: Sample[], policy: string) {
  const ids = unique(samples.map((r) => r.execution));
  requireThat(
    ids.length === samples.length && samples.every((r) => r.primary === primary && !r.exhaustive),
    "invalid-test-history",
  );
  return {
    test,
    primary,
    policy,
    samples,
    distinct: unique(samples.flatMap((r) => r.ids)).length,
    ...investigateTest(samples, primary),
    evidence: digest([test, primary, samples, policy]),
  };
}
export async function testHistory(j: Journal, test: string, primary: string, policy: string) {
  const samples: Sample[] = [];
  for (const path of await j.streams("execution/")) {
    const job = await loadJob(j, path.slice("execution/".length)),
      e = job.execution;
    const records = await j.records(e.id);
    const check = records.build?.checks.find((k) => k.check === "mutation");
    const result = runSchema.safeParse(check?.detail);
    const measured =
      result.success &&
      result.data.execution === e.id &&
      result.data.tree === e.binding.tree &&
      !result.data.incremental
        ? readSample(result.data, test, primary)
        : undefined;
    if (measured) {
      if (records.conflict || check?.status !== "pass") measured.attributed = false;
      samples.push(measured);
    } else if (
      job.analysis.tests.includes(test) &&
      (!result.success ||
        !result.data.complete ||
        !result.data.scope.mapping.some((v) => v.test === test && v.targets.length && !v.reason))
    ) {
      // An interrupted or unattributable observation is not a zero.
      samples.push({
        execution: e.id,
        tree: e.binding.tree,
        primary,
        ids: [],
        kills: [],
        disableBail: true,
        attributed: false,
        exhaustive: false,
      });
    }
  }
  return nomination(
    test,
    primary,
    samples.sort((a, b) => a.execution.localeCompare(b.execution)),
    policy,
  );
}
const request = z.object({
  primary: filePath,
  test: reason,
  samples: z.array(sample),
  policy: hash,
  evidence: hash,
});
export async function confirmTest(raw: unknown, p: Policy, tree: Tree, treeId: string, guest: Guest) {
  const { test, primary, samples, evidence, policy } = request.parse(raw);
  const base = nomination(test, primary, samples, policy);
  const path = filePath.parse(test.split(" > ")[0]);
  requireThat(
    base.nominate &&
      base.evidence === evidence &&
      policy === digest(p) &&
      guest.image === p.worker &&
      isSource(primary) &&
      !isTest(primary) &&
      !!tree[primary] &&
      isTest(path) &&
      tree[path] &&
      testsIn(path, tree[path]).tests.includes(test),
    "test-not-nominated",
  );
  const scope = scopeMutation(tree, [path], [], gitSha.parse(treeId));
  requireThat(
    scope.mapping.some((row) => row.test === test && row.targets.includes(primary)),
    "unverified-primary",
  );
  const whole = { path: primary, first: 1, last: tree[primary].split("\n").length };
  scope.mandatory = scope.requested = scope.chosen = [whole];
  scope.mutate = [primary + ":1-" + whole.last];
  const rawReport = await guest.run({
    action: "mutation",
    tree,
    tools: p.tools,
    config: tree["tsconfig.json"],
    scope,
  });
  const run = readMutation(scope, rawReport, nonce());
  const confirmation = readSample(run, test, primary, true);
  requireThat(confirmation, "missing-test-measurement");
  return {
    primary,
    test,
    policy,
    evidence,
    confirmation,
    report: digest(run),
    ...investigateTest([...samples, confirmation], primary),
    humanInvestigationOnly: true,
  };
}
