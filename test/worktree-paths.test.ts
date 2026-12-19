import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { handleHook } from "../src/evidence-hook.js";
import { logFindings, review } from "../src/evidence/log.js";
import { scan } from "../src/evidence/scan.js";
import { selectable } from "../src/evidence/worktree.js";
import { git, temporary } from "../src/source.js";

// Letter case and short 8.3 names depend on the volume. Probe the temporary
// directory once and skip what it cannot show.
const probe = temporary("paths");
mkdirSync(join(probe.path, "sample-checkout"));
const folds = existsSync(join(probe.path, "SAMPLE-CHECKOUT")),
  short = existsSync(join(probe.path, "SAMPLE~1"));
probe.close();

const sum = "it('adds', () => expect(total()).toBe(15));\n";
function fixture(t: TestContext) {
  const tmp = temporary("paths");
  t.after(() => tmp.close());
  // Git reports the long spelling of the checkout, which tmpdir() need not use.
  const home = realpathSync.native(tmp.path),
    repo = join(home, "sample-checkout");
  mkdirSync(join(repo, "src", "integration"), { recursive: true });
  mkdirSync(join(repo, "pipeline"));
  git(repo, ["init", "--quiet"]);
  const put = (name: string, value: string) => writeFileSync(join(repo, name), value);
  put("lib.ts", "const prior = 1;\n");
  put("src/sum.test.ts", sum);
  put("src/gone.test.ts", sum);
  put("src/integration/deep.test.ts", sum);
  put("pipeline/steps.yml", "steps: []\n");
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  return { home, repo, base, put };
}

