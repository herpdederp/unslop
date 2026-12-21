import ts from "typescript";
import { z } from "zod";
import { enabledRegistration, registered } from "../analysis/execution.js";
import { isTest, parseSource, syntaxKey, testName, testScope, visit } from "../analysis/syntax.js";
import { parameterTable } from "../analysis/rstest.js";
import type { Change } from "../analysis/evidence.js";
import { claims } from "./pr-prose.js";

export type TestClaim = { pr: number; uncertain?: string };
type Pull = { number: number; mergedAt: string; title?: unknown; body?: unknown; lastEditedAt?: unknown };
const positive =
  /\b(?:add(?:ed|s)?|wrote|introduce[ds]?)\s+(?:(?:an?|the|new|additional|more|some|several|two|three|four|\d+|unit|integration|regression|e2e|end-to-end|automated|smoke|component|negative|positive|boundary)\s+){0,5}tests?\b(?!\s+(?:coverage|infrastructure|script|runner|tooling|helpers?|config|fixtures?|utility|support|suite)\b)|\btests?\s+(?:(?:has|have)\s+been\s+|(?:were|was)\s+)?added\b/i;

// Reduce untrusted prose to a claim and its provenance before it reaches
// attribution or a report. An unticked template is not an assertion.
export function testClaim(pr: Pull): TestClaim | undefined {
  const title = typeof pr.title === "string" && pr.title.length <= 1024 ? pr.title : "";
  const body = typeof pr.body === "string" && pr.body.length <= 262144 ? pr.body : "";
  for (const text of claims({ title, body })) {
    if (
      /\[\s*\]|~~|\b(?:will|should|plan(?:ning)?|need(?:s)?|todo|to do|please|must|later|intend|propose|consider|can|cannot|how to|pending|requires?|going to)\b/i.test(
        text,
      ) ||
      !positive.test(text)
    )
      continue;
    const edited = z.iso.datetime({ offset: true }).nullable().safeParse(pr.lastEditedAt);
    if (!edited.success || !title || (!body && pr.body !== null && pr.body !== ""))
      return { pr: pr.number, uncertain: "The PR export lacks complete text or edit history." };
    if (edited.data && Date.parse(edited.data) > Date.parse(pr.mergedAt))
      return { pr: pr.number, uncertain: "The PR was edited after merge." };
    return { pr: pr.number };
  }
  return;
}
type Registration = { id: string; body: string; enabled: boolean; uncertain: boolean };
function inventory(path: string, text?: string) {
  const result: Registration[] = [];
  if (!text || !isTest(path)) return result;
  const file = parseSource(path, text);
  visit(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const test = testName(node);
    if (!test || test.group) return;
    const scope = testScope(node);
    const table = parameterTable(node);
    const body = node.arguments
      .slice(1)
      .find((n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isIdentifier(n));
    result.push({
      id: path + " > " + scope,
      body: syntaxKey(body ?? node),
      enabled: enabledRegistration(node) && table?.rows !== 0,
      uncertain:
        !test.disabled &&
        (!registered(node) || scope.includes("<dynamic>") || table?.rows === null || !body),
    });
  });
  return result;
}

export type ClaimResult = {
  pr: number;
  commit: string;
  status: "supported" | "discrepancy" | "unknown";
  added: number | null;
  reason: string;
};
export function checkTestClaim(
  commit: string,
  claim: TestClaim,
  changes: Change[],
  partial: boolean,
  findings: { kind: string; path: string; output: string }[],
): ClaimResult {
  const result = { commit, pr: claim.pr };
  const unknown = (reason: string): ClaimResult => ({ ...result, status: "unknown", added: null, reason });
  if (claim.uncertain) return unknown(claim.uncertain);
  if (partial) return unknown("Incomplete source coverage prevents a reliable comparison.");
  const prior = new Set(changes.flatMap((c) => inventory(c.path, c.before)));
  const current = new Set(changes.flatMap((c) => inventory(c.path, c.after)));
  // Keep the original multiplicity. Pairing the old registration first
  // must not turn a duplicate of that same title into an unambiguous one.
  const names = Map.groupBy(current, (row) => row.id);
  // Match old names first, then identical callbacks across retitles and
  // moves. Consume each once so a second registration can be genuine.
  for (const key of ["id", "body"] as const) {
    const available = Map.groupBy(prior, (r) => r[key]);
    for (const row of current) {
      const match = available.get(row[key])?.pop();
      if (match) {
        prior.delete(match);
        current.delete(row);
      }
    }
  }
  let added = 0,
    uncertain = false;
  for (const row of current) {
    if (row.uncertain || names.get(row.id)!.length > 1) {
      uncertain = true;
      continue;
    }
    if (!row.enabled) continue;
    if (
      findings.some(
        (f) =>
          (f.kind === "test-renamed" || f.kind === "test-moved") &&
          row.id === f.path + " > " + f.output.split(" → ").at(-1),
      )
    )
      continue;
    added++;
  }
  if (uncertain) return unknown("Test identity or registration is ambiguous or depends on runtime values.");
  if (added)
    return {
      ...result,
      status: "supported",
      added,
      reason: "The diff adds enabled test registrations. Execution was not verified.",
    };
  if (changes.some((c) => !isTest(c.path) && /(?:^|[._/-])(?:specs?|tests?)(?:[._/-]|$)/i.test(c.path)))
    return unknown("The diff includes potential tests outside the supported test file conventions.");
  return {
    ...result,
    status: "discrepancy",
    added,
    reason: "The PR claims new tests. No new enabled test registration was found in the diff.",
  };
}
export function summarizeClaims(items: ClaimResult[]) {
  if (!items.length) return;
  return {
    supported: items.filter((i) => i.status === "supported").length,
    discrepancies: items.filter((i) => i.status === "discrepancy").length,
    unknown: items.filter((i) => i.status === "unknown").length,
    items,
  };
}
