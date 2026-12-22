import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, toNamespacedPath } from "node:path";
import { test, type TestContext } from "node:test";
import { handleHook } from "../src/evidence-hook.js";
import { explain } from "../src/evidence/check.js";
import { logFindings, review } from "../src/evidence/log.js";
import { scan } from "../src/evidence/scan.js";
import { realPath, workingChanges } from "../src/evidence/worktree.js";
import { git, temporary } from "../src/source.js";

const subject = "unit test.test.ts";
const source = "it('private title', () => expect(total()).toBe(15))\n";
function fixture(t: TestContext) {
  const tmp = temporary("evidence");
  t.after(() => tmp.close());
  const repo = join(tmp.path, "sample");
  mkdirSync(repo);
  git(repo, ["init", "--quiet", "--separate-git-dir", join(tmp.path, "metadata")]);
  assert.ok(lstatSync(join(repo, ".git")).isFile());
  const put = (name: string, value: string) => writeFileSync(join(repo, name), value);
  put(".gitignore", "ignored.ts\nnode_modules\n");
  put(subject, source);
  put("lib.ts", "const prior = 1;\n");
  put("other.test.ts", "it('other', () => expect(load()).toBe('a'));\n");
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  return {
    repo,
    base,
    put,
    log: join(tmp.path, "findings.jsonl"),
    declarations: join(tmp.path, "reasons.json"),
  };
}

function cli(args: string[], code: number, line = false) {
  const cmd = line ? ["dist/src/cli.js", "evidence"] : ["dist/src/evidence-cli.js"];
  const r = spawnSync(process.execPath, [...cmd, ...args], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, code, r.stderr);
  return { data: JSON.parse(code === 2 ? r.stderr : r.stdout), message: r.stderr };
}

test("Git file, raw base, staged and unstaged writes, removals, untracked files and literal selection", (t) => {
  const { repo, base, put } = fixture(t);
  assert.deepEqual(workingChanges(repo, base).changes, []);
  put(subject, source.replace("15", "16"));
  git(repo, ["add", "--", subject]);
  put(subject, source.replace("it(", "it.skip("));
  put("ignored.ts", "// @ts-ignore");
  put("new[1].ts", "export const fresh = 1;");
  put("new1.ts", "// @ts-ignore\nnewCall();");
  put("lib.ts", "const prior = 1;\r\n");
  unlinkSync(join(repo, "other.test.ts"));
  assert.deepEqual(
    workingChanges(repo, base)
      .changes.map((c) => c.path)
      .sort(),
    ["new1.ts", "new[1].ts", "other.test.ts", subject].sort(),
  );
  const one = scan({ repo, base, file: [join(repo, subject)] });
  assert.equal(one.changes[0]?.before, source);
  assert.deepEqual(
    one.report.findings.map((f) => f.kind),
    ["disabled-test"],
  );
  assert.deepEqual(scan({ repo, base, file: ["new[1].ts"] }).report.files, ["new[1].ts"]);
  assert.deepEqual(scan({ repo, base, file: ["ignored.ts"] }).report.files, []);
  assert.throws(() => workingChanges(repo, base, ["../outside.ts"]));
  assert.throws(() => workingChanges(repo, base, [".git"]));
  assert.throws(() => workingChanges(repo, "--help"));
  assert.throws(() => workingChanges(repo, "unknown"));
});

test("scoped checks normalize absolute paths for protected and deleted files and enforce checkout boundaries", (t) => {
  const { repo, base, put } = fixture(t);
  // Use a Windows path spelling distinct from Git's even without 8.3 names.
  const alias = toNamespacedPath(repo);
  put("lib.ts", "const prior = 2;");
  unlinkSync(join(repo, subject));
  const file = [join(alias, "lib.ts"), join(alias, subject)];
  const { report } = scan({ repo: alias, base, file, protect: ["lib.ts"] });
  assert.deepEqual(report.files, ["lib.ts", subject]);
  assert.ok(report.findings.some((f) => f.kind === "protected" && f.path === "lib.ts"));
  assert.ok(report.findings.some((f) => f.kind === "test-deletion" && f.path === subject));
  assert.throws(() => scan({ repo: alias, base, file: [join(alias, "..", "other.ts")] }));
  assert.throws(() => scan({ repo: alias, base, log: join(alias, "log.jsonl") }), /outside-repo/);
});

