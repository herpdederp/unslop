import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { digest, hash, requireThat } from "../core.js";
import type { Change } from "../analysis/evidence.js";
import { logPath } from "./log.js";

const check = z.enum(["tests", "lint", "types", "build"]);
type Check = z.infer<typeof check>;
const result = z.enum(["passed", "failed", "unknown", "limited", "empty", "uncounted"]);
const entry = z.strictObject({
  event: z.enum(["check", "claim"]),
  session: hash.optional(),
  tree: hash,
  check,
  status: z.enum([...result.options, "missing", "stale"]),
  passedTests: z.int().nonnegative().optional(),
  exitCode: z.int().optional(),
});
type Entry = z.infer<typeof entry>;
const reason = {
  failed: "the last observed run failed",
  empty: "the command succeeded but no tests passed (empty or entirely skipped run)",
  uncounted: "the command succeeded without a reliable test count",
  unknown: "no successful exit status was recorded",
  limited: "the command was scoped or had unverified arguments",
  missing: "no matching run was recorded for this session",
  stale: "the checkout changed after the last observed run",
};

function object(input: unknown): Record<string, unknown> {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return {};
    }
  }
  return input && typeof input === "object" ? { ...input } : {};
}
function exitCode(r: Record<string, unknown>) {
  return (
    r.exit_code ??
    r.exitCode ??
    r.returncode ??
    (typeof r.metadata === "object" ? object(r.metadata).exit_code : undefined)
  );
}
function outcome(response: unknown): z.infer<typeof result> {
  // Tool input may be JSON-encoded. A string result, however, can be
  // arbitrary program output, even a JSON object containing an exit code.
  if (!response || typeof response !== "object") return "unknown";
  const r = object(response);
  if (
    r.interrupted ||
    r.timed_out ||
    r.timedOut ||
    r.backgroundTaskId ||
    r.session_id != null ||
    r.status === "cancelled" ||
    r.status === "interrupted" ||
    r.status === "running"
  )
    return "unknown";
  if (
    r.is_error ||
    r.isError ||
    r.success === false ||
    r.status === "error" ||
    r.status === "failed" ||
    r.resultType === "failure"
  )
    return "failed";
  const code = exitCode(r);
  if (typeof code === "number") return code === 0 ? "passed" : "failed";
  if (code !== undefined) return "unknown";
  if (r.success === true || r.resultType === "success") return "passed";
  // In particular, never interpret arbitrary stdout as a successful exit.
  return "unknown";
}

