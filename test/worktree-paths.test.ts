import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, {
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, toNamespacedPath } from "node:path";
import { test, type TestContext } from "node:test";
import { audit } from "../src/audit/report.js";
import { handleHook } from "../src/evidence-hook.js";
import { checkEvidence, explain } from "../src/evidence/check.js";
import { logFindings, review } from "../src/evidence/log.js";
import { scan } from "../src/evidence/scan.js";
import { realPath, selectable } from "../src/evidence/worktree.js";
import { git, temporary } from "../src/source.js";

// Letter case and short 8.3 names depend on the volume. Probe the temporary
// directory once and skip what it cannot show. Where the native realpath call
// fails, the fallback expands no short name and cannot tell how the disk
// spells a file.
const probe = temporary("paths");
mkdirSync(join(probe.path, "sample-checkout"));
const folds = existsSync(join(probe.path, "SAMPLE-CHECKOUT"));
let native = true;
try {
  realpathSync.native(probe.path);
} catch {
  native = false;
}
const short = native && existsSync(join(probe.path, "SAMPLE~1"));
probe.close();

const sum = "it('adds', () => expect(total()).toBe(15));\n";
function fixture(t: TestContext) {
  const tmp = temporary("paths");
  t.after(() => tmp.close());
  // Git reports the long spelling of the checkout, which tmpdir() need not use.
  const home = realPath(tmp.path),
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
  // The fallback cannot start at the prefix of a namespaced Windows path.
  const spelled = [join(toNamespacedPath(repo), "lib.ts")];
  const other = scan({ repo: toNamespacedPath(repo), base, file: spelled, log: toNamespacedPath(log) });
  assert.deepEqual(other.report.findings, expected.report.findings);
  assert.equal(other.report.log?.recorded, 0);
  assert.deepEqual(selectable(toNamespacedPath(repo), spelled), spelled);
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

test("case-only moves with edits agree in the working tree and committed audit", (t) => {
  const { repo, put } = fixture(t);
  const commit = (subject: string) => {
    git(repo, ["add", "--all"]);
    git(repo, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--quiet",
      "--no-gpg-sign",
      "-m",
      subject,
    ]);
  };
  const original = [
    "beforeEach(reset);",
    "it('checks', () => {",
    "  expect(price()).toBe(15);",
    "  expect(tax()).toBe(3);",
    "});",
  ].join("\n");
  put("src/sum.test.ts", original);
  commit("start");
  git(repo, ["mv", "-f", "src/sum.test.ts", "src/Sum.test.ts"]);
  const after = original.replace("  expect(tax()).toBe(3);\n", "");
  put("src/Sum.test.ts", after);
  git(repo, ["config", "core.ignorecase", "true"]);
  const whole = () => scan({ repo, base: "HEAD" }).report;
  const loss = whole();
  assert.deepEqual(
    loss.findings.map(({ kind, path, line, side }) => [kind, path, line, side]),
    [["assertion-removed", "src/sum.test.ts", 4, "before"]],
  );
  assert.equal(loss.counts.before.assertions, 2);
  assert.equal(loss.counts.after.assertions, 1);
  assert.equal(loss.counts.assertions.preserved, 1);
  assert.equal(loss.counts.assertions.removed, 1);
  git(repo, ["config", "core.ignorecase", "false"]);
  assert.deepEqual(whole(), loss);
  const [to, from] = scan({ repo, base: "HEAD" }).changes;
  const selected = checkEvidence([from!], [], true, [], { related: [to!] });
  assert.deepEqual(selected.findings, loss.findings);
  assert.equal(selected.counts.assertions.removed, 1);
  assert.equal(selected.counts.after.tests, 0);
  assert.equal(checkEvidence([to!], [], true, [], { related: [from!] }).blocking, 0);
  commit("remove tax check");
  const removed = whole();
  assert.deepEqual(removed.files, []);

  git(repo, ["mv", "-f", "src/Sum.test.ts", "src/sum.test.ts"]);
  git(repo, ["config", "core.ignorecase", "true"]);
  put("src/sum.test.ts", after.replace("beforeEach(reset);\n", ""));
  const dropped = whole();
  assert.equal(dropped.blocking, 2);
  assert.deepEqual(
    dropped.findings.map(({ kind, path, line, side }) => [kind, path, line, side]),
    [
      ["test-deletion", "src/Sum.test.ts", 2, "before"],
      ["assertion-removed", "src/Sum.test.ts", 3, "before"],
    ],
  );
  commit("drop setup");
  const commits = audit(repo, "HEAD", { from: 1, to: Math.ceil(Date.now() / 1000) }).commits;
  assert.equal(commits.length, 3);
  for (const [i, report] of [loss, dropped].entries()) {
    const landing = commits[i + 1]!;
    assert.deepEqual(landing.counts, report.counts);
    const observations = (items: typeof landing.findings | typeof report.findings) =>
      items.map(({ id, path, line, side, severity, review }) => ({
        id,
        path,
        line,
        side,
        severity,
        review,
      }));
    assert.deepEqual(observations(landing.findings), observations(report.findings));
  }
});

