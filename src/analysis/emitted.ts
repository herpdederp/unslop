import { z } from "zod";
import { digest, filePath, hash, maxRisk, paths, unique, type Tree } from "../core.js";
import type { Policy, Spec } from "../policy.js";
import type { Check } from "../records/contract.js";
import type { Analysis } from "./diff.js";
import { compareSurface, dimensions } from "./surface.js";
import { isSource, isTest } from "./syntax.js";

const declarations = (tree: Tree) =>
  Object.fromEntries(
    Object.entries(tree).filter(
      ([path]) => /\.d\.[cm]?ts$/.test(path) && !isTest(path.replace(/\.d\./, ".")),
    ),
  );
const api = z.object({ exports: z.array(z.string()), public_members: z.array(z.string()) });
const snapshot = z.object({
  base: hash,
  candidate: hash,
  signatures: z.array(filePath),
  additions: api,
  removals: api,
});
export function emittedDeclarations(before: Tree, after: Tree, map: Policy["risk"]) {
  const a = declarations(before),
    b = declarations(after);
  const diff = compareSurface(a, b, paths(a, b), { ...map, schemas: [], routes: [] });
  return snapshot.parse({
    base: digest(a),
    candidate: digest(b),
    signatures: diff.signatures,
    additions: diff.additions,
    removals: diff.removals,
  });
}
// Match emitted .d.ts/.d.mts/.d.cts identities to the corresponding source
// when counting additions. An imported type can change the result in an
// unchanged re-exporter, so compare all declarations, not just edited files.
function identity(value: string) {
  return value.replace(/\.(?:d\.)?([cm]?)[jt]sx?(?=#|$)/, ".$1ts");
}
function union(names: string[], observed: string[]) {
  const direct = new Set(names.map(identity));
  return unique([...names, ...observed.filter((item) => !direct.has(identity(item)))]);
}
export function compiledSurface(a: Analysis, checks: Check[], spec: Spec, p: Policy) {
  const requires = a.changed.some((path) => isSource(path) && !isTest(path));
  const report = z
    .object({ declarations: snapshot })
    .safeParse(checks.find((c) => c.check === "types")?.detail);
  if (!report.success) return { analysis: a, missing: requires };
  const delta = report.data.declarations;
  if (
    !delta.signatures.length &&
    !delta.additions.exports.length &&
    !delta.additions.public_members.length &&
    !delta.removals.exports.length &&
    !delta.removals.public_members.length
  )
    return { analysis: a, missing: false };
  const adjusted = structuredClone(a),
    surface = adjusted.surface;
  for (const dimension of ["exports", "public_members"] as const) {
    for (const side of ["additions", "removals"] as const)
      surface[side][dimension] = union(surface[side][dimension], delta[side][dimension]);
    surface.count[dimension] = surface.additions[dimension].length;
  }
  surface.signatures = union(surface.signatures, delta.signatures);
  adjusted.over = dimensions.filter((k) => surface.count[k] > spec.hard_surface[k]);
  if (!adjusted.classes.includes("public-api")) adjusted.classes.push("public-api");
  adjusted.classes.sort();
  adjusted.risk = maxRisk(adjusted.classes);
  adjusted.mismatch = !adjusted.classes.includes(spec.declared_class);
  adjusted.scenarios = unique([
    ...adjusted.scenarios,
    ...p.scenarios.filter((item) => item.classes.includes("public-api")).map((item) => item.id),
  ]);
  return { analysis: adjusted, missing: false };
}
