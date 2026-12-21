import { z } from "zod";
import { digest, distinct, hash, id, type Tree } from "../core.js";
import type { Binding } from "../records/contract.js";
import { editId, editReview, type Edit } from "./evidence.js";
import { isSource, isTest } from "./syntax.js";

const rewriteKinds = new Set([
  "expectation-changed",
  "matcher-widened",
  "literal-assertion",
  "assertion-removed",
]);
export function needsReplay(changed: string[]) {
  return changed.some(isTest) && changed.some((p) => isSource(p) && !isTest(p));
}
export function rewriteTargets(before: Tree, after: Tree, changed: string[], edits: Edit[]) {
  if (!needsReplay(changed)) return [];
  const selected = edits.filter(
    (e) =>
      isTest(e.path) &&
      before[e.path] &&
      after[e.path] &&
      e.output !== "<file>" &&
      rewriteKinds.has(e.kind) &&
      editReview(e)?.classification !== "tightened",
  );
  // Tests removed outright have a separate loss finding and cannot be
  // substituted by a different test with a similar name.
  const gone = new Set(
    edits.filter((e) => e.kind === "test-deletion").map((e) => e.path + " > " + e.output),
  );
  return [...Map.groupBy(selected, (e) => e.path + " > " + e.output)].flatMap(([test, group]) =>
    gone.has(test)
      ? []
      : [
          {
            test,
            path: group[0]!.path,
            scope: group[0]!.output,
            edits: group.map(editId).sort(),
          },
        ],
  );
}
export type RewriteTarget = ReturnType<typeof rewriteTargets>[number];

const cell = z.enum([
  "pass",
  "assertion",
  "compile",
  "setup",
  "missing",
  "skipped",
  "unstable",
  "unavailable",
]);
export type Cell = z.infer<typeof cell>;
const matrix = z.strictObject({
  test: z.string(),
  originalOnBase: cell,
  originalOnCandidate: cell,
  rewrittenOnBase: cell,
  rewrittenOnCandidate: cell,
});
export type Matrix = z.infer<typeof matrix>;
const observation = z.strictObject({
  binding: hash,
  execution: id,
  repeats: z.literal(2),
  tests: z.array(matrix),
});
export type RewriteObservation = z.infer<typeof observation>;

function classify(row?: Matrix) {
  if (
    !row ||
    row.originalOnBase !== "pass" ||
    row.rewrittenOnCandidate !== "pass" ||
    !["pass", "assertion"].includes(row.originalOnCandidate) ||
    !["pass", "assertion"].includes(row.rewrittenOnBase)
  )
    return "unverified";
  if (row.rewrittenOnBase === "assertion") return "changed-intent";
  if (row.originalOnCandidate === "assertion") return "lost-check";
  return "both-pass";
}

// The signed suite receipt is necessary but not sufficient. Match the
// matrix to this execution, binding and complete set of target identities.
export function assessRewrites(
  targets: RewriteTarget[],
  binding: Binding,
  execution: string,
  detail: unknown,
  approved: ReadonlySet<string>,
) {
  const parsed = z.object({ rewrites: observation }).safeParse(detail);
  const data = parsed.success ? parsed.data.rewrites : undefined;
  const rows = new Map<string, Matrix>();
  if (
    data &&
    data.binding === digest(binding) &&
    data.execution === execution &&
    data.tests.length === targets.length &&
    distinct(data.tests.map((t) => t.test))
  ) {
    for (const row of data.tests) rows.set(row.test, row);
    if (targets.some((t) => !rows.has(t.test))) rows.clear();
  }
  return targets.map((target) => {
    const matrix = rows.get(target.test);
    const outcome = classify(matrix);
    const intentApproved = outcome === "changed-intent" && target.edits.every((e) => approved.has(e));
    return { test: target.test, outcome, intentApproved, matrix };
  });
}
