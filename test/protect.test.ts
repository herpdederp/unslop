import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { covers } from "../src/core.js";
import { audit } from "../src/audit/report.js";
import { protectedEntry, protectGlobs } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { builtinProtected } from "../src/policy.js";
import { git, gitBlobId, temporary } from "../src/source.js";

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
type Files = Record<
  string,
  string | null | { link: string } | { executable: string } | { submodule: string }
>;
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
      else if ("submodule" in text) record += "M 160000 " + text.submodule + " " + name + "\n";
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

test("a built-in name is protected in any letter case, a caller's pattern only as written", (t) => {
  const names = [
    "Vitest.config.ts",
    "packages/app/TSConfig.json",
    ".ESLintrc.json",
    "docs/claude.md",
    ".GitHub/workflows/ci.yml",
    "Biome.json",
    "PNPM-Workspace.yaml",
  ];
  for (const path of names) assert.ok(protectedEntry(path, []), path);
  assert.ok(!protectedEntry("Pipeline/steps.yml", ["pipeline/**"]));
  assert.ok(!protectedEntry("vitest.settings.ts", []));
  // Windows and macOS hand these files to a tool that asks for the usual name.
  const { repo, base, put } = worktree(t, { "README.md": "one\n" });
  for (const path of [...names, "Pipeline/steps.yml"]) put(path, "{}\n");
  const { report } = scan({ repo, base, protect: ["pipeline/**"] });
  const flagged = report.findings.filter((f) => f.kind === "protected").map((f) => f.path);
  assert.deepEqual(flagged, [...names].sort());
  assert.equal(report.blocking, names.length);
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
    "\u2018pipeline/**\u2019",
    "\u201Cpipeline/**\u201D",
    "!pipeline/**",
    "{./pipeline,ci}/**",
    "{pipeline/,ci}",
    "{,}",
  ])
    assert.ok(!protectGlobs.safeParse([glob]).success, glob);
  const accepted = ["it's/a b.yml", "*.{yml,yaml}", "pipeline//**", "{pipeline/,ci}/**", "app/[[]id[]]/**"];
  assert.ok(protectGlobs.safeParse([...protect, ...accepted]).success);
  // Repeated slashes match as one. Brackets form a set unless each is bracketed.
  for (const glob of ["pipeline//**", "{pipeline/,ci}/**"])
    assert.ok(covers("pipeline/steps.yml", [glob]), glob);
  assert.ok(covers("app/[id]/page.tsx", ["app/[[]id[]]/**"]));
  assert.ok(!covers("app/[id]/page.tsx", ["app/[id]/**"]));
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

test("brace choices reject padding without changing literal spaces or commas in path names", () => {
  for (const glob of [
    "{pipeline, ci}/**",
    "{pipeline ,ci}/**",
    "{pipeline,ci\t}",
    "{pipeline,{ci,\u00a0tasks}}/**",
    "**/{prompts, scenarios}/**",
    "src/*.{ts, js}",
    "src/{'ci',tasks}/**",
    "src/{ci,\u201ctasks\u201d}/**",
  ])
    assert.equal(protectGlobs.safeParse([glob]).success, false, glob);
  const glob = "tools, scripts/{ci jobs,{tasks,prompts}}/**";
  const validated = protectGlobs.parse([glob]);
  assert.deepEqual(validated, [glob]);
  assert.ok(protectedEntry("tools, scripts/ci jobs/.env", validated));
  assert.ok(protectedEntry("tools, scripts/tasks/steps.yml", validated));
  assert.ok(!protectedEntry("tools, scripts/Tasks/steps.yml", validated));
});