test("CLI emits JSON, plain guidance, exit codes and a declaration a human can inspect", (t) => {
  const { repo, base, put, declarations } = fixture(t);
  put(subject, source.replace("total()", "true"));
  put("lib.ts", "export const prior = 1;");
  const args = ["--repo", repo, "--base", base];
  const result = cli([...args, "--file", subject, "--file", "lib.ts"], 1);
  const finding = result.data.findings.find((f: { kind: string }) => f.kind === "literal-assertion");
  assert.equal(finding.line, 1);
  assert.equal(result.data.blocking, 1);
  assert.ok(result.message.includes(finding.instruction));
  assert.equal(cli([...args, "--file", "lib.ts", "--json"], 0, true).message, "");
  const reason = "Testing a constant in a framework demonstration";
  writeFileSync(declarations, JSON.stringify([{ edit: finding.id, reason }]));
  const declared = cli([...args, "--declarations", declarations], 0);
  assert.equal(declared.data.declared, 1);
  assert.equal(declared.data.blocking, 0);
  assert.ok(declared.message.includes(reason));
  assert.equal(cli([...args, "--file", "lib.ts", "--declarations", declarations], 0).data.declared, 0);
  put(subject, source.replace("total()", "false"));
  assert.equal(cli([...args, "--declarations", declarations], 2).data.error, "invalid-declarations");
  assert.equal(cli(args.slice(0, 2), 2).data.error, "missing-repo-or-base");
});

test("repeatable --protect adds caller globs without replacing or duplicating built-in protections", (t) => {
  const { repo, base, put, declarations } = fixture(t);
  mkdirSync(join(repo, "prompts"));
  put("prompts/plan.md", "New prompt");
  put("pipeline.yml", "steps: []");
  put("other.md", "Notes");
  put("package.json", '{"scripts":{"test":"vitest"}}');
  put("AGENTS.md", "Updated instructions");
  put("pnpm-workspace.yaml", "packages: []");
  const args = ["--repo", repo, "--base", base, "--json"];
  const protect = ["**/{prompts,scenarios}/**", "pipeline.yml", "package.json"];
  const flags = protect.flatMap((glob) => ["--protect", glob]);
  const result = cli([...args, ...flags], 1, true);
  assert.equal(result.message, "");
  assert.equal(result.data.blocking, 5);
  assert.deepEqual(
    result.data.findings.map((f: { path: string; kind: string }) => [f.path, f.kind]),
    ["AGENTS.md", "package.json", "pipeline.yml", "pnpm-workspace.yaml", "prompts/plan.md"].map((path) => [
      path,
      "protected",
    ]),
  );
  const file = ["pipeline.yml"];
  assert.equal(scan({ repo, base, file }).report.blocking, 0);
  const edit = result.data.findings.find((f: { path: string }) => f.path === file[0]).id;
  writeFileSync(declarations, JSON.stringify([{ edit, reason: "Reviewed the workflow change." }]));
  const partial = scan({ repo, base, file, protect, declarations }).report;
  assert.equal(partial.declared, 1);
  assert.equal(partial.blocking, 0);
  assert.equal(cli([...args, "--protect", "  "], 2).data.error, "invalid-input");
});

test("an exact Git move reports once, still flags a changed test, and never reads an unrelated bad manifest", (t) => {
  const { repo, base, put } = fixture(t);
  renameSync(join(repo, subject), join(repo, "renamed.test.ts"));
  put("package.json", "{");
  const file = [subject, "renamed.test.ts"];
  const { report } = scan({ repo, base, file });
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["file-moved"],
  );
  assert.equal(report.blocking, 0);
  const scoped = scan({ repo, base, file: [subject] }).report;
  assert.equal(scoped.blocking, 0);
  assert.deepEqual(scoped.files, [subject]);
  assert.deepEqual(
    scoped.counts.files.map((f) => f.path),
    [subject],
  );
  put("renamed.test.ts", source.replace("total()", "true"));
  assert.ok(scan({ repo, base, file: [subject] }).report.blocking);
  assert.ok(scan({ repo, base, file }).report.blocking);
  assert.throws(() => scan({ repo, base }));
});

test("external log covers both severities, deduplicates retries and accepts one explicit verdict per finding", (t) => {
  const { repo, base, put, log } = fixture(t);
  put(subject, source.replace("total()", "true"));
  const { report, root } = scan({ repo, base, log });
  assert.equal(report.log?.recorded, 2);
  assert.equal(scan({ repo, base, log }).report.log?.recorded, 0);
  const text = readFileSync(log, "utf8");
  assert.ok(!text.includes("private title") && !text.includes("total()") && !text.includes(repo));
  const initial = review(log);
  assert.equal(initial.pending.length, 2);
  const id = initial.pending[0]!.id;
  assert.throws(() => review(log, { id, verdict: "maybe" }));
  assert.throws(() => review(log, { id: "f".repeat(64), verdict: "right" }));
  assert.equal(review(log, { id, verdict: "right", note: "Verified in the diff" }).right, 1);
  assert.throws(() => review(log, { id, verdict: "wrong" }));
  assert.equal(review(log, { id: initial.pending[1]!.id, verdict: "wrong" }).wrong, 1);
  assert.equal(review(log).pending.length, 0);
  const kinds = Object.values(review(log).byKind);
  assert.equal(
    kinds.reduce((n, f) => n + f.unspecified, 0),
    2,
  );
  assert.equal(
    kinds.reduce((n, f) => n + f.falseAlarms + f.fixed, 0),
    0,
  );
  assert.throws(() => logFindings(join(repo, "notes.jsonl"), root, base, report), /outside-repo/);
  assert.equal(scan({ repo, base, log, task: "another" }).report.log?.recorded, 2);
});

