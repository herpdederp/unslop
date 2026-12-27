import { covers, digest, requireThat, type Tree } from "../core.js";
import { validateDeclarations, type Declared } from "../analysis/evidence.js";
import { testFile } from "../analysis/syntax.js";
import { checkEvidence, protectedEntry, protectGlobs } from "../evidence/check.js";
import { effectiveProfile } from "../evidence/profile.js";
import { snapshot, type Project } from "../review/project.js";
import { compareSnapshots, projectFile } from "./compare.js";
import { packageFile, readManifest } from "./imports.js";
import { finding, keyOf, selectable, type Issue, type Rule } from "./findings.js";
import { fallowIssues, knipIssues, requirementIssues, runKnip, styleIssues } from "./reports.js";
import { eslintIssues } from "./eslint.js";

export const defaultBlockers: Rule[] = [
  "undeclared-import",
  "implementation-stub",
  "omitted-code",
  "requirement-failed",
  "unrecognized-tests",
];
type Options = {
  profile?: ReturnType<typeof effectiveProfile>;
  declarations?: Declared[];
  entries?: string[];
  typed?: boolean;
  listInherited?: boolean;
  advisory?: boolean;
  failOn?: string[];
  knip?: true | { base: unknown; head: unknown };
  eslint?: { base: unknown; head: unknown };
  fallow?: unknown;
  aislop?: unknown;
  gaps?: unknown;
};

function checked(issues: Issue[], tree: Tree, entries: string[] = []) {
  for (const f of issues) requireThat(Object.hasOwn(tree, f.path), "unrelated-scanner-path");
  const included = issues.filter(
    (f) => !(["unused-file", "unused-export"].includes(f.kind) && covers(f.path, entries)),
  );
  return [...new Map(included.map((f) => [keyOf(f), f])).values()];
}

// The evidence rules need valid manifests. Compare a repaired one with an empty
// manifest, so its scripts still need review, and leave out a broken candidate.
function readableChanges(changes: Project["changes"]) {
  const invalid = (path: string, body?: string) =>
    body !== undefined && packageFile(path) && !readManifest(body);
  const broken = changes.filter((c) => invalid(c.path, c.after)).map((c) => c.path);
  return {
    broken,
    changes: changes
      .filter((c) => !broken.includes(c.path))
      .map((c) => (invalid(c.path, c.before) ? { ...c, before: "{}" } : c)),
  };
}

