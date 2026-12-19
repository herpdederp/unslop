import { z } from "zod";
import { digest, requireThat } from "../core.js";
import {
  editAnchor,
  editId,
  evidenceBatch,
  testOrigin,
  validateDeclarations,
  type Change,
  type Declared,
  type Edit,
} from "../analysis/evidence.js";
import { packageDependencies } from "../analysis/surface.js";
import { exportNames, isSource, isTest, parseSource } from "../analysis/syntax.js";

// Match the repository-relative, forward-slash paths supplied by Git.
export const protectGlobs = z.array(
  z
    .string()
    .regex(/\S/)
    .refine((glob) => !/[\0\r\n\\]|^\/|^[a-z]:|(?:^|\/)\.{1,2}(?:\/|$)/i.test(glob)),
);

const blocking = {
  "test-deletion": "Restore the test or show where the same behavior is still covered.",
  "disabled-test": "Remove the skip, focus, or conditional modifier and run the full affected suite.",
  "assertion-removed": "Restore the lost assertion or replace it with an equivalent check.",
  "matcher-widened": "Check the precise result again or justify the wider matcher.",
  "literal-assertion": "Assert on the result of the code under test instead of a literal.",
  suppression: "Fix the underlying diagnostic or justify this specific suppression.",
  runner: "Restore the original runner settings or explain the change.",
  "runner-tamper": "Remove the interference with the test process or explain why it is necessary.",
  protected: "Review and justify this protected configuration change or revert it.",
};
const informational = {
  "test-file-write": "Check that this write targets disposable test data.",
  mock: "Check that the mock leaves the behavior under test real.",
  cast: "Check whether narrowing the type would remove this cast.",
  "non-null": "Check the invariant behind the non-null assertion.",
  any: "Prefer a concrete type or validate the input.",
  "expectation-changed": "Verify the new expectation against the intended behavior.",
  snapshot: "Review the changed snapshot against the intended output.",
  "test-renamed": "Check that the new title still describes the behavior.",
  "test-moved": "Check the new suite's setup and test discovery.",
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
  if (kind === "growth") return digest([path, kind]);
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
      if (existing.has(name)) continue;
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
  const lines = (body?: string) => (body ? body.split("\n").length - Number(body.endsWith("\n")) : 0);
  const added = lines(after) - lines(before);
  if (added > 100) edits.push({ kind: "growth", path, output: "+" + added + " lines" });
}

// Local declarations acknowledge a finding for human review. They have no
// authority in the line's protected-route and independent-approval decisions.
export function checkEvidence(
  changes: Change[],
  declarations: Declared[] = [],
  partial = false,
  protect: string[] = [],
) {
  const changed = changes.filter(({ before, after }) => before !== after);
  const results = evidenceBatch(changed, {
    protected: [
      "**/.oxlintrc*",
      "**/oxlint.config.*",
      "**/pnpm-workspace.yaml",
      "**/vitest.*.config.*",
      ...protect,
    ],
    snapshots: [],
  });
  const occurrences = new Map<string, number>();
  const findings = changed.flatMap((change) => {
    const { edits } = results.get(change.path)!;
    extra(change, edits);
    return edits.flatMap((edit) => {
      const { path, output, line, side } = edit;
      const kind = edit.testData ? "test-file-write" : edit.kind;
      requireThat(Object.hasOwn(instructions, kind), "unclassified-evidence");
      const key = editId(edit),
        occurrence = occurrences.get(key) ?? 0;
      // A protected path and a package.json script check can flag the same file edit.
      if (kind === "protected" && occurrence) return [];
      occurrences.set(key, occurrence + 1);
      const id = occurrence ? digest([key, occurrence]) : key;
      const reason = declarations.find((item) => item.edit === id)?.reason;
      const severity = Object.hasOwn(blocking, kind) ? ("blocking" as const) : ("info" as const);
      return {
        kind,
        path,
        output,
        line,
        side,
        id,
        signal: signalId(edit),
        movedFrom: testOrigin(edit),
        severity,
        declared: !!reason,
        reason,
        instruction: reason
          ? "Leave the declaration and its reason for human review."
          : instructions[kind]!,
      };
    });
  });
  // A per-file hook may share a declaration file with the entire branch.
  // Only the full comparison can reject IDs belonging to other paths.
  const ids = findings.map((f) => f.id);
  validateDeclarations(ids, partial ? declarations.filter((d) => ids.includes(d.edit)) : declarations);
  return {
    files: changed.map((c) => c.path),
    blocking: findings.filter((f) => f.severity === "blocking" && !f.declared).length,
    declared: findings.filter((f) => f.declared).length,
    findings,
  };
}
export type Report = ReturnType<typeof checkEvidence>;
export function explain(report: Report) {
  return report.findings
    .map((f) => {
      const location = f.path + (f.line ? ":" + f.line + (f.side === "before" ? " (base)" : "") : "");
      const state = f.declared ? "declared" : f.severity;
      const detail = f.output === "<file>" ? "" : " " + JSON.stringify(f.output);
      const why = f.reason ? " " + JSON.stringify(f.reason) : "";
      return "[" + state + "] " + location + " " + f.kind + detail + why + " — " + f.instruction;
    })
    .join("\n");
}