test("Claude file and finish events use the correct scope and cannot block in a loop", (t) => {
  const { repo, base, put } = fixture(t);
  put(subject, source.replace("it(", "it.only("));
  put("lib.ts", "export const prior = 1;");
  const env = { UNSLOP_BASE: base };
  const calls: string[][] = [];
  const execute = (root: string, step: { name: string; args: string[] }) => {
    assert.equal(root, realPath(repo));
    calls.push([step.name, ...step.args]);
    return step.name === "tsc" ? "type check failed" : undefined;
  };
  const file = (path: string) =>
    handleHook(
      {
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        cwd: repo,
        tool_input: { file_path: join(repo, path) },
      },
      env,
      execute,
    );
  assert.ok(JSON.stringify(file("lib.ts")).includes("new-export"));
  assert.ok(!JSON.stringify(file("lib.ts")).includes("disabled-test"));
  assert.ok(JSON.stringify(file(subject)).includes("disabled-test"));
  assert.equal(calls.length, 0);
  const stop = { hook_event_name: "Stop", cwd: repo };
  const result = handleHook(stop, env, execute);
  assert.match(JSON.stringify(result), /disabled-test/);
  assert.match(JSON.stringify(result), /type check failed/);
  assert.ok("decision" in result && result.decision === "block");
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["npm run lint", "tsc", "Vitest"],
  );
  assert.ok(calls[1]?.includes("--noEmit"));
  assert.deepEqual(calls[2]?.slice(-2), ["--changed", base]);
  const repeated = handleHook({ ...stop, stop_hook_active: true }, env, execute);
  assert.ok(!("decision" in repeated) && "systemMessage" in repeated);
  unlinkSync(join(repo, subject));
  handleHook(stop, env, execute);
  assert.ok(!calls.at(-1)!.includes("--changed"));
});

test("Codex patches and Copilot events check the named files and get each agent's reply format", (t) => {
  const { repo, base, put } = fixture(t);
  put(subject, source.replace("it(", "it.only("));
  put("lib.ts", "export const prior = 1;");
  put("fresh.ts", "export const fresh = 1;");
  unlinkSync(join(repo, "other.test.ts"));
  const env = { UNSLOP_BASE: base };
  const failing = () => "project check failed";
  const text = (reply: object) => JSON.stringify(reply);
  const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch", ""].join("\r\n");

  const codex = (command: string) =>
    handleHook(
      {
        hook_event_name: "PostToolUse",
        cwd: repo,
        permission_mode: "default",
        tool_name: "apply_patch",
        tool_input: { command },
        tool_response: "Success",
      },
      env,
      failing,
    );
  const one = codex(
    patch("*** Update File: lib.ts", "@@", "-const prior = 1;", "+export const prior = 1;"),
  );
  assert.ok("hookSpecificOutput" in one);
  assert.match(text(one), /lib\.ts:1 new-export/);
  assert.doesNotMatch(text(one), /fresh|test-deletion|disabled-test/);
  const several = codex(
    patch(
      "*** Add File: fresh.ts",
      "+export const fresh = 1;",
      "*** Delete File: other.test.ts",
      "*** Update File: old.test.ts",
      "*** Move to: " + subject,
      "@@",
    ),
  );
  assert.ok("decision" in several && several.decision === "block");
  for (const expected of [/fresh\.ts:1 new-export/, /test-deletion/, /disabled-test/])
    assert.match(text(several), expected);
  assert.doesNotMatch(text(several), /lib\.ts/);
  const codexStop = {
    hook_event_name: "Stop",
    cwd: repo,
    permission_mode: "default",
    stop_hook_active: true,
  };
  assert.ok("systemMessage" in handleHook(codexStop, env, failing));

  const result = { resultType: "success", textResultForLlm: "" };
  const copilot = (toolName: string, toolArgs: unknown) =>
    handleHook(
      { sessionId: "s", timestamp: 1, cwd: repo, toolName, toolArgs, toolResult: result },
      env,
      failing,
    );
  const edit = copilot(
    "edit",
    JSON.stringify({ path: join(repo, subject), old_str: "it(", new_str: "it.only(" }),
  );
  assert.deepEqual(Object.keys(edit), ["additionalContext"]);
  assert.match(text(edit), /disabled-test/);
  assert.doesNotMatch(text(edit), /new-export/);
  const patched = copilot("apply_patch", patch("*** Update File: lib.ts", "@@"));
  assert.match(text(patched), /lib\.ts:1 new-export/);
  assert.doesNotMatch(text(patched), /disabled-test/);
  const unrecognized = copilot("create", { target: "elsewhere" });
  for (const expected of [
    /lib\.ts:1 new-export/,
    /fresh\.ts:1 new-export/,
    /test-deletion/,
    /disabled-test/,
  ])
    assert.match(text(unrecognized), expected);
  const stop = { sessionId: "s", timestamp: 1, cwd: repo, transcriptPath: "t", stopReason: "end_turn" };
  const first = handleHook({ ...stop, stop_hook_active: false }, env, failing);
  assert.ok("decision" in first && first.decision === "block");
  assert.match(text(first), /project check failed/);
  assert.deepEqual(Object.keys(handleHook({ ...stop, stop_hook_active: true }, env, failing)), ["warning"]);

  const stamped = { session_id: "s", timestamp: "2026-12-18T00:00:00.000Z", cwd: repo };
  const aliased = handleHook(
    {
      ...stamped,
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { path: join(repo, "lib.ts") },
      tool_result: { result_type: "success", text_result_for_llm: "" },
    },
    env,
    failing,
  );
  assert.deepEqual(Object.keys(aliased), ["additionalContext"]);
  assert.match(text(aliased), /lib\.ts:1 new-export/);
  const ended = { ...stamped, hook_event_name: "Stop", stop_reason: "end_turn", stop_hook_active: true };
  assert.ok("warning" in handleHook(ended, env, failing));

  const shell = {
    hook_event_name: "PostToolUse",
    cwd: repo,
    tool_name: "Bash",
    tool_input: { command: "ls" },
  };
  const fallback = handleHook(shell, env, failing);
  assert.deepEqual(fallback, {
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: explain(scan({ repo, base }).report),
    },
  });
  assert.match(text(fallback), /disabled-test/);
  assert.match(text(fallback), /fresh\.ts:1 new-export/);
  for (const tool_name of [undefined, 1, "", " \t "])
    assert.throws(() => handleHook({ ...shell, tool_name }, env, failing));
  const before = { sessionId: "s", timestamp: 1, cwd: repo, toolName: "edit", toolArgs: {} };
  assert.throws(() => handleHook(before, env, failing));
  assert.throws(() =>
    handleHook({ sessionId: "s", timestamp: 1, cwd: repo, reason: "complete" }, env, failing),
  );
});

