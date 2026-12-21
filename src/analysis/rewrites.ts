import ts from "typescript";
import { z } from "zod";
import { digest, distinct, hash, id, type Tree } from "../core.js";
import type { Binding } from "../records/contract.js";
import { assertion } from "./assertions.js";
import { editId, editReview, setupTests, type Edit, type evidenceBatch } from "./evidence.js";
import { enabledRegistration } from "./execution.js";
import { isSource, isTest, parseSource, syntaxKey, testName, testScope, visit } from "./syntax.js";
import type { TestSupport } from "./test-support.js";

const rewriteKinds = new Set([
  "expectation-changed",
  "matcher-widened",
  "literal-assertion",
  "assertion-removed",
  "self-comparison",
]);

type Location = { path: string; scope: string };
type Registration = Location & { call: ts.CallExpression; unique: boolean };
type Range = [number, number];
type Helper = { path: string; before: Range[]; after: Range[] };
export type RewriteTarget = Location & {
  test: string;
  edits: string[];
  original?: Location;
  helpers?: Helper[];
  setup?: Edit;
  uncertain?: true;
};

export function needsReplay(changed: string[]) {
  // A helper imported by an unchanged test can live outside test directories.
  return changed.filter(isSource).length >= 2 && changed.some((p) => isSource(p) && !isTest(p));
}

function registrations(tree: Tree, paths: Set<string>) {
  const result = new Map<string, Registration>();
  for (const path of paths) {
    if (!tree[path]) continue;
    visit(parseSource(path, tree[path]), (call) => {
      if (!ts.isCallExpression(call) || testName(call)?.group !== false) return;
      const scope = testScope(call);
      const id = path + " > " + scope;
      result.set(id, { path, scope, call, unique: !result.has(id) });
    });
  }
  return result;
}

// Ignore the registration title and matcher, retaining each actual expression,
// its position, the rest of the callback and the registration options. This
// nominates a replay only. Never suppress a deletion or infer equivalence.
function shape(r: Registration) {
  const { call, scope, unique } = r;
  if (!unique || scope.includes("<dynamic>") || !enabledRegistration(call) || testName(call)?.table) return;
  const substitutions = new Map<ts.Node, ts.Node>();
  visit(call, (n) => {
    if (!ts.isCallExpression(n)) return;
    const check = assertion(n);
    if (check?.expression && !check.literal) substitutions.set(n, check.expression);
  });
  return syntaxKey(call, call.arguments[0], substitutions);
}

function replacements(left: Map<string, Registration>, right: Map<string, Registration>) {
  function unmatched(from: Map<string, Registration>, to: Map<string, Registration>) {
    const ids = new Map<string, string | null>();
    for (const [id, r] of from) {
      if (to.has(id)) continue;
      const key = shape(r);
      if (key) ids.set(key, ids.has(key) ? null : id);
    }
    return ids;
  }
  const gone = unmatched(left, right),
    fresh = unmatched(right, left);
  const next = new Map<string, string>();
  for (const [key, old] of gone) {
    const current = fresh.get(key);
    if (old && current) next.set(old, current);
  }
  return next;
}

function helperRanges(side: TestSupport["before"], name: string) {
  const result: Range[] = [];
  for (const [call, owner] of side.helpers) if (owner === name) result.push([call.getStart(), call.end]);
  return result;
}

// Swapping a module with unrelated product changes could restore the bug
// along with the test. Only exchange an external file if the surrounding
// code is identical after removing the verified helper assertions.
function withoutChecks(side: TestSupport["before"], path: string, tree: Tree) {
  const omit = new Set<ts.Node>();
  let file: ts.SourceFile | undefined;
  for (const call of side.helpers.keys()) {
    file = call.getSourceFile();
    omit.add(ts.isExpressionStatement(call.parent) ? call.parent : call);
  }
  if (!file && tree[path] !== undefined) file = parseSource(path, tree[path]);
  return file && syntaxKey(file, omit);
}

