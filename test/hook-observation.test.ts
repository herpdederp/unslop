import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { handleHook } from "../src/evidence-hook.js";
import { review } from "../src/evidence/log.js";
import { git, temporary } from "../src/source.js";

function fixture(t: TestContext) {
  const temp = temporary("observe");
  t.after(() => temp.close());
  const cwd = join(temp.path, "sample");
  mkdirSync(cwd);
  git(cwd, ["init", "--quiet"]);
  const put = (body: string) => writeFileSync(join(cwd, "private.test.ts"), body);
  const source = "test('private title',()=>{expect(a).toEqual(7); expect(b).toEqual(8);});";
  put(source);
  git(cwd, ["add", "--all"]);
  const base = git(cwd, ["write-tree"]).toString().trim();
  const log = join(temp.path, "stops.jsonl");
  const stop = { hook_event_name: "Stop", cwd };
  const env = { UNSLOP_BASE: base, UNSLOP_OBSERVE_LOG: log, UNSLOP_SKIP_PROJECT_CHECKS: "1" };
  const read = () => {
    const r = spawnSync(process.execPath, ["dist/src/evidence-cli.js", "observations", "--log", log], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { cwd, source, put, stop, env, log, read };
}

// Three stops in two sessions, including repeated findings on a single stop.
test("opt-in hook observation counts clean stops and counts each blocker once per stop", (t) => {
  const { cwd, source, put, stop, env, log, read } = fixture(t);
  const first = { ...stop, session_id: "session-PRIVATE-one" };
  assert.deepEqual(handleHook(first, env), {});
  put(source.replaceAll(/toEqual\(\d\)/g, "toBeTruthy()"));
  assert.deepEqual(
    handleHook(
      {
        cwd,
        hook_event_name: "PostToolUse",
        tool_name: "Edit",
        tool_input: { file_path: "private.test.ts" },
      },
      env,
    ),
    {},
  );
  assert.deepEqual(handleHook(first, env), {});
  assert.deepEqual(
    handleHook({ cwd, sessionId: "session-PRIVATE-two", timestamp: 1, stopReason: "end_turn" }, env),
    {},
  );
  const report = read();
  assert.equal(report.completed, 3);
  assert.equal(report.sessions, 2);
  assert.equal(report.wouldBlock, 2);
  assert.equal(report.interruptionRate, 2 / 3);
  assert.deepEqual(report.rules, { "matcher-widened": 2 });
  assert.equal(report.incomplete, 0);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 3);
  assert.doesNotMatch(
    readFileSync(log, "utf8"),
    /session-PRIVATE|private\.test|private title|toBeTruthy|sample/,
  );
  assert.equal(review(log).pending.length, 0);
  assert.ok("decision" in handleHook(first, { ...env, UNSLOP_OBSERVE_LOG: undefined }));
});

test("failed scans, malformed tests and loop guards cannot inflate completed observations", (t) => {
  const { put, source, stop, env, read } = fixture(t);
  assert.deepEqual(handleHook(stop, { ...env, UNSLOP_BASE: "does-not-exist" }), {});
  put(source + "\n// trigger project checks");
  const interrupted = () => ({ interrupted: "Interrupted project tool" });
  const project = { ...env, UNSLOP_SKIP_PROJECT_CHECKS: "0" };
  assert.deepEqual(handleHook(stop, project, interrupted), {});
  assert.ok("decision" in handleHook(stop, { ...project, UNSLOP_OBSERVE_LOG: undefined }, interrupted));
  put("test('broken',()=>{");
  assert.deepEqual(handleHook(stop, env), {});
  assert.deepEqual(handleHook({ ...stop, stop_hook_active: true }, env), {});
  const stats = read();
  assert.equal(stats.incomplete, 3);
  assert.equal(stats.completed, 0);
  assert.equal(stats.interruptionRate, null);
  assert.equal(stats.guarded, 1);
  assert.equal(stats.sessions, 0);
});

test("project failures and declared findings are separate, and observation files stay outside Git", (t) => {
  const { cwd, put, source, env, log, stop, read } = fixture(t);
  put(source.replace("toEqual(7)", "toBeTruthy()"));
  const bad = join(cwd, "oops.jsonl");
  const unsafe = handleHook(stop, { ...env, UNSLOP_OBSERVE_LOG: bad });
  assert.ok(!("decision" in unsafe));
  assert.match(JSON.stringify(unsafe), /keep-log-outside-repo/);
  assert.equal(existsSync(bad), false);
  const report = spawnSync(
    process.execPath,
    ["dist/src/evidence-cli.js", "--repo", cwd, "--base", env.UNSLOP_BASE, "--json"],
    { encoding: "utf8", windowsHide: true },
  );
  const reasons = log + ".reasons";
  writeFileSync(
    reasons,
    JSON.stringify([{ edit: JSON.parse(report.stdout).findings[0].id, reason: "Intentional change" }]),
  );
  const observe = { ...env, UNSLOP_DECLARATIONS: reasons, UNSLOP_LOG: log };
  assert.deepEqual(handleHook(stop, observe), {});
  assert.deepEqual(
    handleHook(stop, { ...observe, UNSLOP_SKIP_PROJECT_CHECKS: "0" }, (_root, step) =>
      step.name === "Vitest" ? "Private failure details" : undefined,
    ),
    {},
  );
  const stats = read();
  assert.equal(stats.wouldBlock, 1);
  assert.equal(stats.interruptionRate, 0.5);
  assert.equal(stats.sessions, 0);
  assert.equal(stats.withoutSession, 2);
  assert.deepEqual(stats.rules, { "project-tests": 1 });
  assert.equal(review(log).pending.length, 1);
  assert.doesNotMatch(readFileSync(log, "utf8"), /Private failure|Intentional change/);
});