test("custom tools use the reported path and Stop still checks every change in evidence-only mode", (t) => {
  const { repo, base, put } = fixture(t);
  put("lib.ts", "const prior = 2;");
  put(subject, source.replace("it(", "it.skip("));
  const env = {
    UNSLOP_BASE: base,
    UNSLOP_PROTECT: JSON.stringify(["{lib,util}.ts"]),
    UNSLOP_SKIP_PROJECT_CHECKS: "1",
  };
  const calls: string[] = [];
  const execute = (_root: string, step: { name: string }) => {
    calls.push(step.name);
    return "missing project tool";
  };
  const edit = {
    hook_event_name: "PostToolUse",
    cwd: repo,
    tool_name: "factory.write.v2",
    tool_input: { path: "lib.ts" },
  };
  const reply = handleHook(edit, env, execute);
  assert.ok("decision" in reply && reply.decision === "block");
  assert.match(JSON.stringify(reply), /lib\.ts protected/);
  assert.doesNotMatch(JSON.stringify(reply), /disabled-test/);
  const stop = { hook_event_name: "Stop", cwd: repo };
  const result = handleHook(stop, env, execute);
  assert.ok("decision" in result && result.decision === "block");
  assert.match(JSON.stringify(result), /lib\.ts protected/);
  assert.match(JSON.stringify(result), /disabled-test/);
  assert.deepEqual(calls, []);
  const checked = handleHook(stop, { ...env, UNSLOP_SKIP_PROJECT_CHECKS: "0" }, execute);
  assert.deepEqual(calls, ["npm run lint", "tsc", "Vitest"]);
  assert.match(JSON.stringify(checked), /missing project tool/);
});

test("a tool call scopes its check to a file it names, present or deleted, and any other path names none", (t) => {
  const { repo, base, put } = fixture(t);
  mkdirSync(join(repo, "node_modules", "real"), { recursive: true });
  put("node_modules/real/index.ts", "export {};");
  symlinkSync(join(repo, "node_modules", "real"), join(repo, "node_modules", "linked"), "junction");
  put("../outside.ts", "export {};");
  const search = (path: string, cwd = repo) =>
    handleHook(
      { hook_event_name: "PostToolUse", cwd, tool_name: "Grep", tool_input: { pattern: "x", path } },
      { UNSLOP_BASE: base },
      () => assert.fail("project checks"),
    );
  const unusable = [
    "node_modules",
    ".",
    repo,
    ".git",
    ".git/config",
    "../outside.ts",
    join(repo, "..", "outside.ts"),
    "node_modules/linked",
    "node_modules/linked/index.ts",
  ];
  for (const path of unusable) assert.deepEqual(search(path), {}, path);
  put(subject, source.replace("it(", "it.skip("));
  unlinkSync(join(repo, "other.test.ts"));
  // With blockers in the tree, a path that names no file gets them as context.
  const every = explain(scan({ repo, base }).report);
  assert.match(every, /test-deletion[^]*disabled-test/);
  for (const path of unusable)
    assert.deepEqual(
      search(path),
      { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: every } },
      path,
    );
  // Use a Windows path spelling distinct from Git's even without 8.3 names.
  const alias = toNamespacedPath(repo);
  for (const file of [join(alias, subject), join(alias, "other.test.ts")])
    assert.deepEqual(search(file, alias), {
      decision: "block",
      reason: explain(scan({ repo: alias, base, file: [file] }).report),
    });
});