export function checkProject(p: Project, options: Options = {}) {
  const entries = protectGlobs.parse(options.entries ?? []);
  const profile = options.profile ?? effectiveProfile();
  const extra = options.failOn ?? [];
  requireThat(!options.advisory || !extra.length, "conflicting-quality-policy");
  requireThat(
    extra.every((rule) => selectable.has(rule)),
    "unknown-quality-rule",
  );
  requireThat(
    !extra.includes("requirement-failed") || options.gaps !== undefined,
    "requirement-rule-needs-gaps",
  );
  const policy = {
    advisory: options.advisory ?? false,
    typed: options.typed || extra.includes("redundant-condition"),
    entries,
    failOn: [...new Set(extra)].sort(),
    defaults: options.advisory ? [] : defaultBlockers,
  };
  const before = snapshot(p.repo, p.base, projectFile),
    after = snapshot(p.repo, p.head, projectFile);
  const comparison = compareSnapshots(before, after, entries, policy.typed, options.listInherited);
  const { base, head } = comparison.identities;
  const { warnings, unresolved, ungoverned } = comparison;
  const engines = ["source", "typescript"];
  if (options.knip) {
    const reports =
      options.knip === true
        ? {
            base: runKnip(before.batches(Object.keys(base)), entries),
            head: runKnip(after.batches(Object.keys(head)), entries),
          }
        : options.knip;
    if (options.knip !== true)
      warnings.push("Knip JSON has no commit IDs. Verify both snapshots and settings.");
    comparison.compare(
      "knip",
      checked(knipIssues(reports.base), base, entries),
      checked(knipIssues(reports.head), head, entries),
    );
    engines.push("knip");
  }
  if (options.fallow !== undefined) {
    comparison.compare("fallow", [], checked(fallowIssues(options.fallow, p, warnings), head, entries));
    engines.push("fallow");
  }
  if (options.aislop !== undefined) {
    comparison.compare(
      "aislop",
      [],
      styleIssues(options.aislop, base, head, { before: before.read, after: after.read }),
    );
    warnings.push("aislop suggestions have no commit IDs. Verify the changed lines against the candidate.");
    engines.push("aislop");
  }
  if (options.eslint) {
    const reports = eslintIssues(options.eslint, base, head, before.read, after.read);
    comparison.compare("eslint", reports.before, reports.after);
    warnings.push("ESLint JSON has no commit IDs. Verify both snapshots and settings.");
    engines.push("eslint");
  }
  if (options.gaps !== undefined) {
    comparison.compare("gaps", [], checked(requirementIssues(options.gaps, p), head));
    engines.push("gaps");
  }
  const occurrences = new Map<string, number>();
  const quality = comparison.added.map((issue) => {
    const key = keyOf(issue),
      n = occurrences.get(key) ?? 0;
    occurrences.set(key, n + 1);
    const blocking =
      policy.failOn.includes(issue.kind) || (!issue.uncertain && policy.defaults.includes(issue.kind));
    return finding(issue, blocking, n);
  });
  const { changes, broken } = readableChanges(p.changes);
  const omitted = [...p.omitted, ...broken];
  const declarations = options.declarations ?? [];
  // Only the evidence pass can tell which test files it did not understand, but
  // it rejects unknown declarations. Prepare a finding for each candidate first.
  // The ID covers both versions, so a declaration cannot excuse a later edit.
  const unread = new Map(
    p.changes
      .filter((c) => c.after !== undefined && testFile(c.path))
      .map(({ path, before, after }) => [
        path,
        finding(
          {
            kind: "unrecognized-tests",
            path,
            output: "<file>",
            anchor: digest([before ?? null, after]),
            reason: "Unslop recognized no tests in this file, so it cannot tell whether any were lost.",
            engines: ["source"],
          },
          policy.failOn.includes("unrecognized-tests") || policy.defaults.includes("unrecognized-tests"),
          0,
        ),
      ]),
  );
  const ids = new Set([...quality, ...unread.values()].map((f) => f.id));
  const evidence = checkEvidence(
    changes,
    declarations.filter((d) => !ids.has(d.edit)),
    false,
    profile.protect,
    {
      lookup: p.lookup,
      areaOf: comparison.areaOf,
      unprotect: profile.unprotect,
      reporters: profile.reporters,
      skipped: omitted.length,
    },
  );
  for (const f of evidence.findings) {
    if (policy.failOn.includes(f.kind)) f.severity = "blocking";
  }
  const unrecognized = (evidence.counts.unrecognizedTests ?? []).map((path) => unread.get(path)!);
  quality.push(...unrecognized);
  if (unrecognized.length)
    comparison.counts.set("unrecognized-tests", {
      introduced: unrecognized.length,
      inherited: 0,
      resolved: 0,
    });
  const findings = [...evidence.findings, ...quality];
  validateDeclarations(
    findings.map((f) => f.id),
    declarations,
  );
  for (const f of quality) {
    f.area = comparison.areaOf(f.path);
    const declared = declarations.find((d) => d.edit === f.id);
    if (declared) {
      f.declared = true;
      f.reason = declared.reason;
      f.instruction = "Leave the declaration and its reason for human review.";
    }
  }
  const blocking = findings.filter((f) => f.severity === "blocking" && !f.declared).length;
  const changed = new Set(p.changes.map((c) => c.path));
  const incomplete =
    ungoverned.length > 0 ||
    unresolved.some((path) => changed.has(path)) ||
    omitted.some(
      (path) => projectFile(path) || protectedEntry(path, profile.protect, false, profile.unprotect),
    );
  for (const path of ungoverned)
    warnings.push("Production sources depend on " + path + ", which could not be read. Fix it and rerun.");
  if (omitted.length) warnings.push("Some changed files could not be analyzed. Check the omitted paths.");
  const info = findings.filter((f) => f.severity === "info" && !f.declared).length;
  const status: "incomplete" | "fail" | "pass" = incomplete ? "incomplete" : blocking ? "fail" : "pass";
  return {
    kind: "unslop-check-v1" as const,
    base: p.base.version,
    head: p.head.version,
    profileDigest: profile.profileDigest,
    ...evidence,
    findings,
    blocking,
    declared: declarations.length,
    info,
    status,
    quality: {
      engines,
      policy,
      policyDigest: digest([profile.profileDigest, policy, engines]),
      byKind: Object.fromEntries(comparison.counts),
      ...(options.listInherited && { inherited: comparison.inherited }),
      scope: comparison.scope,
    },
    warnings,
    omitted,
  };
}
