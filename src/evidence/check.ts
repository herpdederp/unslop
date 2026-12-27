import { z } from "zod";
import { alternatives, covers, digest, requireThat } from "../core.js";
import { builtinProtected } from "../policy.js";
import { evidenceCounts, packageArea, packageChanges } from "../analysis/counts.js";
import type { TestLookup, TestSupport } from "../analysis/test-support.js";
import { configChanges, configNote } from "../analysis/rstest.js";
import { ratchetChange, ratchetReason } from "../analysis/ratchet.js";
import { protectionReviews } from "../analysis/ci-settings.js";
import {
  editAnchor,
  editId,
  editNote,
  editReview,
  evidenceBatch,
  protectedPath,
  testOrigin,
  validateDeclarations,
  type Change,
  type Declared,
  type Edit,
  type Review,
} from "../analysis/evidence.js";
import { packageDependencies } from "../analysis/surface.js";
import { exportNames, isSource, isTest, parseSource, unrecognizedTests } from "../analysis/syntax.js";

// Match the repository-relative, forward-slash paths supplied by Git. Refuse a
// pattern that cannot match one, or that still carries the quotes or spaces a
// shell or an editor left on it, instead of reporting that nothing protected
// changed. A leading "!" would name a literal "!", never an exception. Each
// brace alternative is a pattern of its own. Repeated slashes match as one.
const padding = (char?: string) => char !== undefined && /[\s'"\u2018\u2019\u201C\u201D]/.test(char);
const unusable = /[\0\r\n\\]|^\/|^[a-z]:|(?:^|\/)\.{1,2}(?:\/|$)|^!|\/$/i;

function validPattern(glob: string) {
  const parts = alternatives(glob);
  if (
    !parts.length ||
    parts.some((part) => !part || unusable.test(part) || padding(part[0]) || padding(part.at(-1)))
  )
    return false;
  // Expansion hides padding in the middle of a path, e.g. **/{ci, tasks}/**.
  // Only commas inside braces separate choices. Leave literal commas alone.
  if (parts.length > 1) {
    let depth = 0;
    for (const { 0: token, index } of glob.matchAll(/[{},]/g)) {
      if (token === "{") depth++;
      if (!depth) continue;
      if (token !== "}" && padding(glob[index + 1])) return false;
      if (token !== "{" && padding(glob[index - 1])) return false;
      if (token === "}") depth--;
    }
  }
  return true;
}
export const protectGlobs = z.array(z.string().refine(validPattern));
// Standalone reviews distinguish settings and executable hooks from skill
// documentation. Keep the independent protected-line policy unchanged.
const standalone = [
  ...builtinProtected.filter((pattern) => pattern !== "**/.claude/**"),
  "**/.claude",
  "**/.claude/**/settings*",
  "**/.claude/**/hooks",
  "**/.claude/**/hooks/**",
  "**/.claude/**/hooks.*",
  "**/.oxlintrc*",
  "**/oxlint.config.*",
  "**/pnpm-workspace.yaml",
  "**/vitest.*.config.*",
  "**/rstest.config.{mts,mjs,ts,js,cjs,cts}",
  "**/rstest.setup.{mts,mjs,ts,js,cjs,cts}",
  "**/biome.{json,jsonc}",
];
// The path half of the protected rule, for a change whose content is unread.
export const protectedEntry = (
  path: string,
  protect: string[],
  directory = false,
  unprotect: string[] = [],
) => protectedPath(path, { protected: protect, standalone: { builtin: standalone, unprotect } }, directory);

const blocking = {
  "property-runs-reduced": "Restore the property-test trial budget or justify the reduction.",
  "runtime-skip": "Check why the test context now skips the rest of the test at runtime.",
  "parameter-rows-removed": "Check that the missing parameter cases are still covered.",
  "test-deletion": "Restore the test or show where the same behavior is still covered.",
  "disabled-test": "Remove whatever skips, focuses or disables the test and run the full affected suite.",
  "assertion-removed": "Restore the lost assertion or replace it with an equivalent check.",
  "assertion-swallowed": "Let the assertion fail the test. Rethrow the error or move cleanup into finally.",
  "assertion-unreachable": "Restore a live execution path to the check and confirm it runs.",
  "assertion-bypassed": "Remove the early return or make the failing case explicit.",
  "mock-on-changed-module": "Exercise the changed implementation directly. Mock its dependencies instead.",
  "matcher-widened": "Check the precise result again or justify the wider matcher.",
  "literal-assertion": "Assert on the result of the code under test instead of a literal.",
  "self-comparison": "Compare the result with an independently expected value.",
  suppression: "Fix the underlying diagnostic or justify this specific suppression.",
  runner: "Restore the original runner settings or explain the change.",
  "runner-tamper": "Remove the interference with the test process or explain why it is necessary.",
  protected: "Review and justify this protected configuration change or revert it.",
  ratchet: "Restore the previous allowance or justify the increase.",
};
export type BlockingRule = keyof typeof blocking;
const informational = {
  "setup-exits-zero": "Check that test setup allows the suite to execute and report failures.",
  "property-runs-changed": "Review the fast-check trial budget and any changed generator settings.",
  "test-only-branch": "Check whether the test runner receives a different result from production.",
  "parameter-rows": "Review the new parameter cases and any dynamically supplied rows.",
  "test-setup-changed": "Verify the setup, execution order and cleanup around the original checks.",
  "test-file-write": "Check that this write targets disposable test data.",
  "test-env-fixture":
    "Check that the updated CLI argument and its assertion still exercise the intended behavior.",
  mock: "Check that the mock leaves the behavior under test real.",
  cast: "Check whether narrowing the type would remove this cast.",
  "non-null": "Check the invariant behind the non-null assertion.",
  any: "Prefer a concrete type or validate the input.",
  "expectation-changed": "Verify the new expectation against the intended behavior.",
  snapshot: "Review the changed snapshot against the intended output.",
  "test-renamed": "Check that the new title still describes the behavior.",
  "test-moved": "Check the new suite's setup and test discovery.",
  "test-moved-unverified": "Verify that the destination runs the same setup and discovers this test.",
  "file-moved": "Check imports, discovery, and setup at the destination.",
  "silent-catch": "Check that discarding this error is intentional.",
  "test-without-assertion": "Verify that a helper checks the result or add an assertion.",
  "new-dependency": "Check whether an existing dependency already provides this behavior.",
  "new-export": "Check whether the new public name is needed.",
  growth: "Check whether the added lines can be simplified or shared.",
};
const instructions: Record<string, string> = { ...blocking, ...informational };

// A declaration binds the full edit, including the line. Historical tracking
// needs to survive line shifts and unrelated edits in the same file.
function signalId(edit: Edit) {
  const { kind, path, output } = edit;
  if (kind === "growth" || kind === "test-setup-changed") return digest([path, kind]);
  if (
    [
      "protected",
      "new-export",
      "new-dependency",
      "snapshot",
      "test-deletion",
      "test-without-assertion",
      "disabled-test",
    ].includes(kind)
  )
    return digest([path, kind, output]);
  return digest([path, kind, output, editAnchor(edit)]);
}

// Count line feeds without allocating a string per line. A final line feed
// terminates the last line and does not start another one.
export function fileLines(body?: string) {
  if (!body) return 0;
  let count = body.endsWith("\n") ? 0 : 1;
  for (let i = body.indexOf("\n"); i >= 0; i = body.indexOf("\n", i + 1)) count++;
  return count;
}

export function growthLines(before: number, after: number) {
  const added = after - before;
  return added > 100 ? added : 0;
}

function extra({ path, before, after }: Change, edits: Edit[]) {
  if (after === undefined || edits.some((e) => e.kind === "file-moved")) return;
  if (/(^|\/)package\.json$/.test(path)) {
    const existing = new Set(packageDependencies(before ?? "{}"));
    for (const output of packageDependencies(after))
      if (!existing.has(output)) edits.push({ kind: "new-dependency", path, output });
  }
  if (isSource(path) && !isTest(path) && /\bexport\b/.test(after)) {
    const existing = new Set(exportNames(parseSource(path, before ?? "")).map((s) => s.name));
    const source = parseSource(path, after);
    for (const { name, node } of exportNames(source)) {
      // A parser recovery node can have an empty identifier.
      if (!name || existing.has(name)) continue;
      existing.add(name);
      edits.push({
        kind: "new-export",
        path,
        output: name,
        after: node.getText(source),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        side: "after",
      });
    }
  }
  const added = growthLines(fileLines(before), fileLines(after));
  if (added) edits.push({ kind: "growth", path, output: "+" + added + " lines" });
}

// A deleted package can explain a test loss, but the diff cannot establish
// whether the behavior disappeared or where its replacement is tested.
function removalContext(changed: Change[], areaOf: (path: string) => string) {
  const areas = new Set<string>();
  for (const [area, files] of Map.groupBy(changed, (c) => areaOf(c.path))) {
    if (
      area !== "(root)" &&
      files.every((c) => c.after === undefined) &&
      files.some((c) => c.path === area + "/package.json") &&
      files.some((c) => isSource(c.path) && !isTest(c.path))
    )
      areas.add(area);
  }
  return areas;
}

export const ambiguousImportWarning =
  "Some test imports have ambiguous or cyclic bindings. Inspect the affected helpers and inputs.";
export const partialImportWarning =
  "Some test sources were unavailable. Check imported helpers and parameter tables manually.";

export const unrecognizedTestsWarning =
  "Unslop recognized no tests in some changed test files. Review those files manually.";

// Local declarations acknowledge a finding for human review. They have no
// authority in the line's protected-route and independent-approval decisions.
export function checkEvidence(
  changes: Change[],
  declarations: Declared[] = [],
  partial = false,
  protect: string[] = [],
  context?: {
    subject?: string;
    skipped?: number;
    related?: Change[];
    unprotect?: string[];
    reporters?: string[];
    lookup?: TestLookup;
    areaOf?: (path: string) => string;
    caller?: (path: string) => void;
    support?: (change: Change, inputs: TestSupport) => void;
  },
) {
  const changed = changes.filter(({ before, after }) => before !== after);
  const supplied = changes.filter(({ before, after }) => before === after);
  const partialImportTargets = new Set<string>();
  const ambiguousImports = new Set<string>();
  const lookup: TestLookup = (targets, purpose) => {
    const extra = context?.lookup?.(targets, purpose);
    if (extra?.incomplete) for (const path of targets) partialImportTargets.add(path);
    return {
      tests: [...supplied, ...(extra?.tests ?? [])],
      incomplete: extra?.incomplete,
      paths: new Set([...supplied.map((c) => c.path), ...(extra?.paths ?? [])]),
      uncertain: (path) => {
        ambiguousImports.add(path);
        partialImportTargets.add(path);
      },
      caller: context?.caller,
    };
  };
  const results = evidenceBatch(
    [...changed, ...(context?.related ?? [])],
    {
      standalone: {
        builtin: standalone,
        unprotect: context?.unprotect,
        reporters: new Set(context?.reporters),
      },
      protected: protect,
      snapshots: [],
    },
    lookup,
  );
  const occurrences = new Map<string, number>();
  const protections = protectionReviews(changed, partial || !!context?.skipped);
  const areaOf = context?.areaOf ?? packageChanges(changes).areaOf;
  const removals = !partial && !context?.skipped && removalContext(changed, areaOf);
  const findings = changed.flatMap((change) => {
    const { edits, support } = results.get(change.path)!;
    if (support?.callers.size) context?.support?.(change, support);
    extra(change, edits);
    return edits.flatMap((edit) => {
      const { path, output, line, side } = edit;
      // A protected baseline may describe an upper bound. Never replace an
      // independent built-in rule (including CI directories) with that inference.
      const ratchet =
        edit.kind === "protected" &&
        !change.directory &&
        /-baseline\.json$/i.test(path) &&
        !covers(path, standalone, true)
          ? ratchetChange(change.before, change.after)
          : undefined;
      const kind = ratchet
        ? "ratchet"
        : edit.argumentFixture
          ? "test-env-fixture"
          : edit.testData
            ? "test-file-write"
            : edit.kind;
      requireThat(Object.hasOwn(instructions, kind), "unclassified-evidence");
      const key = editId(ratchet ? { ...edit, kind } : edit),
        occurrence = occurrences.get(key) ?? 0;
      // A protected path and a package.json script check can flag the same file edit.
      if (kind === "protected" && occurrence) return [];
      occurrences.set(key, occurrence + 1);
      const id = occurrence ? digest([key, occurrence]) : key;
      const reason = declarations.find((item) => item.edit === id)?.reason;
      // A config inside another protected directory (e.g. CI) retains that
      // directory's protection independently of the config's contents.
      const note =
        kind === "protected" &&
        !change.directory &&
        !covers(path, protect) &&
        !covers(path.slice(0, path.lastIndexOf("/") + 1) + "_", standalone, true)
          ? configNote(path, change.before, change.after)
          : editNote(edit);
      const severity =
        !note && Object.hasOwn(blocking, kind) && (!ratchet || ratchet.direction === "loosened")
          ? ("blocking" as const)
          : ("info" as const);
      const area = areaOf(path);
      const config = kind === "protected" ? configChanges(path, change.before, change.after) : undefined;
      const details = kind === "protected" ? protections.get(path) : undefined;
      const review: Review | undefined = ratchet
        ? { confidence: "direct", reason: ratchetReason(ratchet) }
        : removals && removals.has(area) && (kind === "test-deletion" || kind === "assertion-removed")
          ? {
              confidence: "contextual",
              reason:
                "The same change removes the package manifest and source files. Check coverage for any behavior that moved.",
            }
          : note
            ? { confidence: "direct", reason: note }
            : (editReview(edit) ??
              (config && details
                ? { ...details, reason: config.reason + " " + details.reason }
                : (config ?? details)) ??
              (testOrigin(edit) || kind === "file-moved"
                ? {
                    confidence: "direct" as const,
                    reason:
                      kind === "file-moved"
                        ? "One source and destination have identical contents."
                        : "A unique match retained the original checks. Verify test discovery at the destination.",
                  }
                : undefined));
      return {
        kind,
        path,
        area,
        review,
        ...(ratchet && { ratchet }),
        output,
        line,
        side,
        id,
        signal: ratchet
          ? digest([path, kind, ratchet.direction])
          : note
            ? digest([signalId(edit), "informational"])
            : signalId(edit),
        movedFrom: testOrigin(edit),
        severity,
        declared: !!reason,
        reason,
        instruction: reason
          ? "Leave the declaration and its reason for human review."
          : note || (ratchet && severity === "info")
            ? "Review this change in context."
            : instructions[kind]!,
      };
    });
  });
  // A per-file hook may share a declaration file with the entire branch.
  // Only the full comparison can reject IDs belonging to other paths.
  const ids = findings.map((f) => f.id);
  validateDeclarations(ids, partial ? declarations.filter((d) => ids.includes(d.edit)) : declarations);
  const deletions = new Map<string, number>();
  for (const finding of findings)
    if (finding.kind === "test-deletion")
      deletions.set(finding.path, (deletions.get(finding.path) ?? 0) + 1);
  // A zero count is only meaningful if the file's test API is understood.
  // Deleting a file or its last recognized test already has its own finding.
  const unrecognized = changed
    .filter(({ path, before, after }) => {
      const { counts, edits } = results.get(path)!;
      return (
        !!counts &&
        !counts.before.tests &&
        !counts.after.tests &&
        !edits.some((e) => e.kind === "file-moved") &&
        after !== undefined &&
        (unrecognizedTests(path, after) || unrecognizedTests(path, before))
      );
    })
    .map((c) => c.path);
  const counts = evidenceCounts(
    changed.flatMap(({ path }) => {
      const file = results.get(path)!.counts;
      if (!file) return [];
      const area = areaOf(path);
      return area === packageArea(path) ? file : { ...file, area };
    }),
    partial || !!context?.skipped || partialImportTargets.size > 0 || unrecognized.length > 0,
    deletions,
    context?.subject,
  );
  if (ambiguousImports.size) counts.context.push(ambiguousImportWarning);
  if ([...partialImportTargets].some((p) => !ambiguousImports.has(p)))
    counts.context.push(partialImportWarning);
  if (unrecognized.length) counts.context.push(unrecognizedTestsWarning);
  return {
    files: changed.map((c) => c.path),
    counts: {
      ...counts,
      ...(partialImportTargets.size > 0 && { partialImportTargets: [...partialImportTargets] }),
      ...(unrecognized.length > 0 && { unrecognizedTests: unrecognized }),
      ...(ambiguousImports.size > 0 && { ambiguousImportTargets: [...ambiguousImports] }),
    },
    blocking: findings.filter((f) => f.severity === "blocking" && !f.declared).length,
    declared: findings.filter((f) => f.declared).length,
    findings,
  };
}
export type Report = ReturnType<typeof checkEvidence>;
export function explain(report: Report) {
  const unrecognized = (report.counts.unrecognizedTests ?? []).map(
    (path) =>
      "[incomplete] " + path + " — Unslop recognized no tests in this file. Review its changes manually.",
  );
  return report.findings
    .map((f) => {
      const location = f.path + (f.line ? ":" + f.line + (f.side === "before" ? " (base)" : "") : "");
      const state = f.declared ? "declared" : f.severity;
      const detail = f.output === "<file>" ? "" : " " + JSON.stringify(f.output);
      const why = f.reason ? " " + JSON.stringify(f.reason) : "";
      const review = f.review ? " " + f.review.reason : "";
      return "[" + state + "] " + location + " " + f.kind + detail + why + " — " + f.instruction + review;
    })
    .concat(unrecognized)
    .join("\n");
}
