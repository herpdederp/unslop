import {
  diffOf,
  digest,
  matches,
  maxRisk,
  paths,
  requireThat,
  unique,
  validTree,
  type Class,
  type Tree,
} from "../core.js";
import type { Policy, RegressionRule, Spec } from "../policy.js";
import { editId, editReview, evidenceBatch, type Edit, type Review } from "./evidence.js";
import { protectionReviews } from "./ci-settings.js";
import { treeTests } from "./test-support.js";
import { rewriteTargets } from "./rewrites.js";
import { compareSurface, dimensions } from "./surface.js";
import {
  addsTests,
  imported,
  isSource,
  isTest,
  modulePath,
  parseSource,
  resolveFrom,
  snapshotFile,
  testsIn,
  typeTargets,
  typedStructure,
} from "./syntax.js";

export function regressionMatches(files: Tree, rule: RegressionRule) {
  return Object.entries(files)
    .filter(([path, text]) => matches(path, rule.paths) && text.includes(rule.literal))
    .map(([path]) => path)
    .sort();
}
export function analyze(before: Tree, after: Tree, spec: Spec, policy: Policy) {
  const map = policy.risk,
    changed = paths(validTree(before), validTree(after));
  requireThat(changed.length > 0, "empty-change");
  const surface = compareSurface(before, after, changed, map);
  const over = dimensions.filter((k) => surface.count[k] > spec.hard_surface[k]);
  const soft = surface.internal.length > 2 * spec.soft_surface.internal_files;
  const edits: Edit[] = [],
    warnings: string[] = [],
    tags: Class[] = [],
    tests: string[] = [],
    growth: string[] = [],
    removedTypes: string[] = [];
  let docs = true,
    testsOnly = true,
    known = true;
  const modules = new Set<string>();
  const changes = changed.map((path) => ({ path, before: before[path], after: after[path] }));
  const findings = evidenceBatch(changes, map, treeTests(before, after));
  for (const path of changed) {
    const a = before[path],
      b = after[path];
    const e = findings.get(path)!;
    if (e.affected) tests.push(...e.affected);
    edits.push(...e.edits.filter((edit) => !edit.advisory));
    warnings.push(...e.warnings.map((w) => path + "#" + w));
    if ((b?.split("\n").length ?? 0) - (a?.split("\n").length ?? 0) > map.growth) growth.push(path);
    for (const { glob, tag } of map.paths) if (matches(path, [glob])) tags.push(tag);
    const source = isSource(path),
      test = isTest(path),
      document = /\.(?:md|rst|txt)$/.test(path);
    const old = parseSource(path, source ? (a ?? "") : "");
    const next = parseSource(path, source ? (b ?? "") : "");
    if (
      !document &&
      (!source || !a || !b || typedStructure(old) !== typedStructure(next) || e.edits.length)
    )
      docs = false;
    if (
      !test ||
      (a !== undefined && !addsTests(old, next)) ||
      !b ||
      e.edits.some((x) => ["test-deletion", "disabled-test"].includes(x.kind))
    )
      testsOnly = false;
    if (source && !test) {
      const oldTypes = typeTargets(old),
        current = typeTargets(next);
      removedTypes.push(
        ...oldTypes.filter((t) => !current.some((v) => v.name === t.name)).map((t) => path + "#" + t.name),
      );
      const mod = modulePath(path, map);
      modules.add(mod);
      const imports = imported(next);
      if (imports.dynamic && !docs) tags.push("unknown");
      for (const dep of imports.targets) {
        const target = resolveFrom(after, path, dep);
        if (target && mod !== modulePath(target, map)) tags.push("cross-package");
      }
    } else if (test && b) tests.push(...testsIn(path, b).tests);
    else if (
      !source &&
      !document &&
      !snapshotFile(path, map) &&
      !matches(path, [...map.schemas, ...map.ui]) &&
      !/(?:^|\/)(?:package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path)
    )
      known = false;
    if (!b && a && source && !test && !spec.standing) tags.push("D2");
  }
  if (modules.size > 1) tags.push("cross-package");
  if (removedTypes.length) tags.push("D1");
  if (edits.some((e) => e.kind === "protected")) tags.push("gate");
  if (edits.some((e) => e.kind === "test-deletion")) tags.push("test-deletion");
  if (spec.standing) tags.push(spec.standing.kind);
  if (spec.bug) tags.push("fix");
  if (docs) tags.push("docs");
  else if (testsOnly) tags.push("test-addition");
  else if (!spec.standing && !spec.bug) {
    if (!known) tags.push("unknown");
    else if (
      spec.declared_class === "refactor" &&
      !dimensions.some((k) => surface.additions[k].length + surface.removals[k].length)
    )
      tags.push("refactor");
    else if (modules.size === 1) tags.push("feature-single-package");
    else if (!tags.length) tags.push("unknown");
  }
  if (!known || surface.unresolved.length) tags.push("unknown");
  if (!spec.standing && surface.removals.dependencies.length) tags.push("D2");
  if (
    surface.signatures.length ||
    surface.endpoints.some((ep) => !map.internalEndpoints.includes(ep)) ||
    ["exports", "public_members", "schema_fields"].some(
      (k) =>
        surface.additions[k as keyof typeof surface.count].length ||
        surface.removals[k as keyof typeof surface.count].length,
    )
  )
    tags.push("public-api");
  for (const name of surface.dependencies)
    tags.push(Object.hasOwn(map.dependencies, name) ? map.dependencies[name]! : "unknown");
  if (
    changed.some((p) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(p)) &&
    !surface.dependencies.length
  )
    tags.push("unknown");
  const applicable = unique(tags).sort();
  const scenarios = policy.scenarios
    .filter(
      (s) =>
        changed.some((p) => matches(p, s.paths)) ||
        s.classes.some((c) => applicable.includes(c)) ||
        spec.acceptance.some((a) => a.check === s.id),
    )
    .map((s) => s.id);
  const regressions = policy.regressions.flatMap((rule) =>
    regressionMatches(after, rule).map((path) => ({
      id: rule.id,
      path,
      unchanged: before[path] === after[path],
    })),
  );
  // Explanations must survive the journal round trip without becoming
  // part of the edit identifier or the author's declaration.
  const reviews: Record<string, Review> = {};
  const protections = protectionReviews(changes, false);
  for (const edit of edits) {
    const review = edit.kind === "protected" ? protections.get(edit.path) : editReview(edit);
    if (review) reviews[editId(edit)] = review;
  }
  return {
    hash: digest(diffOf(before, after)),
    changed,
    surface,
    over,
    soft,
    growth,
    edits,
    reviews,
    warnings,
    removedTypes,
    regressions,
    classes: applicable,
    risk: maxRisk(applicable),
    mismatch: !applicable.includes(spec.declared_class),
    scenarios,
    tests: unique(tests),
    rewrites: rewriteTargets(before, after, changed, findings),
    visual: changed.some((p) => matches(p, map.ui)),
  };
}
export type Analysis = ReturnType<typeof analyze>;