test("a patch that also names a path the scoped check refuses gets every change, unless a named file blocks", (t) => {
  const { repo, put } = fixture(t);
  mkdirSync(join(repo, "packages", "shared"), { recursive: true });
  put("packages/shared/util.test.ts", source);
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  mkdirSync(join(repo, "node_modules"));
  symlinkSync(join(repo, "packages", "shared"), join(repo, "node_modules", "shared"), "junction");
  // The edit reaches a tracked test through a link, which a scoped check refuses.
  const linked = "node_modules/shared/util.test.ts";
  put(linked, source.replace("it(", "it.skip("));
  put("lib.ts", "export const prior = 1;\n");
  const post = (...files: string[]) =>
    handleHook(
      {
        hook_event_name: "PostToolUse",
        cwd: repo,
        tool_name: "apply_patch",
        tool_input: {
          command:
            "*** Begin Patch\n" +
            files.map((file) => "*** Update File: " + file + "\n@@\n").join("") +
            "*** End Patch\n",
        },
      },
      { UNSLOP_BASE: base },
      () => assert.fail("project checks"),
    );
  const context = (file?: string[]) => ({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: explain(scan({ repo, base, file }).report),
    },
  });
  assert.match(JSON.stringify(context()), /packages\/shared\/util\.test\.ts:1 disabled-test/);
  assert.doesNotMatch(JSON.stringify(context(["lib.ts"])), /disabled-test/);
  assert.deepEqual(post("lib.ts"), context(["lib.ts"]));
  for (const files of [["lib.ts", linked], [linked, "lib.ts"], [linked]])
    assert.deepEqual(post(...files), context(), files.join());
  put(subject, source.replace("it(", "it.skip("));
  const blocked = post(subject, linked);
  assert.deepEqual(blocked, {
    decision: "block",
    reason: explain(scan({ repo, base, file: [subject] }).report),
  });
  assert.doesNotMatch(JSON.stringify(blocked), /packages/);
  // A link that no ignore rule hides fails the wider check. The named file's findings stand.
  symlinkSync(join(repo, "packages", "shared"), join(repo, "linked"), "junction");
  const named = explain(scan({ repo, base, file: ["lib.ts"] }).report);
  assert.match(named, /lib\.ts:1 new-export/);
  assert.deepEqual(post("lib.ts", "linked/util.test.ts"), {
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext:
        named +
        "\nUnslop could not check the changes. Verify the working tree, base and inputs. unsafe-worktree-link",
    },
  });
});

test("a named oversized file blocks the hook on its own and alongside another edit", (t) => {
  const { repo, base, put } = fixture(t);
  put("large.txt", "");
  truncateSync(join(repo, "large.txt"), 16_777_217);
  put("lib.ts", "const prior = 2;\n");
  const post = (tool_name: string, tool_input: object) =>
    handleHook({ hook_event_name: "PostToolUse", cwd: repo, tool_name, tool_input }, { UNSLOP_BASE: base });
  const command =
    "*** Begin Patch\n*** Add File: large.txt\n+text\n*** Update File: lib.ts\n@@\n*** End Patch";
  assert.deepEqual(post("Edit", { file_path: "lib.ts" }), {});
  for (const reply of [post("Write", { file_path: "large.txt" }), post("apply_patch", { command })]) {
    assert.ok("decision" in reply && reply.decision === "block");
    assert.match(reply.reason, /could not check.*unsupported-worktree-file/);
  }
});

test("a call that names no file gets every change as context and cannot block, even if the check fails", (t) => {
  const { repo, base, put } = fixture(t);
  put(subject, source.replace("it(", "it.skip("));
  const post = (tool_name: string, tool_input?: unknown, UNSLOP_BASE = base) =>
    handleHook({ hook_event_name: "PostToolUse", cwd: repo, tool_name, tool_input }, { UNSLOP_BASE }, () =>
      assert.fail("project checks"),
    );
  const context = (additionalContext: string) => ({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext },
  });
  const reason = explain(scan({ repo, base }).report);
  assert.match(reason, /disabled-test/);
  const edit = { file_path: join(repo, subject) };
  assert.deepEqual(post("Edit", edit), { decision: "block", reason });
  const unnamed: [string, unknown][] = [
    ["Bash", { command: "ls" }],
    ["Read", undefined],
    ["mcp__search__query", { query: "x" }],
    ["Grep", { pattern: "x", path: "." }],
  ];
  for (const [tool, input] of unnamed) {
    assert.deepEqual(post(tool, input), context(reason), tool);
    const failed = post(tool, input, "unknown");
    assert.deepEqual(Object.keys(failed), ["hookSpecificOutput"], tool);
    assert.match(JSON.stringify(failed), /could not check/);
  }
  const scoped = post("Edit", edit, "unknown");
  assert.ok("decision" in scoped && scoped.decision === "block");
  assert.match(JSON.stringify(scoped), /could not check/);
  const finish = handleHook({ hook_event_name: "Stop", cwd: repo }, { UNSLOP_BASE: base }, () => undefined);
  assert.deepEqual(finish, { decision: "block", reason });
});