test("case-only edits require a unique path and a verifiable test environment", () => {
  const setup = "beforeEach(reset);\n";
  const from = { path: "src/sum.test.ts", before: setup + sum };
  const to = { path: "src/Sum.test.ts", after: setup + sum.replace("15", "16") };
  for (const changes of [
    [from, to, { ...to, path: "src/SUM.test.ts" }],
    [from, { ...to, after: setup + sum + sum }],
    [from, { ...to, after: setup + "if (enabled) " + sum }],
    [from, { ...to, after: setup + "throw new Error();\n" + sum }],
    [from, { ...to, after: "beforeEach(otherReset);\n" + sum }],
  ]) {
    const report = checkEvidence(changes);
    assert.ok(report.findings.some((f) => f.kind === "test-deletion" && f.path === from.path));
    assert.ok(report.findings.some((f) => f.kind === "assertion-removed" && f.path === from.path));
  }
  const unresolved = { ...to, after: 'import { install } from "./missing";\ninstall();\n' + sum };
  const report = checkEvidence([from, unresolved]);
  assert.equal(report.blocking, 2);
  assert.ok(report.findings.every((f) => f.review?.confidence === "contextual"));
});

test("identical test modules cannot conceal a changed installer during a move", () => {
  const body = 'import { install } from "./setup";\ninstall();\n' + sum;
  const setup = "export function install() { beforeEach(reset); afterEach(release); }";
  const path = "src/setup.ts";
  for (const target of ["src/Sum.test.ts", "src/other.test.ts"]) {
    const files = [
      { path: "src/sum.test.ts", before: body },
      { path: target, after: body },
    ];
    const same = checkEvidence([...files, { path, before: setup, after: setup + "\n" }]);
    assert.deepEqual(
      same.findings.map((f) => f.kind),
      ["file-moved"],
    );
    assert.equal(same.counts.assertions.preserved, 1);
    const dropped = checkEvidence([
      ...files,
      { path, before: setup, after: setup.replace("afterEach(release);", "") },
    ]);
    assert.equal(dropped.blocking, 2);
    assert.equal(dropped.counts.assertions.removed, 1);
    const missing = checkEvidence([...files, { path, before: setup }]);
    assert.equal(missing.blocking, 2);
    assert.ok(missing.findings.every((f) => f.review?.confidence === "contextual"));
  }
});