test("both CLIs reject a padded brace choice and block edits matching the corrected choice", (t) => {
  const path = "ci/steps.yml";
  const { repo, base, put } = worktree(t, { [path]: "one" });
  put(path, "two");
  const history = landed(t, [{ [path]: "one" }, { [path]: "two" }]);
  const when = new Date((start + 1) * 1000).toISOString();
  for (const args of [
    ["dist/src/evidence-cli.js", "--repo", repo, "--base", base],
    ["dist/src/audit-cli.js", "--repo", history, "--from", when, "--to", when, "--fail-on-open"],
  ]) {
    const run = (glob: string) =>
      spawnSync(process.execPath, [...args, "--json", "--protect", glob], {
        encoding: "utf8",
        windowsHide: true,
      });
    const invalid = run("{pipeline, ci}/**");
    assert.equal(invalid.status, 2, invalid.stdout || invalid.stderr);
    assert.equal(invalid.stdout, "");
    const valid = run("{pipeline,ci}/**");
    assert.equal(valid.status, 1, valid.stderr || valid.stdout);
    const report = JSON.parse(valid.stdout);
    const findings = report.findings ?? report.commits[0].findings;
    assert.equal(findings.length, 1);
    assert.equal(findings[0].kind, "protected");
    assert.equal(findings[0].path, path);
  }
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

test("a link or submodule at a protected directory gets the protected finding", (t) => {
  const pin = (digit: string) => ({ submodule: digit.repeat(40) });
  const repo = landed(t, [
    { "notes/a.md": "one" },
    {
      pipeline: pin("1"),
      vendor: pin("2"),
      ".claude": { link: "tools/agent" },
      "docs/latest": { link: "v2" },
    },
    { pipeline: pin("3"), vendor: pin("4") },
    { pipeline: pin("1") },
  ]);
  const { commits, summary } = audit(repo, "HEAD", { from: start + 1, to: start + 3 }, ["pipeline/**"]);
  assert.deepEqual(
    commits.map((c) => c.skipped.map((s) => s.path + " " + s.reason)),
    [
      [".claude", "docs/latest", "pipeline", "vendor"].map((path) => path + " not-regular"),
      ["pipeline not-regular", "vendor not-regular"],
      ["pipeline not-regular"],
    ],
  );
  const found = commits.map((c) =>
    c.findings.map((f) =>
      [f.path, f.kind, f.status + (f.resolvedBy ? " by " + f.resolvedBy : "")].join(" "),
    ),
  );
  assert.deepEqual(found, [
    [".claude protected outstanding", "pipeline protected outstanding"],
    ["pipeline protected resolved by " + commits[2]!.commit],
    ["pipeline protected outstanding"],
  ]);
  assert.equal(summary.blocking.outstanding, 3);
});

test("a manifest with a byte-order mark is read, not skipped", (t) => {
  const marked = (scripts: object) =>
    "\uFEFF" + JSON.stringify({ scripts, dependencies: { leftpad: "1" } });
  const repo = landed(t, [
    { "package.json": JSON.stringify({ scripts: { test: "vitest run" } }) },
    { "package.json": marked({ test: "true" }) },
    { "package.json": marked({ test: "vitest run" }) },
  ]);
  const { commits } = audit(repo, "HEAD", { from: start + 1, to: start + 2 });
  assert.deepEqual(
    commits.map((c) => c.skipped),
    [[], []],
  );
  assert.deepEqual(
    commits.map((c) => c.findings.map((f) => [f.kind, f.severity, f.status].join(" "))),
    [
      ["protected blocking resolved", "new-dependency info outstanding"],
      ["protected blocking outstanding"],
    ],
  );
  const { repo: tree, base, put } = worktree(t, { "package.json": '{"scripts":{"test":"vitest run"}}' });
  put("package.json", marked({ test: "true" }));
  const { report } = scan({ repo: tree, base });
  assert.deepEqual(
    report.findings.map((f) => f.kind),
    ["protected", "new-dependency"],
  );
  assert.equal(report.blocking, 1);
});

test("a restore through a link ignores line endings on a protected path", (t) => {
  const steps = "pipeline/steps.yml";
  const repo = landed(t, [{ [steps]: "A\r\n" }, { [steps]: { link: "A" } }, { [steps]: "A\n" }]);
  const { commits } = audit(repo, "HEAD", { from: start + 1, to: start + 2 }, protect);
  assert.deepEqual(
    commits.map((c) => c.findings.map((f) => f.status)),
    [["resolved"], ["outstanding"]],
  );
  assert.equal(commits[0]!.findings[0]!.resolvedBy, commits[1]!.commit);
});

test("a type change needs no blob outside protected paths and tolerates a missing one inside", (t) => {
  const steps = "pipeline/steps.yml";
  const texts = ["kept elsewhere\n", "A\r\n"];
  const repo = landed(t, [
    { "notes/large.txt": texts[0]!, [steps]: texts[1]! },
    { "notes/large.txt": { link: "elsewhere" }, [steps]: { link: "A" } },
  ]);
  // A partial clone can lack the blobs that a type change replaced.
  for (const text of texts) {
    const id = gitBlobId(text);
    rmSync(join(repo, ".git", "objects", id.slice(0, 2), id.slice(2)));
  }
  const { commits } = audit(repo, "HEAD", { from: start + 1, to: start + 1 }, protect);
  assert.deepEqual(
    commits[0]!.skipped.map((s) => s.path + " " + s.reason),
    ["notes/large.txt not-regular", steps + " not-regular"],
  );
  assert.deepEqual(
    commits[0]!.findings.map((f) => [f.path, f.kind, f.status].join(" ")),
    [steps + " protected outstanding"],
  );
});