export function rewriteTargets(
  before: Tree,
  after: Tree,
  changed: string[],
  batch: ReturnType<typeof evidenceBatch>,
) {
  if (!needsReplay(changed)) return [];
  const paths = new Set(changed.filter(isTest));
  const helpers = new Map<string, TestSupport>();
  const mixed = new Set<string>();
  const selected: Edit[] = [];
  const setup = new Set<string>();
  for (const [path, { edits, support }] of batch) {
    if (support && (support.before.helpers.size || support.after.helpers.size)) {
      helpers.set(path, support);
      if (
        !isTest(path) &&
        withoutChecks(support.before, path, before) !== withoutChecks(support.after, path, after)
      )
        mixed.add(path);
      for (const callers of [...support.prior.values(), ...support.callers.values()])
        for (const caller of callers) paths.add(caller.split(" > ")[0]!);
    }
    for (const e of edits) {
      for (const scope of setupTests(e) ?? []) setup.add(path + " > " + scope);
      if (
        !e.advisory &&
        e.output !== "<file>" &&
        rewriteKinds.has(e.kind) &&
        editReview(e)?.classification !== "tightened"
      )
        selected.push(e);
    }
  }
  if (
    (!selected.length && !setup.size) ||
    !changed.some((p) => isSource(p) && !isTest(p) && !helpers.has(p))
  )
    return [];
  const left = registrations(before, paths),
    right = registrations(after, paths);
  const renamed = replacements(left, right);
  const prior = new Map([...renamed].map(([from, to]) => [to, from]));
  const targets = new Map<string, RewriteTarget>();
  function include(id: string, edit: Edit, helper?: Helper, uncertain = false) {
    const test = renamed.get(id) ?? id;
    const current = right.get(test);
    const oldId = prior.get(test) ?? test;
    const old = left.get(oldId);
    if (!current || !old) return;
    let target = targets.get(test);
    if (!target) {
      target = { test, path: current.path, scope: current.scope, edits: [] };
      if (oldId !== test) target.original = { path: old.path, scope: old.scope };
      targets.set(test, target);
    }
    target.edits.push(editId(edit));
    if (helper && !target.helpers?.includes(helper)) (target.helpers ??= []).push(helper);
    if (uncertain) target.uncertain = true;
  }
  const details = new Map<string, Helper>();
  for (const e of selected) {
    const support = helpers.get(e.path);
    const callers = support?.callers.get(e.output);
    if (!support || !callers) {
      if (isTest(e.path)) include(e.path + " > " + e.output, e);
      continue;
    }
    const key = JSON.stringify([e.path, e.output]);
    let helper = details.get(key);
    if (!helper) {
      helper = {
        path: e.path,
        before: helperRanges(support.before, e.output),
        after: helperRanges(support.after, e.output),
      };
      details.set(key, helper);
    }
    for (const id of callers) {
      const known = support.prior.get(e.output)?.has(prior.get(id) ?? id);
      include(id, e, helper, mixed.has(e.path) || !known);
    }
  }
  // Input changes, hook edits and control flow can invalidate an original
  // test even if the matcher is byte-for-byte identical. Keep ordinary
  // setup edits advisory. Bind any changed-intent approval to one scope
  // and to both complete file versions, including file-level fixtures.
  const eligible = (r?: Registration) =>
    r?.unique && !r.scope.includes("<dynamic>") && !testName(r.call)?.table && enabledRegistration(r.call);
  const versions = new Map<string, { before: string; after: string }>();
  for (const test of setup) {
    if (targets.has(test)) continue;
    const current = right.get(test);
    if (!current || !eligible(current) || !eligible(left.get(test))) continue;
    const { path, scope } = current;
    let pair = versions.get(path);
    if (!pair) {
      pair = { before: digest(before[path]), after: digest(after[path]) };
      versions.set(path, pair);
    }
    const edit: Edit = { kind: "test-setup-changed", path, output: scope, ...pair, advisory: true };
    targets.set(test, { test, path, scope, edits: [editId(edit)], setup: edit });
  }
  for (const t of targets.values()) t.edits.sort();
  return [...targets.values()];
}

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
    const matrix = target.uncertain ? undefined : rows.get(target.test);
    const outcome = classify(matrix);
    const intentApproved =
      outcome === "changed-intent" && target.edits.length > 0 && target.edits.every((e) => approved.has(e));
    return {
      test: target.test,
      ...(target.original && { original: target.original.path + " > " + target.original.scope }),
      outcome,
      intentApproved,
      matrix,
    };
  });
}