test("an exact destination takes priority over an edited spelling of the old path", () => {
  const report = checkEvidence([
    { path: "src/sum.test.ts", before: sum },
    { path: "src/Sum.test.ts", after: sum.replace("it(", "it.skip(") },
    { path: "src/moved.test.ts", after: sum },
  ]);
  assert.equal(report.blocking, 1);
  assert.equal(report.findings.find((f) => f.kind === "file-moved")?.path, "src/moved.test.ts");
  assert.equal(report.findings.find((f) => f.kind === "disabled-test")?.path, "src/Sum.test.ts");
  assert.equal(report.counts.assertions.preserved, 1);
  assert.equal(report.counts.assertions.added, 1);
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
    // Git's own directory has a short name too.
    const config = join(repo, "GIT~1", "config");
    assert.ok(existsSync(config));
    assert.deepEqual(selectable(repo, [config]), []);
    assert.throws(() => report(config));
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

test("a file that left the index counts as deleted unless an untracked file recreates it", (t) => {
  const { repo, base, put } = fixture(t);
  const path = "src/sum.test.ts";
  git(repo, ["rm", "--cached", "-f", "--quiet", "--", path]);
  // Untracked and still on disk, the file would be added back.
  for (const file of [[path], undefined]) assert.deepEqual(scan({ repo, base, file }).changes, []);
  // An ignore rule keeps it out of the next commit, whatever the disk holds.
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  put(".git/info/exclude", path + "\n");
  for (const file of [[path], undefined]) {
    const { changes, report } = scan({ repo, base, file });
    assert.deepEqual(changes, [{ path, before: sum, after: undefined }]);
    assert.ok(report.findings.some((f) => f.kind === "test-deletion" && f.path === path));
  }
  // A directory that took the place of a deleted file leaves the file deleted.
  const gone = "src/gone.test.ts";
  unlinkSync(join(repo, gone));
  mkdirSync(join(repo, gone));
  put(gone + "/inner.ts", "const inner = 1;\n");
  assert.deepEqual(
    scan({ repo, base }).changes.map((c) => [c.path, c.after === undefined]),
    [
      [gone, true],
      [gone + "/inner.ts", false],
      [path, true],
    ],
  );
});

test("case-only moves pair by path, for files with the same contents and for a file not named like a test", (t) => {
  const { repo, put } = fixture(t);
  mkdirSync(join(repo, "e2e"));
  put("e2e/login.cy.ts", sum);
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  const moves = [
    ["src/sum.test.ts", "src/Sum.test.ts"],
    ["src/gone.test.ts", "src/Gone.test.ts"],
    ["e2e/login.cy.ts", "e2e/Login.cy.ts"],
  ];
  for (const [from, to] of moves) git(repo, ["mv", "-f", from!, to!]);
  git(repo, ["config", "core.ignorecase", "true"]);
  put("e2e/Login.cy.ts", sum.replace("15", "16"));
  for (const file of [undefined, moves.map(([, to]) => to!)]) {
    const { report } = scan({ repo, base, file });
    assert.equal(report.blocking, 0);
    assert.deepEqual(
      report.findings.map((f) => [f.kind, f.path, f.output]),
      [
        ["expectation-changed", "e2e/Login.cy.ts", "adds"],
        ["file-moved", "src/Gone.test.ts", "src/gone.test.ts"],
        ["file-moved", "src/Sum.test.ts", "src/sum.test.ts"],
      ],
    );
    assert.equal(report.counts.before.tests, 3);
    assert.equal(report.counts.after.tests, 3);
  }
});

test("a path that Git tracks apart from the named file stays out of a scoped check that folds case", (t) => {
  const { repo, put } = fixture(t);
  // A tree written where letter case counts can track two names that a
  // checkout which ignores case stores as one file.
  const upper = "it('upper', () => expect(total()).toBe(1));\n";
  git(repo, ["config", "core.ignorecase", "false"]);
  const blob = git(repo, ["hash-object", "-w", "--stdin"], Buffer.from(upper)).toString().trim();
  git(repo, ["update-index", "--add", "--cacheinfo", "100644," + blob + ",src/Sum.test.ts"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  git(repo, ["config", "core.ignorecase", "true"]);
  const files = (file: string) => scan({ repo, base, file: [file] }).report.files;
  assert.deepEqual(files("src/sum.test.ts"), []);
  put("src/sum.test.ts", sum.replace("it(", "it.skip("));
  assert.deepEqual(files("src/sum.test.ts"), ["src/sum.test.ts"]);
  // Named by the other tracked spelling, the file on disk still decides.
  if (folds && native)
    for (const named of ["src/Sum.test.ts", "SRC/SUM.TEST.TS"])
      assert.deepEqual(files(named), ["src/sum.test.ts"]);
  // Dropping the second name from the index is no edit to the named file.
  git(repo, ["rm", "--cached", "-f", "--quiet", "--", "src/Sum.test.ts"]);
  assert.deepEqual(files("src/sum.test.ts"), ["src/sum.test.ts"]);
});

test("a file that now stands where the base had a directory is checked as a new file", (t) => {
  const { repo, base, put } = fixture(t);
  const files = (file?: string) => scan({ repo, base, file: file ? [file] : undefined }).report.files;
  rmSync(join(repo, "pipeline"), { recursive: true });
  // A missing path still names the directory.
  assert.throws(() => files("pipeline"), /expected-file-not-directory/);
  put("pipeline", "notes\n");
  assert.deepEqual(files("pipeline"), ["pipeline"]);
  assert.deepEqual(files(), ["pipeline", "pipeline/steps.yml"]);
  unlinkSync(join(repo, "pipeline"));
  put("PIPELINE", "notes\n");
  // Where the volume folds case and Git does not, either spelling names the file.
  if (folds && native) {
    git(repo, ["config", "core.ignorecase", "false"]);
    assert.deepEqual(files("pipeline"), ["PIPELINE"]);
  }
  // The same in another letter case, which only a check that folds case lists.
  git(repo, ["config", "core.ignorecase", "true"]);
  assert.deepEqual(files("PIPELINE"), ["PIPELINE"]);
  assert.deepEqual(files(), ["PIPELINE", "pipeline/steps.yml"]);
});

test("a repository or a linked worktree inside the tree is left to its own checkout", (t) => {
  const { home, repo, base, put } = fixture(t);
  const skipped = sum.replace("it(", "it.skip(");
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];
  git(repo, [...identity, "commit", "--quiet", "-m", "base"]);
  const task = join(repo, ".claude", "worktrees", "task");
  git(repo, ["worktree", "add", "--quiet", "--detach", task]);
  mkdirSync(join(repo, "vendor", "tool"), { recursive: true });
  git(join(repo, "vendor", "tool"), ["init", "--quiet"]);
  put("vendor/tool/inner.test.ts", skipped);
  put(".claude/worktrees/task/src/sum.test.ts", skipped);
  put("src/sum.test.ts", skipped);
  // Git lists each of them as one untracked directory.
  const whole = scan({ repo, base });
  assert.deepEqual(whole.report.files, ["src/sum.test.ts"]);
  const context = JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: explain(whole.report) },
  });
  const inner = [join(repo, "vendor", "tool", "inner.test.ts"), join(task, "src", "sum.test.ts")];
  assert.deepEqual(selectable(repo, inner), []);
  for (const file of inner) {
    assert.throws(() => scan({ repo, base, file: [file] }), /file-in-nested-repository/);
    // From the outer checkout the call names no file of that checkout.
    assert.equal(edit(repo, file, base), context);
  }
  assert.match(edit(task, inner[1]!, base), /"decision":"block".*src\/sum\.test\.ts:1 disabled-test/);
  // A file missing from that checkout, or its directory in another letter case, is refused too.
  const others = [join(task, "src", "none.test.ts")];
  if (folds && native) others.push(join(repo, "VENDOR", "TOOL", "inner.test.ts"));
  // An ignore rule hides the directory from Git's listing and changes nothing else.
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  put(".git/info/exclude", "vendor/\n.claude/\n");
  assert.deepEqual(scan({ repo, base }).report.files, ["src/sum.test.ts"]);
  for (const file of [...inner, ...others])
    assert.throws(() => scan({ repo, base, file: [file] }), /file-in-nested-repository/, file);
  // A directory that holds .git stays an ordinary one while the index tracks a file below it.
  git(join(repo, "src", "integration"), ["init", "--quiet"]);
  put("src/integration/deep.test.ts", skipped);
  put("src/integration/new.test.ts", sum);
  for (const name of ["deep", "new"]) {
    const path = "src/integration/" + name + ".test.ts";
    assert.deepEqual(scan({ repo, base, file: [path] }).report.files, [path]);
  }
  // So does one whose .git names no repository, such as a worktree left behind.
  mkdirSync(join(repo, "stale"));
  put("stale/.git", "gitdir: " + join(home, "gone", ".git", "worktrees", "stale") + "\n");
  put("stale/new.test.ts", skipped);
  assert.deepEqual(scan({ repo, base, file: ["stale/new.test.ts"] }).report.files, ["stale/new.test.ts"]);
  assert.ok(scan({ repo, base }).report.files.includes("stale/new.test.ts"));
  // A submodule is one index entry, and its files belong to it as well.
  const tool = join(repo, "vendor", "tool");
  git(tool, ["add", "--all"]);
  git(tool, [...identity, "commit", "--quiet", "-m", "tool"]);
  const head = git(tool, ["rev-parse", "HEAD"]).toString().trim();
  git(repo, ["update-index", "--add", "--cacheinfo", "160000," + head + ",vendor/tool"]);
  assert.throws(() => scan({ repo, base, file: [inner[0]!] }), /file-in-nested-repository/);
});