// A successful exit and actual test execution are independent observations.
// Accept a complete summary only, never a lone "passed" line or a command
// echoed by the shell. Only the count enters the private ledger.
function passedTests(response: unknown) {
  const r = object(response);
  if (
    r.truncated ||
    r.output_truncated ||
    r.isTruncated ||
    r.wasInterrupted ||
    (r.numFailedTestSuites !== undefined && r.numFailedTestSuites !== 0) ||
    (Array.isArray(r.unhandledErrors) && r.unhandledErrors.length)
  )
    return;
  const counts = (total: unknown, passed: unknown, failed: unknown, skipped: unknown, todo: unknown) => {
    if (
      ![total, passed, failed, skipped, todo].every(
        (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
      )
    )
      return;
    if (failed !== 0 || total !== Number(passed) + Number(skipped) + Number(todo)) return;
    return Number(passed);
  };
  if ("numTotalTests" in r || "numPassedTests" in r || "numFailedTests" in r)
    return counts(
      r.numTotalTests,
      r.numPassedTests,
      r.numFailedTests,
      r.numPendingTests ?? 0,
      r.numTodoTests ?? 0,
    );
  const text = [r.stdout, r.stderr, r.output].filter((s): s is string => typeof s === "string").join("\n");
  if (!text || text.length > 2_000_000) return;
  const lines = text
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((s) => s.trim());
  const headers = lines.filter((s) =>
    /^(?:[ℹ#] tests \d+|Tests:?\s+\d+ (?:passed|skipped|todo|failed|total)\b)/.test(s),
  );
  if (
    headers.length !== 1 ||
    headers[0]!.length > 512 ||
    lines.some(
      (s) =>
        /^No (?:test (?:files|suites)|tests) found/i.test(s) ||
        (/^(?:Test Files|Test Suites:|Errors)\s/i.test(s) &&
          (s.length > 512 || /\b[1-9]\d* (?:failed|errors?)\b/i.test(s))),
    )
  )
    return;
  const header = headers[0]!;
  if (/^[ℹ#]/.test(header)) {
    // Node's spec and TAP reporters both emit one row per counter.
    const summary = new Map<string, number>();
    for (const line of lines) {
      const m = /^[ℹ#] (tests|pass|fail|skipped|cancelled|todo) (\d+)$/.exec(line);
      if (!m) continue;
      if (summary.has(m[1]!)) return;
      summary.set(m[1]!, Number(m[2]));
    }
    if (summary.get("cancelled") !== 0) return;
    return counts(
      summary.get("tests"),
      summary.get("pass"),
      summary.get("fail"),
      summary.get("skipped"),
      summary.get("todo"),
    );
  }
  // Jest and Vitest put totals on the Tests line. Suite/file counts alone
  // do not show that a single test body ran.
  const vitest = /^Tests\s+(.+?)\s+\((\d+)\)$/.exec(header);
  const jest = /^Tests:\s+(.+?),\s*(\d+) total$/.exec(header);
  const report = vitest ?? jest;
  if (!report) return;
  const summary = new Map<string, number>();
  for (const part of report[1]!.split(vitest ? /\s*\|\s*/ : /,\s*/)) {
    const m = /^(\d+) (passed|skipped|todo|failed)$/.exec(part);
    if (!m || summary.has(m[2]!)) return;
    summary.set(m[2]!, Number(m[1]));
  }
  return counts(
    Number(report[2]),
    summary.get("passed") ?? 0,
    summary.get("failed") ?? 0,
    summary.get("skipped") ?? 0,
    summary.get("todo") ?? 0,
  );
}

// Accept single, identifiable commands. A tool can succeed after swallowing
// a failure, printing a command, changing directories or testing one file.
export function observedCommand(
  tool: string,
  input: unknown,
  response: unknown,
  cwd: string,
): { check: Check; status: z.infer<typeof result>; passedTests?: number; exitCode?: number } | undefined {
  if (!/^(bash|shell|shell_command|exec_command|powershell|terminal)$/i.test(tool)) return;
  const args = object(input);
  const command = args.command ?? args.cmd;
  if (typeof command !== "string" || !command || command.length > 4096) return;
  const normalized = command
    .trim()
    .replace(/[ \t]+/g, " ")
    .replace(/^(npm|pnpm|npx|yarn)\.cmd /i, "$1 ")
    .replace(/^(?:npx (?:--no-install )?|pnpm exec |npm exec -- |\.\/node_modules\/\.bin\/)/, "");
  const match =
    /^(?:(?:npm|yarn|pnpm|bun) (?:run(?:-script)? )?(test|t|lint|typecheck|type-check|check:types|build)|(?:vitest run|jest|node --test)|(eslint \.)|(tsc --noEmit))(?=[:\s&;|]|$)/.exec(
      normalized,
    );
  if (!match) return;
  const name = match[1];
  const check: Check =
    name === "build"
      ? "build"
      : name === "lint" || match[2]
        ? "lint"
        : match[3] || name?.includes("type")
          ? "types"
          : "tests";
  const dir = args.workdir ?? args.cwd;
  const limited =
    normalized !== match[0] ||
    args.run_in_background ||
    (dir !== undefined && (typeof dir !== "string" || resolve(cwd, dir) !== resolve(cwd)));
  const status: z.infer<typeof result> = limited ? "limited" : outcome(response);
  const code = response && typeof response === "object" ? exitCode(object(response)) : undefined;
  const commandResult = {
    check,
    ...(typeof code === "number" && Number.isSafeInteger(code) && { exitCode: code }),
  };
  if (check === "tests" && status === "passed") {
    const count = passedTests(response);
    if (count === undefined) return { ...commandResult, status: "uncounted" as const };
    return {
      ...commandResult,
      status: count ? ("passed" as const) : ("empty" as const),
      passedTests: count,
    };
  }
  return { ...commandResult, status };
}

// Only definite positive statements are claims. Keep code, quotes, questions,
// plans and negative reports out of the matching text.
export function completionClaims(message: unknown) {
  const found = new Set<Check>();
  if (typeof message !== "string") return found;
  const labels: Record<Check, RegExp> = {
    tests: /\b(?:tests?|test suite|vitest|jest)\b/i,
    lint: /\b(?:lint(?:ing)?|eslint)\b/i,
    types: /\b(?:types|type[ -]?checks?|type[ -]?checking|tsc)\b/i,
    build: /\bbuild\b/i,
  };
  let fence = "";
  for (const line of message.split(/\r?\n/)) {
    const marker = line.trimStart().match(/^(```|~~~)/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (fence === marker) fence = "";
      continue;
    }
    if (fence || /^\s*>/.test(line)) continue;
    for (const sentence of line.replace(/[*_`]/g, "").split(/(?:[.!;]\s+|\s+(?:but|however)\s+)/i)) {
      if (
        /[?"“”]|n['’]t\b|\b(?:not|no|never|cannot|if|would|will|should|might|may|could|expect|before|previously|skipped|except|without|ensure|verify|until|whether|must|once|when|make|making|needs?|trying|want)\b/i.test(
          sentence,
        )
      )
        continue;
      const positive = /\b(?:passed|passes|pass|succeeded|successful(?:ly)?|clean|green|ok)\b|✅/gi;
      let start = 0;
      for (const token of sentence.matchAll(positive)) {
        const preceding = sentence.slice(start, token.index);
        start = token.index + token[0].length;
        const leading = /^\s*[-•:]?\s*$/.test(preceding);
        if (leading && !/^(?:passed|pass|ok|✅)$/i.test(token[0])) continue;
        const phrase = leading ? sentence.slice(start) : preceding;
        if (/\b(?:fail(?:ed|ure|ures|ing)?|error|errors|partial|subset|focused|targeted)\b/i.test(phrase))
          continue;
        for (const kind of check.options) if (labels[kind].test(phrase)) found.add(kind);
      }
    }
  }
  return found;
}

function ledger(file: string, root?: string) {
  const path = logPath(file, root);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireThat(!stat || stat.size < 16 * 1024 * 1024, "claim-log-too-large");
  const text = stat ? readFileSync(path, "utf8") : "";
  requireThat(!text || text.endsWith("\n"), "incomplete-log");
  const rows = text
    .split("\n")
    .filter(Boolean)
    .map((line) => entry.parse(JSON.parse(line)));
  const append = (row: Entry) =>
    appendFileSync(path, JSON.stringify(entry.parse(row)) + "\n", { mode: 0o600 });
  return { rows, append };
}

export function verifyCompletion(
  file: string,
  root: string,
  sessionId: string | undefined,
  base: string,
  changes: Change[],
  command: ReturnType<typeof observedCommand>,
  message: unknown,
) {
  const claims = completionClaims(message);
  if (!command && !claims.size) return [];
  const { rows, append } = ledger(file, root);
  const session = sessionId ? digest([root, sessionId]) : undefined;
  const tree = digest([base, changes.map((c) => [c.path, c.after ?? null])]);
  if (command && session) append({ event: "check", session, tree, ...command });
  const warnings: string[] = [];
  for (const kind of claims) {
    const last =
      session && rows.findLast((r) => r.event === "check" && r.session === session && r.check === kind);
    // Older ledgers contain successful shell exits without runner counts.
    const status = !last
      ? "missing"
      : last.tree !== tree
        ? "stale"
        : kind === "tests" && last.status === "passed" && !last.passedTests
          ? "uncounted"
          : last.status;
    append({ event: "claim", session, tree, check: kind, status });
    if (status !== "passed")
      warnings.push(
        "[claim-unverified] " +
          kind +
          " — " +
          reason[status] +
          ". Run the full check again or qualify the claim.",
      );
  }
  return warnings;
}

export function claimSummary(file: string) {
  const { rows } = ledger(file);
  const claims = rows.filter((r) => r.event === "claim");
  const count = (values: string[]) =>
    Object.fromEntries([...Map.groupBy(values, (x) => x)].map(([k, v]) => [k, v.length]));
  return {
    runs: rows.length - claims.length,
    claims: claims.length,
    byStatus: count(claims.map((r) => r.status)),
    unverified: count(claims.filter((r) => r.status !== "passed").map((r) => r.check)),
  };
}
