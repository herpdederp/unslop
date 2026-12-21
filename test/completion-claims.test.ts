import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { handleHook } from "../src/evidence-hook.js";
import {
  completionClaims,
  observedCommand,
  claimSummary,
  verifyCompletion,
} from "../src/evidence/completion-claims.js";
import { git, temporary } from "../src/source.js";

function fixture(t: TestContext) {
  const tmp = temporary("claims");
  t.after(() => tmp.close());
  const cwd = join(tmp.path, "checkout");
  mkdirSync(cwd);
  git(cwd, ["init", "--quiet"]);
  const put = (n: number) => writeFileSync(join(cwd, "private.ts"), "const price=" + n + ";");
  put(10);
  git(cwd, ["add", "-A"]);
  const base = git(cwd, ["write-tree"]).toString().trim();
  const log = join(tmp.path, "claims.jsonl");
  const env = { UNSLOP_CLAIMS_LOG: log, UNSLOP_BASE: base, UNSLOP_SKIP_PROJECT_CHECKS: "1" };
  const input = { cwd, session_id: "session-PRIVATE" };
  const stop = {
    ...input,
    hook_event_name: "Stop",
    last_assistant_message: "All tests passed. PRIVATE explanation.",
  };
  const run = {
    ...input,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    tool_response: { exit_code: 0, stdout: "PRIVATE output" },
  };
  return { cwd, base, put, log, env, run, stop };
}

test("positive completion claims exclude negations, requests, examples and unrelated statements", () => {
  for (const [message, want] of [
    [
      "All 42 tests passed. Type-check succeeded. Lint is clean. Build passed.",
      ["tests", "types", "lint", "build"],
    ],
    ["`npm test`, `npm run lint` and `npm run build` all passed.", ["tests", "lint", "build"]],
    ["Tests failed but lint passed.", ["lint"]],
    ["✅ tests\n- Typecheck OK", ["tests", "types"]],
    ["The build didn't pass. Tests were not run. Lint failed.", []],
    ["If tests pass, the build should pass. Did lint pass?", []],
    ["> tests passed\n\n```txt\nbuild passed\n```\nLint skipped", []],
    ["I changed the tests. The patch applies cleanly.", []],
    ["Focused tests passed.", []],
    ["I still need to make tests pass. Verify that lint passes. The build hasn't passed.", []],
    ["Clean build artifacts and rerun the tests.", []],
    ["Only the first test suite passed? The build wasn’t successful.", []],
  ] as const)
    assert.deepEqual([...completionClaims(message)], want, message);
});

test("only a recognized command with an explicit successful result supports a full check", () => {
  for (const [cmd, check] of [
    ["npm test", "tests"],
    ["pnpm run build", "build"],
    ["npm run lint", "lint"],
    ["npx tsc --noEmit", "types"],
    ["npx vitest run", "tests"],
    ["yarn typecheck", "types"],
    ["node --test", "tests"],
  ] as const)
    assert.deepEqual(observedCommand("Bash", { command: cmd }, { exitCode: 0 }, "."), {
      check,
      status: "passed",
    });
  for (const command of [
    "npm test -- foo.test.ts",
    "npm run test:unit",
    "pnpm lint:staged",
    "npm test || true",
    "npm test && echo pass",
    "vitest run --project unit",
    "npm run build --workspace one",
  ]) {
    assert.equal(
      observedCommand("exec_command", { cmd: command }, { exit_code: 0 }, ".")?.status,
      "limited",
    );
  }
  assert.equal(observedCommand("Bash", { command: "echo npm test" }, { exit_code: 0 }, "."), undefined);
  assert.equal(observedCommand("Read", { command: "npm test" }, { exit_code: 0 }, "."), undefined);
  for (const response of [
    undefined,
    "Tests passed",
    '{"exit_code":0}',
    { stdout: "exit_code: 0" },
    { interrupted: true, exitCode: 0 },
    { status: "cancelled", exitCode: 0 },
    { success: true, exitCode: "1" },
    { session_id: 1, exit_code: 0 },
  ])
    assert.equal(observedCommand("Bash", { command: "npm test" }, response, ".")?.status, "unknown");
});