test("the log check skips an ancestor it cannot query and a volume that numbers no files", (t) => {
  const { home, repo, base, put } = fixture(t);
  put("lib.ts", "export const prior = 1;\n");
  const { root, report } = scan({ repo, base });
  assert.ok(report.findings.length);
  const logs = join(home, "share", "team");
  mkdirSync(logs, { recursive: true });
  const stat = fs.statSync;
  let query: typeof stat = stat;
  t.mock.method(fs, "statSync", ((...args: Parameters<typeof stat>) => query(...args)) as typeof stat);
  syncBuiltinESMExports();
  try {
    // A share can grant access to a directory and to none of its ancestors.
    query = ((...args: Parameters<typeof stat>) => {
      if (args[0] === join(home, "share")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return stat(...args);
    }) as typeof stat;
    assert.equal(logFindings(join(logs, "a.jsonl"), root, base, report).recorded, report.findings.length);
    // Some shares report device zero and repeat file numbers across directories.
    query = ((...args: Parameters<typeof stat>) =>
      Object.assign(stat(...args)!, { dev: 0n, ino: 2n })) as typeof stat;
    assert.equal(logFindings(join(logs, "b.jsonl"), root, base, report).recorded, report.findings.length);
    assert.throws(() => logFindings(join(repo, "src", "c.jsonl"), root, base, report), /outside-repo/);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
