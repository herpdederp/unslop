import { z } from "zod";
import { evidence } from "../analysis/evidence.js";
import { compareSurface } from "../analysis/surface.js";
import { snapshotFile } from "../analysis/syntax.js";
import { digest, filePath, gitSha, hash, id, instant, requireThat, sameSet, type Tree } from "../core.js";
import { surfaceSchema, type Policy } from "../policy.js";
import { inventory, knip } from "../trim/inventory.js";
import { selectionSchema } from "../trim/selector.js";
import type { Guest } from "../worker/docker.js";
import { runInspection } from "../worker/supervisor.js";

export const flagState = selectionSchema.shape.flag.unwrap();
export const inventoryReport = z.strictObject({
  policy: hash,
  base: gitSha,
  tree: hash,
  at: instant,
  version: hash,
  analysis: hash,
  files: z.int().nonnegative(),
  suppressions: z.int().nonnegative(),
  snapshots: z.array(filePath),
  duplicatePairs: z.int().nonnegative(),
  surface: surfaceSchema,
  baseline: z.array(hash),
  unresolved: z.array(z.string()),
  missing: z.array(filePath),
  unusedFiles: z.array(filePath),
  unusedExports: z.array(z.string()),
  unusedDependencies: z.array(z.string()),
  unlistedDependencies: z.array(z.string()).optional(),
  productionCandidates: z.array(filePath),
  flags: z.record(id, flagState),
  expired: z.array(id),
});
export type InventoryReport = z.infer<typeof inventoryReport>;

export async function inspectBase(
  p: Policy,
  files: Tree,
  base: string,
  guest: Guest,
  at: number,
  flags: InventoryReport["flags"] = {},
) {
  requireThat(guest.image === p.worker, "unpinned-worker");
  const inventoryResult = inventory(files, p.risk.inventory);
  const normal = await knip(guest, files, p);
  const production = await knip(guest, files, p, true);
  const inspected = await runInspection(guest, files, p.tools, p.risk, files["tsconfig.json"]);
  const duplicateReport = z.object({ duplicates: z.array(z.unknown()) }).parse(
    await guest.run({
      action: "duplicates",
      tree: files,
      tools: p.tools,
      config: files["tsconfig.json"],
    }),
  );
  const paths = Object.keys(files).sort();
  const suppressions = paths.flatMap((path) =>
    evidence(path, undefined, files[path], p.risk).edits.filter((e) => e.kind === "suppression"),
  );
  const evidenceOfRun = {
    inventory: inventoryResult,
    normal,
    production,
    findings: inspected.findings,
    duplicates: duplicateReport.duplicates,
    suppressions,
  };
  const report = inventoryReport.parse({
    policy: digest(p),
    base,
    tree: digest(files),
    at,
    version: digest(p.risk.inventory),
    analysis: digest(evidenceOfRun),
    files: paths.length,
    suppressions: suppressions.length,
    snapshots: paths.filter((path) => snapshotFile(path, p.risk)),
    duplicatePairs: duplicateReport.duplicates.length,
    surface: compareSurface({}, files, paths, p.risk).count,
    baseline: inspected.findings.map((f) => f.fingerprint),
    unresolved: [...inventoryResult.unknown, ...normal.unresolved, ...production.unresolved],
    missing: inventoryResult.missing,
    unusedFiles: normal.files,
    unusedExports: normal.exports,
    unusedDependencies: normal.dependencies,
    unlistedDependencies: normal.unlisted,
    productionCandidates: production.files,
    flags,
    expired: p.exceptions.filter((e) => e.expires <= at).map((e) => e.id),
  });
  return { command: { action: "inventory", report }, evidence: evidenceOfRun };
}
export function drift(p: Policy, now: number, current: InventoryReport, previous?: InventoryReport) {
  const review: string[] = [];
  const inventory = p.risk.inventory;
  for (const [name, flag] of Object.entries(current.flags)) {
    if (
      flag.observed > now ||
      flag.validUntil <= now ||
      !inventory.flagReaders.includes(flag.reader) ||
      !sameSet(Object.keys(flag.environments), inventory.flagEnvironments) ||
      !inventory.flagEnvironments.length
    )
      review.push("flag-state-unknown/" + name);
    else if (!flag.exceptions.length && new Set(Object.values(flag.environments)).size === 1)
      review.push("review-complete-rollout/" + name);
  }
  for (const item of p.exceptions) if (item.expires <= now) review.push("expired-exception/" + item.id);
  if (current.duplicatePairs) review.push("ticket-only/D5");
  if (current.unlistedDependencies?.length) review.push("unlisted-dependencies");
  if (current.missing.length || current.unresolved.length) review.push("inventory-incomplete");
  if (previous) {
    for (const metric of ["duplicatePairs", "suppressions"] as const)
      if (current[metric] > previous[metric]) review.push("rising/" + metric);
    for (const dimension of Object.keys(current.surface) as (keyof InventoryReport["surface"])[])
      if (current.surface[dimension] > previous.surface[dimension]) review.push("rising/" + dimension);
  }
  return { review, previous: previous?.analysis, current: current.analysis };
}
