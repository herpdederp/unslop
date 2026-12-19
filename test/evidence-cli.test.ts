import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { handleHook } from "../src/evidence-hook.js";
import { logFindings, review } from "../src/evidence/log.js";
import { scan } from "../src/evidence/scan.js";
import { workingChanges } from "../src/evidence/worktree.js";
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
  assert.ok(scan({ repo, base, file: [subject] }).report.blocking);
  put("renamed.test.ts", source.replace("total()", "true"));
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
    assert.equal(relative(root, repo), "");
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