test("only a patch payload supplies file headers, so a header quoted in shell text cannot narrow the check", (t) => {
  const { repo, base, put } = fixture(t);
  put(subject, source.replace("it(", "it.skip("));
  const send = (tool_name: string, tool_input: unknown) =>
    handleHook(
      { hook_event_name: "PostToolUse", cwd: repo, tool_name, tool_input },
      { UNSLOP_BASE: base },
      () => assert.fail("project checks"),
    );
  const post = (tool_name: string, command: string) => send(tool_name, { command });
  const sed = "sed -i 's/it(/it.skip(/' '" + subject + "'";
  const quoted = post("Bash", "cat > notes.txt <<'EOF'\n*** Update File: docs/readme.md\nEOF\n" + sed);
  assert.match(JSON.stringify(quoted), /disabled-test/);
  assert.deepEqual(quoted, post("Bash", sed));
  const patch = "*** Begin Patch\n*** Update File: lib.ts\n@@\n*** End Patch\n";
  assert.deepEqual(post("apply_patch", patch), {});
  assert.deepEqual(post("apply_patch", "\n  " + patch), {});
  // The patch can also be the whole input, as it is or as JSON text.
  for (const input of [patch, JSON.stringify(patch), JSON.stringify({ input: patch })])
    assert.deepEqual(send("apply_patch", input), {}, input);
});

test("invalid hook protection settings fail visibly before running project checks", (t) => {
  const { repo, base, put } = fixture(t);
  put("lib.ts", "const prior = 2;");
  for (const UNSLOP_PROTECT of ["", "[", '"lib.ts"', "[42]"]) {
    const reply = handleHook(
      { hook_event_name: "Stop", cwd: repo },
      { UNSLOP_BASE: base, UNSLOP_PROTECT },
      () => assert.fail("invalid hook settings"),
    );
    assert.ok("decision" in reply && reply.decision === "block");
    assert.match(JSON.stringify(reply), /UNSLOP_PROTECT/);
  }
});

test("the hook process prints one JSON reply, or a Copilot warning on stderr with exit code 2", (t) => {
  const { repo, base, put } = fixture(t);
  put("lib.ts", "export const prior = 1;");
  // Hook settings in the developer's own shell must not reach the spawned hook.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^UNSLOP_/i.test(name)),
  );
  const hook = (input: unknown, UNSLOP_BASE = base) =>
    spawnSync(process.execPath, ["dist/src/evidence-hook.js"], {
      input: JSON.stringify(input),
      encoding: "utf8",
      windowsHide: true,
      env: { ...inherited, UNSLOP_BASE },
    });
  const codex = hook({
    hook_event_name: "PostToolUse",
    cwd: repo,
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Update File: lib.ts\n@@\n*** End Patch\n" },
  });
  assert.equal(codex.status, 0, codex.stderr);
  assert.match(JSON.parse(codex.stdout).hookSpecificOutput.additionalContext, /lib\.ts:1 new-export/);
  const copilot = hook(
    { timestamp: 1, cwd: repo, stopReason: "end_turn", stop_hook_active: true },
    "unknown",
  );
  assert.equal(copilot.status, 2);
  assert.equal(copilot.stdout, "");
  assert.match(copilot.stderr, /could not check/);
  const shell = hook({ hook_event_name: "PostToolUse", cwd: repo, tool_name: "Bash" });
  assert.equal(shell.status, 0, shell.stderr);
  assert.match(JSON.parse(shell.stdout).hookSpecificOutput.additionalContext, /lib\.ts:1 new-export/);
  const malformed = hook({ hook_event_name: "PostToolUse", cwd: repo, tool_name: " " });
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /Invalid hook input/);
});

test("LCOV intersects only changed source lines, unions runs and never changes the gate", (t) => {
  const { repo, base, put, log } = fixture(t);
  put("lib.ts", "const prior = 1;\nconst fee = 2;\nconst total = fee + prior;\n");
  put("new.ts", "const flag = false;\n");
  put(subject, source.replace("it(", "it.skip("));
  writeFileSync(
    log,
    [
      "TN:unit",
      "SF:./lib.ts",
      "DA:1,22",
      "DA:2,0",
      "DA:3,0",
      "end_of_record",
      "SF:" + join(repo, "lib.ts"),
      "DA:2,1,checksum",
      "end_of_record",
      "SF:new.ts",
      "DA:1,0",
      "end_of_record",
      "SF:" + subject,
      "DA:1,1000",
      "end_of_record",
    ].join("\r\n"),
  );
  const args = ["--repo", repo, "--base", base, "--coverage", log];
  const { data, message } = cli(args, 1, true);
  const { patchCoverage: result, ...unchanged } = data;
  assert.equal(result.status, "measured");
  assert.equal(result.format, "lcov");
  assert.equal(result.covered, 1);
  assert.equal(result.executable, 3);
  assert.equal(result.percent, 33.33);
  assert.deepEqual(
    result.files.map((f: { path: string; uncovered: number[] }) => [f.path, f.uncovered]),
    [
      ["lib.ts", [3]],
      ["new.ts", [1]],
    ],
  );
  assert.match(message, /lib\.ts.*uncovered lines 3/);
  const baseline = cli(["--repo", repo, "--base", base, "--json"], 1).data;
  assert.deepEqual(unchanged, baseline);
  const scoped = cli([...args, "--file", "lib.ts", "--json"], 0);
  assert.equal(scoped.message, "");
  assert.equal(scoped.data.patchCoverage.percent, 50);
  assert.equal(scoped.data.blocking, 0);
  assert.ok(!("patchCoverage" in scan({ repo, base }).report));
});

