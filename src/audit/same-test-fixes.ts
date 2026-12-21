import ts from "typescript";
import { registered } from "../analysis/execution.js";
import { isTest, parseSource, syntaxKey, testFramework, testName, visit } from "../analysis/syntax.js";
import { digest, sha256 } from "../core.js";
import { history, landings } from "./history.js";
import { repairSubject } from "./outcome-links.js";

type Test = { line: number; syntax: string };
type Touch = {
  commit: string;
  time: number;
  ref: string;
  line: number;
  removed?: string;
};
export type SameTestFix = {
  commit: string;
  source: string;
  at: string;
  matches: { path: string; ref: string; line: number; laterRef: string; laterLine: number }[];
};

// Keep the suite boundaries, even when a literal title contains " > ".
// Names and bodies are only needed locally. Never include them in the lead.
function registrations(path: string, text: string | undefined) {
  const found = new Map<string, Test | null>();
  if (!text) return found;
  const file = parseSource(path, text);
  if ((file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length)
    return;
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const test = testName(node);
    if (!test || test.group || test.table || test.title === "<dynamic>" || !registered(node)) return;
    const names = [test.title];
    for (let p = node.parent; p; p = p.parent) {
      if (!ts.isCallExpression(p)) continue;
      const suite = testName(p);
      if (!suite) continue;
      if (!suite.group || suite.table || suite.title === "<dynamic>") return;
      names.unshift(suite.title);
    }
    const key = digest([testFramework(node) ?? "", names]);
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    found.set(key, found.has(key) ? null : { line, syntax: sha256(syntaxKey(node)) });
  });
  return found;
}

// Attribute each repair to at most the last edit of each individual test.
// Intervening edits outside the cohort must also break the chain.
export function sameTestFixes(
  repo: string,
  tip: string,
  from: number,
  to: number,
  horizon: number,
  mature: Set<string>,
) {
  const leads: SameTestFix[] = [];
  if (!mature.size) return leads;
  const { rows } = history(repo, tip, { from, to });
  // Only request blobs for test paths that a later repair also touched.
  const candidates = new Set<string>(),
    paths = new Set<string>();
  for (const row of rows) {
    if (repairSubject(row.subject))
      for (const { path } of row.files) if (candidates.has(path)) paths.add(path);
    if (mature.has(row.commit)) for (const { path } of row.files) if (isTest(path)) candidates.add(path);
  }
  if (!paths.size) return leads;
  for (const row of rows) row.files = row.files.filter((f) => paths.has(f.path));

  const pending = new Map<string, Map<string, Touch>>();
  let previous: string | undefined;
  for (const row of landings(repo, rows)) {
    const { commit, parent, committedAt } = row;
    const time = Date.parse(committedAt) / 1000;
    const target = mature.has(commit),
      repair = repairSubject(row.subject);
    // A timestamp filter can omit an intervening first-parent change.
    if (parent !== previous) pending.clear();
    previous = commit;
    for (const { path } of row.skipped) pending.delete(path);
    const pairs = new Map<string, SameTestFix>();
    for (const { path, before, after } of row.changes) {
      if (!target && !pending.has(path)) continue;
      const old = registrations(path, before),
        next = registrations(path, after);
      if (!old || !next) {
        pending.delete(path);
        continue;
      }
      const active = pending.get(path) ?? new Map<string, Touch>();
      for (const id of new Set([...old.keys(), ...next.keys()])) {
        const a = old.get(id),
          b = next.get(id);
        if (a === null || b === null) {
          active.delete(id);
          continue;
        }
        if (a?.syntax === b?.syntax) continue;
        const prior = active.get(id);
        if (
          repair &&
          b &&
          prior &&
          time > prior.time &&
          time - prior.time <= horizon &&
          // A reused name alone cannot tie a new test to a previous deletion.
          (prior.removed ? !a && prior.removed === b.syntax : a)
        ) {
          let pair = pairs.get(prior.commit);
          if (!pair) {
            pair = { commit: prior.commit, source: "git:" + commit, at: committedAt, matches: [] };
            pairs.set(prior.commit, pair);
          }
          pair.matches.push({
            path,
            ref: prior.ref,
            line: prior.line,
            laterRef: commit,
            laterLine: b.line,
          });
        }
        if (!target) active.delete(id);
        else if (b) active.set(id, { commit, time, ref: commit, line: b.line });
        else if (parent && a)
          active.set(id, { commit, time, ref: parent, line: a.line, removed: a.syntax });
      }
      if (active.size) pending.set(path, active);
      else pending.delete(path);
    }
    for (const pair of pairs.values()) leads.push(pair);
  }
  return leads;
}
