import ts from "typescript";
import type { Change } from "../analysis/evidence.js";
import { enabledRegistration } from "../analysis/execution.js";
import { parseSource, testName, testScope, visit } from "../analysis/syntax.js";
import type { AuditFinding } from "./report.js";

export type LossGroup = { deletion: string; assertions: string[] };
type Candidate = { deletion: AuditFinding; assertions: AuditFinding[] };

// A single deletion finding can still be one of two identically named tests.
// Count registrations in the introducing parent, including unchanged siblings.
export function lossCandidates(changes: Change[], findings: AuditFinding[]) {
  const candidates: Candidate[] = [];
  const files = Map.groupBy(
    findings.filter(
      (f) =>
        f.severity === "blocking" &&
        f.side === "before" &&
        (f.kind === "test-deletion" || f.kind === "assertion-removed") &&
        f.output &&
        !/<(?:dynamic|unknown|file)>/.test(f.output),
    ),
    (f) => f.path,
  );
  if (!files.size) return candidates;
  for (const { path, before } of changes) {
    const items = files.get(path);
    if (!before || !items?.some((f) => f.kind === "test-deletion")) continue;
    const byTitle = Map.groupBy(items, (f) => f.output);
    const file = parseSource(path, before);
    if ((file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length)
      continue;
    const unique = new Map<string, ts.CallExpression | undefined>();
    visit(file, (node) => {
      if (!ts.isCallExpression(node) || !testName(node)) return;
      const title = testScope(node);
      if (byTitle.has(title)) unique.set(title, unique.has(title) ? undefined : node);
    });
    for (const [title, node] of unique) {
      if (!node || !enabledRegistration(node)) continue;
      const test = testName(node)!;
      if (test.group || test.table) continue;
      const group = byTitle.get(title)!;
      const deletions = group.filter((f) => f.kind === "test-deletion");
      const assertions = group.filter((f) => f.kind === "assertion-removed");
      if (deletions.length !== 1 || !assertions.length) continue;
      const deletion = deletions[0]!;
      if (deletion.line === file.getLineAndCharacterOfPosition(node.getStart()).line + 1)
        candidates.push({ deletion, assertions });
    }
  }
  return candidates;
}

// Later landings can resolve or interrupt individual signals independently.
// Only serialize links to findings that are still open in this same commit.
export function openLossGroups(candidates: Candidate[]): { lossGroups?: LossGroup[] } {
  const lossGroups: LossGroup[] = [];
  for (const { deletion, assertions } of candidates) {
    if (deletion.status !== "outstanding") continue;
    const ids = assertions.filter((f) => f.status === "outstanding").map((f) => f.id);
    if (ids.length) lossGroups.push({ deletion: deletion.id, assertions: ids });
  }
  return lossGroups.length ? { lossGroups } : {};
}
