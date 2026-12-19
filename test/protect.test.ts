import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { covers } from "../src/core.js";
import { audit } from "../src/audit/report.js";
import { protectGlobs } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { builtinProtected } from "../src/policy.js";
import { git, temporary } from "../src/source.js";

const protect = ["pipeline/**", "**/{prompts,scenarios}/**", ".factory/**"];
const hidden = [
  ".factory/.keys/token",
  "pipeline/.env",
  "pipeline/.hooks/pre.sh",
  "pipeline/steps/.hidden.yml",
  "prompts/.override.md",
];

function worktree(t: TestContext, files: Record<string, string>) {
  const tmp = temporary("protect");
  t.after(() => tmp.close());
  const repo = tmp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const put = (name: string, value: string) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), value);
  };
  for (const [name, value] of Object.entries(files)) put(name, value);
  git(repo, ["add", "--all"]);
  return { repo, base: git(repo, ["write-tree"]).toString().trim(), put };
}

const start = Date.parse("2026-07-01T00:00:00Z") / 1000;
type Files = Record<string, string | null | { link: string } | { executable: string }>;
// One commit a second on main, so a window of seconds selects exact landings.
function landed(t: TestContext, sequence: Files[]) {
  const tmp = temporary("protect-audit");
  t.after(() => tmp.close());
  git(tmp.path, ["init", "--quiet", "--initial-branch=main"]);
  const data = (text: string) => "data " + Buffer.byteLength(text) + "\n" + text + "\n";
  const commands = sequence.map((files, i) => {
    let record =
      "commit refs/heads/main\nmark :" +
      (i + 1) +
      "\ncommitter Integration <bot@example.invalid> " +
      (start + i) +
      " +0000\n" +
      data("change " + i);
    if (i) record += "from :" + i + "\n";
    for (const [name, text] of Object.entries(files)) {
      if (text === null) record += "D " + name + "\n";
      else if (typeof text === "string") record += "M 100644 inline " + name + "\n" + data(text);
      else if ("link" in text) record += "M 120000 inline " + name + "\n" + data(text.link);
      else record += "M 100755 inline " + name + "\n" + data(text.executable);
    }
    return record + "\n";
  });
  git(tmp.path, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  return tmp.path;
}

test("protected patterns cover hidden names and compare letter case on every platform", () => {
  for (const path of [...hidden, "pipeline/steps.yml"]) assert.ok(covers(path, protect), path);
  for (const path of [".github/.hidden.yml", "tools/.claude/.cache/settings.json", ".husky/.gitignore"])
    assert.ok(covers(path, builtinProtected), path);
  assert.ok(covers("docker/dockerfile.dev", ["**/dockerfile*"]));
  for (const [path, glob] of [
    ["Dockerfile", "**/dockerfile*"],
    ["Pipeline/steps.yml", "pipeline/**"],
    ["pipelines/.env", "pipeline/**"],
    ["pipeline", "pipeline/**"],
  ] as const)
    assert.ok(!covers(path, [glob]), path);
});

test("a caller's pattern blocks edits to hidden files beneath it", (t) => {
  const { repo, base, put } = worktree(t, Object.fromEntries(hidden.slice(0, 4).map((p) => [p, "one\n"])));
  for (const path of hidden) put(path, "two\n");
  put("notes/.draft.md", "two\n");
  assert.equal(scan({ repo, base }).report.blocking, 0);
  const { report } = scan({ repo, base, protect });
  assert.equal(report.blocking, 5);
  assert.deepEqual(
    report.findings.map((f) => [f.path, f.kind]),
    hidden.map((path) => [path, "protected"]),
  );
});

test("a malformed pattern is rejected instead of protecting nothing", (t) => {
  for (const glob of [
    "'pipeline/**'",
    '"pipeline/**"',
    "pipeline/",
    " pipeline/**",
    "pipeline/** ",
    "pipeline//steps.yml",
  ])
    assert.ok(!protectGlobs.safeParse([glob]).success, glob);
  assert.ok(protectGlobs.safeParse([...protect, "it's/a b.yml", "*.{yml,yaml}"]).success);
  // cmd.exe and npm scripts on Windows hand single quotes to the program.
  const { repo, base, put } = worktree(t, { "pipeline/steps.yml": "one\n" });
  put("pipeline/steps.yml", "two\n");
  const run = (glob: string) =>
    spawnSync(
      process.execPath,
      ["dist/src/evidence-cli.js", "--repo", repo, "--base", base, "--json", "--protect", glob],
      { encoding: "utf8", windowsHide: true },
    );
  const quoted = run("'pipeline/**'");
  assert.equal(quoted.status, 2, quoted.stdout);
  assert.equal(JSON.parse(quoted.stderr).error, "invalid-input");
  assert.equal(run("pipeline/**").status, 1);
});

test("the audit applies protected patterns to changes it cannot read", (t) => {
  const repo = landed(t, [
    { "pipeline/model.bin": "one", "package.json": "{}", "src/a.test.ts": "it('a',()=>{})" },
    {
      "pipeline/model.bin": "A\0B",
      "notes/image.bin": "A\0B",
      "package.json": "{broken",
      "src/a.test.ts": "A\0B",
      "snapshots/page.snap": "A\0B",
      ".github/workflows/ci.yml": { link: "../../elsewhere.yml" },
    },
  ]);
  const window = { from: start + 1, to: start + 1 };
  const unread = (globs?: string[]) => {
    const { commits, summary } = audit(repo, "HEAD", window, globs);
    assert.equal(commits[0]?.skipped.length, 6);
    assert.equal(summary.blocking.outstanding, commits[0].findings.length);
    return commits[0].findings.map((f) => [f.path, f.kind, f.severity, f.status].join(" "));
  };
  assert.deepEqual(unread(), [".github/workflows/ci.yml protected blocking outstanding"]);
  assert.deepEqual(
    unread(["pipeline/**", "package.json", "src/**", "snapshots/**"]),
    [
      ".github/workflows/ci.yml",
      "package.json",
      "pipeline/model.bin",
      "snapshots/page.snap",
      "src/a.test.ts",
    ].map((path) => path + " protected blocking outstanding"),
  );
});

test("an open protected finding survives a later unreadable version of its path", (t) => {
  const steps = "pipeline/steps.yml";
  const repo = landed(t, [
    { [steps]: "version: 1" },
    { [steps]: "version: 2" },
    { [steps]: { link: "elsewhere.yml" } },
    { [steps]: "version: 3" },
    { [steps]: "version: 1" },
  ]);
  const until = (last: number) => {
    const { commits, summary } = audit(repo, "HEAD", { from: start + 1, to: start + last }, [
      "pipeline/**",
    ]);
    assert.equal(summary.blocking.unknown, 0);
    return commits.map((c) =>
      c.findings.map((f) => f.status + (f.resolvedBy ? " by " + f.resolvedBy : "")),
    );
  };
  assert.deepEqual(until(2), [["outstanding"], ["outstanding"]]);
  const head = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  assert.deepEqual(until(4), [["resolved by " + head], ["outstanding"], ["outstanding"], ["outstanding"]]);
});

test("a mode change or normalized line endings alone do not block skipped protected files", (t) => {
  const repo = landed(t, [
    { "pipeline/tool": "A\0B", "pipeline/package.json": "{broken\n" },
    { "pipeline/tool": { executable: "A\0B" }, "pipeline/package.json": "{broken\r\n" },
  ]);
  const when = new Date((start + 1) * 1000).toISOString();
  const result = spawnSync(
    process.execPath,
    [
      "dist/src/audit-cli.js",
      "--repo",
      repo,
      "--from",
      when,
      "--to",
      when,
      "--protect",
      "pipeline/**",
      "--fail-on-open",
      "--json",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { commits } = JSON.parse(result.stdout);
  assert.equal(commits[0].paths, 2);
  assert.deepEqual(commits[0].findings, []);
});

for (const [name, sequence] of [
  ["a direct restore from binary resolves an earlier readable change", ["A", "B", "A\0B", "A"]],
  ["a symlink with the original blob does not restore a regular file", ["A", "B", { link: "A" }, "A"]],
  ["a readable edit can restore a skipped change across line endings", ["A\n", "A\0B", "B", "A\r\n"]],
  ["a direct restore from binary ignores line endings", ["A\r\n", "B", "A\0B", "A\n"]],
] as const) {
  test(name, (t) => {
    const repo = landed(
      t,
      sequence.map((value) => ({ "pipeline/steps.yml": value })),
    );
    const { commits } = audit(repo, "HEAD", { from: start + 1, to: start + 3 }, protect);
    assert.deepEqual(
      commits.map((c) => c.findings.map((f) => f.status)),
      [["resolved"], ["outstanding"], ["outstanding"]],
    );
    assert.equal(commits[0]!.findings[0]!.resolvedBy, commits[2]!.commit);
  });
}

test("deleting a protected binary resolves its addition and opens a deletion finding", (t) => {
  const path = "pipeline/model.bin";
  const repo = landed(t, [{ [path]: "A\0B" }, { [path]: null }]);
  const { commits } = audit(repo, "HEAD", { from: start, to: start + 1 }, protect);
  assert.deepEqual(
    commits.map((c) => c.findings.map((f) => f.status)),
    [["resolved"], ["outstanding"]],
  );
  assert.equal(commits[0]!.findings[0]!.resolvedBy, commits[1]!.commit);
});