test("Cobertura reads class lines under the declared source root and ignores aggregate and method hits", (t) => {
  const { repo, base, put, log } = fixture(t);
  mkdirSync(join(repo, "src"));
  put("src/tax&fee.ts", "export const fee=5;\nexport const tax=2;\n");
  const xml =
    '<?xml version="1.0"?>\n<!DOCTYPE coverage SYSTEM "http://example.invalid/coverage.dtd">\n' +
    '<coverage line-rate="0.99"><sources><source>src</source></sources><packages><package><classes>' +
    '<class filename="tax&amp;fee.ts"><methods><method><lines><line hits="999" number="1"/></lines></method></methods>' +
    '<lines><line hits="0" number="1"/><line number="2" hits="0"/></lines></class>' +
    "</classes></package></packages></coverage>";
  writeFileSync(log, xml);
  const result = cli(["--repo", repo, "--base", base, "--coverage", log], 0);
  assert.equal(result.data.patchCoverage.format, "cobertura");
  assert.equal(result.data.patchCoverage.percent, 0);
  assert.deepEqual(result.data.patchCoverage.files[0].uncovered, [1, 2]);
  assert.match(result.message, /0\/2/);
  for (const invalid of [
    xml.slice(0, -20),
    xml.replace('hits="0"', 'hits="NaN"'),
    xml.replace("<source>src</source>", "<source>src</source><source>other</source>"),
    xml.replace(
      'SYSTEM "http://example.invalid/coverage.dtd"',
      '[<!ENTITY private SYSTEM "file:///private">]',
    ),
  ]) {
    writeFileSync(log, invalid);
    const coverage = scan({ repo, base, coverage: log }).report.patchCoverage!;
    assert.equal(coverage.status, "unknown");
    assert.equal(coverage.percent, null);
  }
});

test("missing, stale, malformed and partial reports cannot imply zero or complete patch coverage", (t) => {
  const { repo, base, put, log } = fixture(t);
  put("lib.ts", "const prior = 2;\n");
  const opts = { repo, base, coverage: log };
  const measure = () => scan(opts).report.patchCoverage!;
  const valid = "SF:lib.ts\nDA:1,10\nend_of_record\n";
  assert.equal(measure().status, "unknown");
  for (const invalid of [
    "{}",
    valid.replace("lib.ts", "../lib.ts"),
    valid.replace("lib.ts", "other/lib.ts"),
    valid.replace("1,10", "2,10"),
    valid.replace("1,10", "1,-1"),
    valid.replace("end_of_record", ""),
  ]) {
    writeFileSync(log, invalid);
    assert.equal(measure().percent, null, invalid);
  }
  writeFileSync(log, valid);
  utimesSync(log, 1, 1);
  assert.match(measure().reason!, /predates/);
  put("missing.ts", "export const extra = 1;");
  writeFileSync(log, valid);
  const partial = measure();
  assert.equal(partial.status, "partial");
  assert.equal(partial.percent, null);
  assert.equal(partial.files[1]?.path, "missing.ts");
  assert.match(partial.files[1]!.reason!, /No line records/);
});

const mutant = (line: number, status = "Survived", name = "ArithmeticOperator") => ({
  id: status + "-" + line,
  mutatorName: name,
  replacement: "PRIVATE REPLACEMENT",
  location: { start: { line, column: 1 }, end: { line, column: 3 } },
  status,
});
const mutations = (mutants: unknown[], path = "lib.ts", source?: string) =>
  JSON.stringify({
    files: { [path]: { source, mutants } },
    testFiles: { "private.test.ts": { tests: [{ id: "0", name: "PRIVATE TEST" }] } },
  });

