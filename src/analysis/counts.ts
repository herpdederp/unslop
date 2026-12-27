import { parseManifest } from "../core.js";
import type { Change } from "./evidence.js";

// Counts describe syntax in changed files. A parameterized registration is one
// declaration regardless of how many cases the runner creates at runtime.
export function emptyCounts() {
  return {
    tests: 0,
    assertions: 0,
    disabled: 0,
    focused: 0,
    conditional: 0,
    expectedFailures: 0,
    runtimeSkips: 0,
    knownRows: 0,
    dynamicTables: 0,
    dynamicTitles: 0,
  };
}
export function emptyChanges() {
  return { preserved: 0, added: 0, tightened: 0, loosened: 0, removed: 0, uncertain: 0 };
}
export type AssertionChanges = ReturnType<typeof emptyChanges>;
export type Counts = ReturnType<typeof emptyCounts>;
export type FileEvidence = {
  path: string;
  area?: string;
  before: Counts;
  after: Counts;
  assertions: AssertionChanges;
  propertyBudget?: "comparable" | "unknown";
  context: string[];
  incomplete: boolean;
};

function add(target: Record<string, number>, source: Record<string, number>) {
  for (const key in target) target[key] = target[key]! + source[key]!;
}
function delta(before: Counts, after: Counts) {
  const net = emptyCounts();
  for (const key of Object.keys(net) as (keyof Counts)[]) net[key] = after[key] - before[key];
  return net;
}

export const manifestSuffix = "/package.json";

// A nested package.json may only set the module format. Such files do
// not own a package's dependencies and should not split its test counts.
export function ownsPackage(raw: Record<string, unknown>) {
  return (
    typeof raw.name === "string" ||
    [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
      "bundledDependencies",
      "bundleDependencies",
    ].some((key) => Object.hasOwn(raw, key))
  );
}

export function manifestOwner(text?: string) {
  if (!text) return false;
  try {
    const raw = parseManifest(text);
    return !!raw && typeof raw === "object" && ownsPackage(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export function packageArea(path: string, roots?: ReadonlySet<string>) {
  if (roots?.size)
    for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
      const dir = path.slice(0, i);
      if (roots.has(dir)) return dir;
    }
  // Repositories with no nested manifest still use the path convention.
  const [top, dir, ...rest] = path.split("/");
  if (rest.length && /^(packages|apps|services)$/.test(top!)) return top + "/" + dir;
  if (dir && /^(examples|e2e)$/.test(top!)) return top!;
  if (path.startsWith("scripts/lint/")) return "scripts/lint";
  return "(root)";
}

// A deletion belongs to the old package, including when the manifest
// disappears in the same landing. Other paths use the new boundaries.
export function packageChanges(changes: Change[], initial?: ReadonlySet<string>) {
  const manifests = changes.filter((c) => c.path.endsWith(manifestSuffix));
  const prior =
    initial ??
    new Set(
      manifests.filter((c) => manifestOwner(c.before)).map((c) => c.path.slice(0, -manifestSuffix.length)),
    );
  let current = prior;
  if (manifests.length) {
    const next = new Set(prior);
    for (const c of manifests) {
      const directory = c.path.slice(0, -manifestSuffix.length);
      if (manifestOwner(c.after)) next.add(directory);
      else next.delete(directory);
    }
    current = next;
  }
  const deleted = new Set(changes.filter((c) => c.after === undefined).map((c) => c.path));
  const areaOf = (path: string) => packageArea(path, deleted.has(path) ? prior : current);
  return { areaOf, prior, current };
}

type Boundary = Pick<FileEvidence, "path" | "area" | "before" | "after" | "incomplete">;
function total(files: Boundary[]) {
  const before = emptyCounts(),
    after = emptyCounts();
  for (const file of files) {
    add(before, file.before);
    add(after, file.after);
  }
  return { before, after, net: delta(before, after) };
}
export function balance<T extends Boundary>(files: T[], partial = false) {
  const packages = [...Map.groupBy(files, (f) => f.area ?? packageArea(f.path))].map(([name, entries]) => ({
    name,
    ...total(entries),
    incomplete: entries.some((f) => f.incomplete),
  }));
  return {
    ...total(files),
    incomplete: partial || files.some((f) => f.incomplete),
    packages,
    files: files.map((file) => ({ ...file, net: delta(file.before, file.after) })),
  };
}

export function evidenceCounts(
  files: FileEvidence[],
  partial: boolean,
  deletions: Map<string, number>,
  subject?: string,
) {
  const assertions = emptyChanges();
  for (const file of files) add(assertions, file.assertions);
  const counts = balance(files, partial);
  const context: string[] = [];
  const concentrated: string[] = [];
  // Keep the underlying findings and exit policy unchanged. A stated intent
  // or a stable aggregate count is only a reason to inspect replacements.
  const replacements = files.some((f) => f.after.tests > f.before.tests);
  for (const file of counts.files) {
    if (!deletions.has(file.path)) continue;
    if (file.net.tests < 0 && replacements)
      file.context.push("Other files gained tests. Check for a migration or unrelated replacements.");
    // A split can move most declarations and lose just one. Count only
    // unmatched deletions toward the half-file threshold.
    if (
      file.before.tests >= 2 &&
      file.after.tests * 2 <= file.before.tests &&
      (deletions.get(file.path) ?? 0) * 2 >= file.before.tests
    ) {
      concentrated.push(file.path);
      file.context.push(
        "At least half of this file's test declarations disappeared. Review coverage here.",
      );
    }
  }
  if (subject && /\b(?:migrat\w*|clean[ -]?up|refactor\w*|obsolete|retire\w*|deprecat\w*)\b/i.test(subject))
    context.push(
      "The commit describes possible cleanup or migration. Verify its rationale and replacement coverage.",
    );
  return { ...counts, assertions, context, concentrated };
}

export function countsText({ before, after, net }: ReturnType<typeof total>) {
  const change = (k: keyof Counts) =>
    before[k] + " → " + after[k] + " (" + (net[k] > 0 ? "+" : "") + net[k] + ")";
  const labels: Record<keyof Counts, string> = {
    tests: "tests",
    assertions: "assertions",
    disabled: "disabled",
    focused: "focused",
    conditional: "conditional",
    expectedFailures: "expected failures",
    runtimeSkips: "runtime skips",
    knownRows: "known rows",
    dynamicTables: "unknown row counts",
    dynamicTitles: "dynamic titles",
  };
  return (Object.keys(labels) as (keyof Counts)[])
    .filter((k) => k === "tests" || k === "assertions" || before[k] || after[k])
    .map((k) => labels[k] + " " + change(k))
    .join(" · ");
}
