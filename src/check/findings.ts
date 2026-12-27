import { digest } from "../core.js";
import { packageArea } from "../analysis/counts.js";
import type { Report } from "../evidence/check.js";

const actions = {
  "undeclared-import":
    "Declare the runtime dependency in the owning package or use an existing dependency.",
  "unused-file": "Check entry points, dynamic loading and external consumers before removing the file.",
  "unused-export": "Check for external consumers, then remove the export if it is internal.",
  "unused-dependency": "Check scripts and plugins before removing the package.",
  "unused-local": "Remove the unused binding or use the value.",
  "unused-parameter": "Check whether the caller expects this parameter to affect the result.",
  "duplicate-function":
    "Compare the two implementations and share the behavior if they should stay in sync.",
  "implementation-stub": "Implement the function or remove the placeholder.",
  "todo-stub": "Implement the missing behavior or document why the placeholder is intentional.",
  "thin-wrapper": "Check whether this forwarding function serves a public API or a compatibility boundary.",
  "narrative-comment": "Keep the reason for a decision and remove comments that only repeat the code.",
  "omitted-code": "Restore the omitted implementation or remove the misleading comment.",
  "promise-fallback":
    "Check whether a rejected request should be distinguishable from a valid empty result.",
  "redundant-condition": "Check the declared type and whether this is an intentional runtime boundary.",
  "unrecognized-tests":
    "Review the changes to this test file manually, then declare the finding with the reason.",
  "requirement-failed": "Confirm the requirement and fix the regression or revise the approved example.",
};
export type Rule = keyof typeof actions;
// These two advisory rules are already emitted by the evidence pass.
export const highlighted = new Set([...Object.keys(actions), "any", "silent-catch"]);
// Changed-line style suggestions have no independent snapshot comparison.
export const selectable = new Set(
  [...highlighted].filter((k) => k !== "thin-wrapper" && k !== "narrative-comment"),
);
export type Site = { path: string; line?: number; name?: string };
export type Issue = {
  kind: Rule;
  path: string;
  line?: number;
  output: string;
  reason: string;
  // Independent of line shifts. A copy is identified across the entire project.
  anchor?: string;
  related?: Site;
  manifest?: string;
  uncertain?: boolean;
};
type Engine = "source" | "typescript" | "knip" | "fallow" | "eslint" | "aislop" | "gaps";

export function keyOf(i: Issue, path = i.path) {
  return digest([
    i.kind,
    i.kind === "duplicate-function" ? "" : path,
    i.kind === "unused-file" ? path : (i.anchor ?? i.output),
  ]);
}

type Count = { introduced: number; inherited: number; resolved: number };
export function comparison(moves: Map<string, string>, listInherited = false) {
  const inherited: Issue[] = [];
  const counts = new Map<Rule, Count>();
  const added: (Issue & { engines: Engine[] })[] = [];
  const records = new Map<string, "inherited" | "resolved" | (typeof added)[number]>();
  function tally(kind: Rule) {
    const n = counts.get(kind) ?? { introduced: 0, inherited: 0, resolved: 0 };
    counts.set(kind, n);
    return n;
  }
  // A second occurrence counts even when the first was inherited. Source
  // runs first. Additional scanners can confirm its findings but cannot
  // cancel a blocker or turn an inherited issue into a new one.
  function compare(engine: Engine, before: Issue[], after: Issue[]) {
    const old = Map.groupBy(before, (f) => keyOf(f, moves.get(f.path) ?? f.path));
    const seen = new Map<string, number>();
    function record(key: string, f: Issue, outcome: keyof Count) {
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      const id = key + "-" + n;
      const existing = records.get(id);
      const count = tally(f.kind);
      if (existing) {
        if (existing === "resolved" && outcome !== "resolved") {
          count.resolved--;
          count.inherited++;
          records.set(id, "inherited");
          if (listInherited) inherited.push(f);
        } else if (typeof existing === "object" && outcome === "introduced") {
          existing.engines.push(engine);
        }
        return;
      }
      count[outcome]++;
      if (outcome === "introduced") {
        const item = { ...f, engines: [engine] };
        added.push(item);
        records.set(id, item);
      } else {
        records.set(id, outcome);
        if (listInherited && outcome === "inherited") inherited.push(f);
      }
    }
    for (const f of after) {
      const key = keyOf(f);
      const prior = old.get(key)?.pop();
      // A guarded load can become a mandatory dependency at the same site.
      // Treat the stronger requirement as new, but keep the reverse a pass.
      const required = f.kind === "undeclared-import" && prior?.uncertain && !f.uncertain;
      record(key, f, prior && !required ? "inherited" : "introduced");
    }
    for (const [key, rest] of old) for (const f of rest) record(key, f, "resolved");
  }
  return { added, counts, compare, inherited };
}

type Added = ReturnType<typeof comparison>["added"][number];
export function finding(issue: Added, blocking: boolean, occurrence: number) {
  const { kind, path, output, related, line, manifest, engines, uncertain, reason } = issue;
  const signal = keyOf(issue);
  const id = digest(["check", signal, path, line, output, related, manifest, occurrence]);
  const review = {
    confidence: uncertain ? ("contextual" as const) : ("direct" as const),
    reason:
      reason +
      (related
        ? (kind.startsWith("unused-") ? " Previous import at " : " See ") +
          related.path +
          (related.line ? ":" + related.line : "") +
          "."
        : ""),
  };
  const item: Report["findings"][number] = {
    kind,
    path,
    area: packageArea(path),
    output,
    line,
    side: "after",
    signal,
    id,
    review,
    movedFrom: undefined,
    declared: false,
    reason: undefined,
    severity: blocking ? "blocking" : "info",
    instruction: actions[kind],
  };
  return { ...item, engines, related, manifest };
}