test("Stryker reports distinguish surviving mutations on covered changed lines from off-patch noise", (t) => {
  const { repo, base, put, log, declarations } = fixture(t);
  const text = "const prior = 1;\nconst price=175;\nconst fee=5;\n";
  put("lib.ts", text);
  writeFileSync(declarations, "SF:lib.ts\nDA:2,1\nDA:3,1\nend_of_record\n");
  writeFileSync(log, mutations([mutant(1), mutant(2), mutant(3, "Killed")], join(repo, "lib.ts"), text));
  const args = ["--repo", repo, "--base", base, "--coverage", declarations, "--mutation", log];
  const { data, message } = cli(args, 0, true);
  assert.equal(data.patchCoverage.percent, 100);
  assert.equal(data.patchMutation.percent, 50);
  assert.equal(data.patchMutation.status, "measured");
  assert.equal(data.patchMutation.counts.survived, 1);
  assert.equal(data.patchMutation.counts.killed, 1);
  assert.deepEqual(data.patchMutation.files[0].survivingLines, [2]);
  assert.equal(data.blocking, 0);
  assert.match(message, /lib\.ts.*surviving mutations on lines 2/);
  assert.doesNotMatch(JSON.stringify(data) + message, /PRIVATE/);
  assert.equal(cli([...args, "--json"], 0).message, "");
  assert.ok(!("patchMutation" in scan({ repo, base }).report));
  assert.match(
    cli(["--repo", repo, "--base", base, "--mutation-revision", base], 2).message,
    /revision-needs-mutation/,
  );
});

test("Stryker uses the worker denominator, excludes ignored or invalid cases and refuses partial scores", (t) => {
  const { repo, base, put, log } = fixture(t);
  put("lib.ts", "const prior = 2;\n");
  const statuses = [
    "Killed",
    "Survived",
    "NoCoverage",
    "Timeout",
    "Ignored",
    "CompileError",
    "RuntimeError",
  ];
  const items = statuses.map((s) => mutant(1, s, s + "Operator"));
  const read = () => scan({ repo, base, mutation: log }).report.patchMutation!;
  writeFileSync(log, mutations(items));
  const normal = read();
  assert.equal(normal.denominator, 4);
  assert.equal(normal.percent, 25);
  assert.deepEqual(normal.counts, {
    killed: 1,
    survived: 1,
    uncovered: 1,
    timedOut: 1,
    ignored: 1,
    invalid: 2,
    pending: 0,
  });
  writeFileSync(log, mutations([...items, mutant(1, "Pending")]));
  assert.equal(read().percent, null);
  put("other.ts", "export const tax=2;");
  writeFileSync(log, mutations(items));
  const partial = read();
  assert.equal(partial.status, "partial");
  assert.equal(partial.percent, null);
  assert.equal(scan({ repo, base, mutation: log, file: ["lib.ts"] }).report.patchMutation?.percent, 25);
});

test("missing, duplicate, stale, unmeasured and unsafe mutation reports cannot claim a score", (t) => {
  const { repo, base, put, log } = fixture(t);
  put("lib.ts", "const prior = 1;\nconst price=50;\n");
  const read = () => scan({ repo, base, mutation: log }).report.patchMutation!;
  assert.equal(read().status, "unknown");
  const crossing = mutant(1);
  crossing.location.end = { line: 2, column: 1 };
  for (const invalid of [
    "{",
    "{}",
    mutations([]),
    mutations([crossing]),
    mutations([mutant(42)]),
    mutations([mutant(2, "Ignored")]),
    mutations([mutant(2, "nonsense")]),
    mutations([mutant(2), mutant(2)]),
    mutations([mutant(2)], "../lib.ts"),
    mutations([mutant(2)], "other/lib.ts"),
    mutations([mutant(2)], "lib.ts", "private stale text"),
  ]) {
    writeFileSync(log, invalid);
    const result = read();
    assert.equal(result.status, "unknown", invalid);
    assert.equal(result.percent, null);
  }
  crossing.location.end.column = 2;
  writeFileSync(log, mutations([crossing]));
  assert.deepEqual(read().files[0]!.survivingLines, [2]);
  utimesSync(log, 1, 1);
  assert.match(read().reason!, /predates/);
});

test("pinned coverage requires the current revision and unchanged sources including tests", (t) => {
  const { repo, base, put, log } = fixture(t);
  put("lib.ts", "const prior = 2;\n");
  git(repo, ["add", "--all"]);
  git(repo, ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-qm", "change"]);
  const head = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  const mutation = join(log + "-mutants.json");
  writeFileSync(mutation, mutations([mutant(1)]));
  const pinned = (revision: string) =>
    scan({ repo, base, mutation, mutationRevision: revision }).report.patchMutation!;
  assert.equal(pinned(head).percent, 0);
  assert.match(pinned(base).reason!, /revision/);
  writeFileSync(log, "SF:lib.ts\nDA:1,1\nend_of_record");
  const args = ["--repo", repo, "--base", base, "--coverage", log, "--coverage-revision"];
  assert.equal(cli([...args, head], 0).data.patchCoverage.percent, 100);
  assert.equal(cli([...args, base], 0).data.patchCoverage.status, "unknown");
  put("new.test.ts", "test('new',()=>expect(sum()).toBe(1))");
  assert.equal(
    scan({ repo, base, coverage: log, coverageRevision: head, file: ["lib.ts"] }).report.patchCoverage
      ?.status,
    "unknown",
  );
  assert.match(
    cli(["--repo", repo, "--base", base, "--coverage-revision", head], 2).message,
    /revision-needs-coverage/,
  );
});