function cli(args: string[], code: number, node: string[] = []) {
  const r = spawnSync(process.execPath, [...node, "dist/src/evidence-cli.js", ...args, "--json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(r.status, code, r.stderr);
  return JSON.parse(code === 2 ? r.stderr : r.stdout);
}

function edit(cwd: string, file_path: string, base: string) {
  const event = { hook_event_name: "PostToolUse", cwd, tool_name: "Write", tool_input: { file_path } };
  return JSON.stringify(handleHook(event, { UNSLOP_BASE: base }));
}

test("the checkout, a named file and the log still resolve where the native realpath call fails", (t) => {
  const { home, repo, base, put } = fixture(t);
  put("lib.ts", "export const prior = 1;\n");
  const file = [join(repo, "lib.ts")],
    log = join(home, "findings.jsonl");
  const expected = scan({ repo, base, file }),
    reply = edit(repo, file[0]!, base);
  assert.deepEqual(expected.report.files, ["lib.ts"]);
  // ImDisk RAM disks and some network shares answer the native call this way.
  const fail = () => {
    throw Object.assign(new Error("EISDIR: illegal operation on a directory"), { code: "EISDIR" });
  };
  t.mock.method(realpathSync, "native", fail);
  const { root, report } = scan({ repo, base, file, log });
  assert.equal(root, expected.root);
  assert.deepEqual(report.findings, expected.report.findings);
  assert.equal(report.log?.recorded, report.findings.length);
  assert.equal(review(log).pending.length, report.findings.length);
  // The fallback leaves short names intact. The checkout can be an ancestor
  // of the log directory even when their absolute spellings differ.
  for (const dir of short ? [repo, join(home, "SAMPLE~1")] : [repo]) {
    const inside = join(dir, "src", "findings.jsonl");
    assert.throws(() => logFindings(inside, root, base, report), /keep-log-outside-repo/);
    assert.equal(existsSync(inside), false);
  }
  assert.deepEqual(selectable(repo, file), file);
  assert.equal(edit(repo, file[0]!, base), reply);
  // The command runs in a child process, so load the same failure there first.
  const stub = 'import { realpathSync } from "node:fs";\nrealpathSync.native = ' + String(fail) + ";";
  const node = ["--import", "data:text/javascript," + encodeURIComponent(stub)];
  const code = report.blocking ? 1 : 0;
  assert.deepEqual(cli(["--repo", repo, "--base", base, "--file", "lib.ts"], code, node).files, ["lib.ts"]);
});

test(
  "on a checkout that ignores letter case, a file named in another case selects the path Git knows",
  { skip: !folds && "the temporary directory keeps letter case apart" },
  (t) => {
    const { repo, base, put } = fixture(t);
    put("src/sum.test.ts", sum.replace("it(", "it.skip("));
    put("src/new.test.ts", sum.replace("it(", "it.only("));
    put("pipeline/steps.yml", "steps: [deploy]\n");
    put("new[1].ts", "export const fresh = 1;\n");
    put("new1.ts", "export const other = 1;\n");
    unlinkSync(join(repo, "src/gone.test.ts"));
    const report = (file: string, protect?: string[]) => scan({ repo, base, file: [file], protect }).report;
    // A changed tracked file, an untracked file, a deleted tracked file and a
    // protected directory. Each must report what the exact name reports.
    const cases: [named: string, known: string, protect?: string[]][] = [
      ["src/Sum.test.ts", "src/sum.test.ts"],
      ["SRC/NEW.TEST.TS", "src/new.test.ts"],
      ["Src/Gone.test.ts", "src/gone.test.ts"],
      ["PIPELINE/steps.yml", "pipeline/steps.yml", ["pipeline/**"]],
    ];
    for (const [named, known, protect] of cases) {
      const other = report(named, protect);
      assert.deepEqual(other.files, [known]);
      assert.ok(other.blocking);
      assert.deepEqual(other, report(known, protect));
    }
    // Folding case must not turn the name into a glob.
    assert.deepEqual(report("NEW[1].ts").files, ["new[1].ts"]);
    const args = ["--repo", repo, "--base", base];
    assert.deepEqual(cli([...args, "--file", "src/Sum.test.ts"], 1).files, ["src/sum.test.ts"]);
    assert.ok(cli([...args, "--protect", "pipeline/**", "--file", "PIPELINE/steps.yml"], 1).blocking);
    const reply = edit(repo, join(repo, "SRC", "SUM.TEST.TS"), base);
    assert.match(reply, /"decision":"block"/);
    assert.equal(reply, edit(repo, join(repo, "src", "sum.test.ts"), base));
    const other = [join(repo, "SRC", "SUM.TEST.TS"), "Src/Gone.test.ts"];
    assert.deepEqual(selectable(repo, other), other);
    assert.throws(() => report("SRC"), /unsupported-worktree-file/);
    rmSync(join(repo, "pipeline"), { recursive: true });
    assert.throws(() => report("PIPELINE"), /expected-file-not-directory/);
  },
);

test("another letter case selects a deleted file only where Git ignores case", (t) => {
  const { repo, base } = fixture(t);
  unlinkSync(join(repo, "src/gone.test.ts"));
  const files = (file: string) => scan({ repo, base, file: [file] }).report.files;
  git(repo, ["config", "core.ignorecase", "false"]);
  assert.deepEqual(files("SRC/Gone.test.ts"), []);
  assert.deepEqual(files("src/gone.test.ts"), ["src/gone.test.ts"]);
  git(repo, ["config", "core.ignorecase", "true"]);
  assert.deepEqual(files("SRC/Gone.test.ts"), ["src/gone.test.ts"]);
});

test("a case-only move reads the destination once in scoped and whole-tree checks", (t) => {
  const { repo, base, put } = fixture(t);
  const from = "src/sum.test.ts",
    to = "src/Sum.test.ts";
  git(repo, ["mv", "-f", from, to]);
  git(repo, ["config", "core.ignorecase", "true"]);
  const moved = scan({ repo, base, file: [to] }).report;
  assert.deepEqual(
    moved.findings.map((f) => f.kind),
    ["file-moved"],
  );
  const skipped = sum.replace("it(", "it.skip(");
  put(to, skipped);
  for (const file of [[to], [from], undefined]) {
    const { changes, report } = scan({ repo, base, file });
    assert.deepEqual(changes, [
      { path: to, before: undefined, after: skipped },
      { path: from, before: sum, after: undefined },
    ]);
    assert.equal(report.counts.before.tests, 1);
    assert.equal(report.counts.after.tests, 1);
    assert.equal(report.blocking, 1);
    assert.equal(report.counts.assertions.removed, 0);
    assert.deepEqual(
      report.findings.filter((f) => f.kind === "disabled-test").map((f) => f.path),
      [to],
    );
  }
  const protectedMove = scan({ repo, base, file: [to], protect: [from] }).report;
  assert.ok(protectedMove.findings.some((f) => f.kind === "protected" && f.path === from));
  put(to, "it('adds', () => {});\n");
  const weakened = scan({ repo, base, file: [to] }).report;
  assert.ok(weakened.findings.some((f) => f.kind === "assertion-removed" && f.path === from));
  put(to, sum.replace("adds", "sum"));
  const renamed = scan({ repo, base, file: [to] }).report;
  assert.equal(renamed.findings.find((f) => f.kind === "test-renamed")?.movedFrom?.path, from);
});

test("an unstaged recreation after a staged deletion still compares against the original blob", (t) => {
  const { repo, base, put } = fixture(t);
  const path = "src/sum.test.ts";
  git(repo, ["rm", "-f", "--", path]);
  put(path, sum);
  assert.deepEqual(scan({ repo, base }).changes, []);
  const after = sum.replace("it(", "it.skip(");
  put(path, after);
  const { changes, report } = scan({ repo, base, file: [path] });
  assert.deepEqual(changes, [{ path, before: sum, after }]);
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["disabled-test"],
  );
});

test(
  "files that differ only in letter case stay separate where the file system keeps them apart",
  { skip: folds && "the temporary directory ignores letter case" },
  (t) => {
    const { repo, put } = fixture(t);
    put("src/Sum.test.ts", sum);
    git(repo, ["add", "--all"]);
    const base = git(repo, ["write-tree"]).toString().trim();
    put("src/Sum.test.ts", sum.replace("it(", "it.skip("));
    const files = (file: string) => scan({ repo, base, file: [file] }).report.files;
    assert.deepEqual(files("src/Sum.test.ts"), ["src/Sum.test.ts"]);
    assert.deepEqual(files("src/sum.test.ts"), []);
    assert.deepEqual(files("SRC/Sum.test.ts"), []);
  },
);

test("a link to the checkout selects the same files, and a link inside the tree is still refused", (t) => {
  const { home, repo, base, put } = fixture(t);
  put("lib.ts", "export const prior = 1;\n");
  put("src/sum.test.ts", sum.replace("it(", "it.skip("));
  const alias = join(home, "alias"),
    inner = join(home, "inner");
  // A junction needs no privilege on Windows. Other systems make a symlink.
  symlinkSync(repo, alias, "junction");
  symlinkSync(join(repo, "src"), inner, "junction");
  symlinkSync(join(repo, "src", "integration"), join(repo, "src", "link"), "junction");
  const files = (file: string) => scan({ repo, base, file: [file] }).report.files;
  assert.deepEqual(files(join(alias, "lib.ts")), ["lib.ts"]);
  assert.deepEqual(files(join(inner, "sum.test.ts")), ["src/sum.test.ts"]);
  const reply = edit(repo, join(repo, "lib.ts"), base);
  assert.match(reply, /lib\.ts/);
  assert.equal(edit(join(alias, "src"), join("..", "lib.ts"), base), reply);
  assert.throws(() => files(join(alias, "src", "link", "deep.test.ts")), /unsafe-worktree-link/);
  assert.throws(() => files(join(alias, "..", "other.ts")));
  // Only the directories above a file are resolved. A link named as the file
  // is refused even when it leads into the tree. Windows needs a privilege to make one.
  if (process.platform !== "win32") {
    const out = join(home, "out.ts");
    symlinkSync(join(repo, "lib.ts"), out);
    assert.throws(() => files(out));
    assert.deepEqual(selectable(repo, [out]), []);
  }
});

test(
  "a short Windows name for the checkout or for a directory inside it selects the same files",
  { skip: !short && "the temporary directory keeps no short names" },
  (t) => {
    const { home, repo, base, put } = fixture(t);
    put("lib.ts", "export const prior = 1;\n");
    put("src/integration/deep.test.ts", sum.replace("it(", "it.skip("));
    unlinkSync(join(repo, "src/gone.test.ts"));
    const alias = join(home, "SAMPLE~1");
    // The hook's directory or the edited file can carry the short name.
    const reply = edit(repo, join(repo, "lib.ts"), base);
    assert.match(reply, /lib\.ts/);
    assert.equal(edit(join(alias, "src"), join("..", "lib.ts"), base), reply);
    assert.equal(edit(repo, join(alias, "lib.ts"), base), reply);
    const report = (file: string) => scan({ repo, base, file: [file] }).report;
    assert.deepEqual(report(join(alias, "src", "gone.test.ts")).files, ["src/gone.test.ts"]);
    const deep = report(join(repo, "src", "INTEGR~1", "deep.test.ts"));
    assert.deepEqual(deep.files, ["src/integration/deep.test.ts"]);
    assert.deepEqual(deep, report("src/integration/deep.test.ts"));
    assert.throws(() => report(join(alias, "..", "other.ts")));
    const spelled = [join(alias, "lib.ts"), join(repo, "src", "INTEGR~1", "deep.test.ts")];
    assert.deepEqual(selectable(join(alias, "src"), [...spelled, join(alias, "..", "other.ts")]), spelled);
  },
);

test("selectable keeps the file arguments a scoped check accepts, as written and in order", (t) => {
  const { home, repo } = fixture(t);
  unlinkSync(join(repo, "src/gone.test.ts"));
  const alias = join(home, "alias");
  symlinkSync(repo, alias, "junction");
  symlinkSync(join(repo, "src", "integration"), join(repo, "src", "link"), "junction");
  // A present file, a deleted file and a file reached through a link to the checkout.
  const kept = [join(repo, "lib.ts"), "src/gone.test.ts", join(alias, "src", "sum.test.ts")];
  // A directory, the checkout root, Git's own files, a path outside the
  // checkout and a path through a link inside the tree.
  const dropped = [
    join(repo, "src"),
    repo,
    join(repo, ".git", "config"),
    join(home, "other.ts"),
    join(repo, "src", "link", "deep.test.ts"),
  ];
  const files = dropped.flatMap((file, i) => [file, ...kept.slice(i, i + 1)]);
  assert.deepEqual(selectable(repo, files), kept);
  assert.deepEqual(selectable(join(repo, "src"), files), kept);
  // No file needs no checkout. With one, a Git failure is the caller's to handle.
  const missing = join(home, "missing");
  assert.deepEqual(selectable(missing, []), []);
  assert.throws(() => selectable(missing, kept), /git-.+-failed/);
});