// Gatekeep claim-tests-unverified and claim-checks-unverified. A green run
// is evidence only for that checkout and that session.
test("a later edit invalidates a passing command, and rerunning restores evidence", (t) => {
  const { log, put, env, run, stop } = fixture(t);
  assert.deepEqual(handleHook(stop, { ...env, UNSLOP_CLAIMS_LOG: undefined }), {});
  assert.ok(!existsSync(log));
  const missing = handleHook(stop, env);
  assert.ok("systemMessage" in missing);
  assert.match(missing.systemMessage!, /claim-unverified.*no matching run/);
  handleHook(run, env);
  assert.deepEqual(handleHook(stop, env), {});
  put(50);
  assert.match(JSON.stringify(handleHook(stop, env)), /checkout changed/);
  handleHook(run, env);
  assert.deepEqual(handleHook(stop, env), {});
  assert.match(JSON.stringify(handleHook({ ...stop, session_id: "other" }, env)), /no matching run/);
  handleHook({ ...run, tool_response: { exit_code: 1 } }, env);
  assert.match(JSON.stringify(handleHook(stop, env)), /last observed run failed/);
  handleHook({ ...run, tool_input: { command: "npm test -- private.test.ts" } }, env);
  assert.match(JSON.stringify(handleHook(stop, env)), /scoped/);
  const data = spawnSync(process.execPath, ["dist/src/evidence-cli.js", "claims", "--log", log], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(data.status, 0, data.stderr);
  assert.deepEqual(JSON.parse(data.stdout), {
    runs: 4,
    claims: 7,
    byStatus: { missing: 2, passed: 2, stale: 1, failed: 1, limited: 1 },
    unverified: { tests: 5 },
  });
  assert.doesNotMatch(readFileSync(log, "utf8"), /PRIVATE|private\.ts|npm|checkout|explanation|price/);
});

test("claims from different checks and workspaces cannot lend each other a passing result", (t) => {
  const { base, log, cwd } = fixture(t);
  const verify = (root: string, s: string | undefined, command?: string) =>
    verifyCompletion(
      log,
      root,
      s,
      base,
      [],
      command ? observedCommand("Bash", { command }, { exitCode: 0 }, cwd) : undefined,
      command ? undefined : "Tests, build, lint and type checks passed",
    );
  verify(cwd, "abc", "npm run lint");
  assert.equal(verify(cwd, "abc").length, 3);
  assert.equal(verify(cwd, "def").length, 4);
  assert.equal(verify(cwd, undefined).length, 4);
  const other = join(cwd, "nested");
  mkdirSync(other);
  assert.equal(verify(other, "abc").length, 4);
  assert.equal(claimSummary(log).byStatus.passed, 1);
});

test("observation mode stays silent, failed tools supersede success and unsafe logs cannot block", (t) => {
  const { env, cwd, log, run, stop } = fixture(t);
  const observe = { ...env, UNSLOP_OBSERVE_LOG: log + ".stops" };
  assert.deepEqual(handleHook(run, observe), {});
  assert.deepEqual(handleHook({ ...run, hook_event_name: "PostToolUseFailure" }, observe), {});
  assert.deepEqual(handleHook(stop, observe), {});
  assert.deepEqual(claimSummary(log).byStatus, { failed: 1 });
  const unsafe = join(cwd, "log.jsonl");
  const result = handleHook(stop, { ...env, UNSLOP_CLAIMS_LOG: unsafe });
  assert.ok("systemMessage" in result);
  assert.match(result.systemMessage!, /keep-log-outside-repo/);
  assert.equal(existsSync(unsafe), false);
  assert.deepEqual(handleHook({ ...stop, stop_hook_active: true }, env), {});
});
