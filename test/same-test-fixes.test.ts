import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { iso } from "../src/audit/history.js";
import { outcomeOptions, trackOutcomes } from "../src/audit/outcomes.js";
import { git, temporary } from "../src/source.js";

const start = 1_800_000_000,
  day = 86400;
const file = "tests/cart.spec.ts";
const spec = (n: number, name = "total") => "it('" + name + "',()=>expect(cost()).toBe(" + n + "));";
type Edit = [offset: number, title: string, files?: Record<string, string | null>];

function fixture(t: TestContext, changes: Edit[]) {
  const dir = temporary("same-tests");
  t.after(() => dir.close());
  const repo = dir.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const commits = changes.map(
    ([offset, title, files]) =>
      "commit refs/heads/main\ncommitter Dev <dev@example.invalid> " +
      (start + offset) +
      " +0000\n" +
      data(title) +
      Object.entries(files ?? {})
        .map(([path, text]) =>
          text === null ? "D " + path + "\n" : "M 100644 inline " + path + "\n" + data(text),
        )
        .join("") +
      "\n",
  );
  git(repo, ["fast-import", "--quiet"], Buffer.from(commits.join("") + "done\n"));
  const ids = git(repo, ["rev-list", "--reverse", "HEAD"]).toString().trim().split("\n");
  const tip = ids.at(-1)!;
  const row = (i: number) => ({
    commit: ids[i]!,
    committedAt: iso(start + changes[i]![0]),
    paths: 1,
    skipped: [] as string[],
    work: "tests",
    findings: [],
  });
  function run(targets = [row(0)], feed?: unknown, github?: unknown) {
    return trackOutcomes(
      repo,
      tip,
      { from: start, to: start + 30 },
      targets,
      outcomeOptions("1", true, feed, github, true),
    );
  }
  return { repo, ids, run, row };
}

test("same-test repair leads group changes, preserve both line references and leave all outcome rates unchanged", (t) => {
  const pair = (n: number) => [spec(n, "private case"), spec(n, "fee")].join("\n");
  const { repo, ids } = fixture(t, [
    [0, "landing", { [file]: pair(1) }],
    [1, "edit sibling", { [file]: "// other\n" + pair(1) + "\n" + spec(2, "tax") }],
    [day, "fix(cart): restore precision", { [file]: "// other\n" + pair(2) + "\n" + spec(2, "tax") }],
  ]);
  const run = (...flags: string[]) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/audit-cli.js", import.meta.url)),
        "--repo",
        repo,
        "--from",
        iso(start),
        "--to",
        iso(start),
        "--follow-up-days",
        "1",
        ...flags,
      ],
      { windowsHide: true, encoding: "utf8" },
    );
  assert.match(run("--same-test-fixes").stderr, /same-test-fixes-requires-git-outcomes/);
  const flags = ["--git-outcomes", "--same-test-fixes"];
  const before = run("--git-outcomes", "--json"),
    after = run(...flags, "--json");
  assert.equal(before.status, 0, before.stderr);
  assert.equal(after.status, 0, after.stderr);
  const { sameTestFixes, ...rest } = JSON.parse(after.stdout).outcomes;
  assert.deepEqual(rest, JSON.parse(before.stdout).outcomes);
  assert.deepEqual(rest.records[0].events, []);
  assert.deepEqual(rest.records[0].observed, []);
  assert.deepEqual(sameTestFixes, [
    {
      commit: ids[0],
      source: "git:" + ids[2],
      at: iso(start + day),
      matches: [1, 2].map((line) => ({
        path: file,
        ref: ids[0],
        line,
        laterRef: ids[2],
        laterLine: line + 1,
      })),
    },
  ]);
  assert.doesNotMatch(JSON.stringify(sameTestFixes), /private case|cost|precision/);
  const compact = run(...flags, "--summary");
  assert.equal(compact.status, 0, compact.stderr);
  assert.equal(JSON.parse(compact.stdout).outcomes.sameTestFixes, 1);
  const text = run(...flags, "--all");
  assert.equal(text.status, 0, text.stderr);
  assert.ok(text.stdout.includes("git:" + ids[2]));
  const html = run(...flags, "--html");
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /id="sameTestFixes"/);
  const embedded = JSON.parse(html.stdout.match(/<script[^>]*id="report"[^>]*>(.*?)<\/script>/s)![1]!);
  assert.deepEqual(embedded.outcomes.sameTestFixes, sameTestFixes);
});

test("same-test identity requires a unique static changed registration, runner, suite boundaries and exact path", (t) => {
  const suite = (name: string, body: string) => "describe('" + name + "',()=>{" + body + "});";
  const tests = (i: number) => ({
    "a.test.ts": spec(i === 2 ? 1 : i),
    "b.test.ts": spec(i === 1 ? 0 : i),
    "unrelated.ts": spec(i),
    "other.test.ts": suite("basket", spec(i === 2 ? 1 : i)) + suite("cart", spec(i === 1 ? 0 : i)),
    "nested.test.ts": suite("a > b", spec(i === 2 ? 1 : i)) + suite("a", suite("b", spec(i === 1 ? 0 : i))),
    "runner.spec.ts": "import {it} from '" + (i === 2 ? "@rstest/core" : "vitest") + "';" + spec(i),
    "duplicate.test.ts": spec(i) + spec(7),
    "dynamic.test.ts": spec(i).replace("'total'", "title"),
    "parameter.test.ts": spec(i).replace("it(", "it.each([1])("),
    "conditional.test.ts": "if(flag) " + spec(i),
    "mock.test.ts": "function it(){};" + spec(i),
    "trivia.test.ts": i === 2 ? "/* fixed */\n" + spec(1).replaceAll("'", '"') : spec(i),
  });
  const { run, row } = fixture(t, [
    [-1, "base", tests(0)],
    [0, "ship", tests(1)],
    [1, "repair totals", tests(2)],
    [day, "end"],
  ]);
  assert.deepEqual(run([row(1)]).sameTestFixes, []);
});

test("a later repair follows only the last individual test edit and stops at unsupported or ambiguous evidence", (t) => {
  const files = (n: number) => ({
    [file]: spec(n),
    "binary.test.ts": spec(n),
    "bad.test.ts": spec(n),
    "ambiguous.test.ts": spec(n),
  });
  const { ids, run, row } = fixture(t, [
    [0, "first", files(1)],
    [1, "second", { [file]: spec(2) }],
    [
      60,
      "housekeeping",
      { "binary.test.ts": "\0test", "bad.test.ts": "it('bad',", "ambiguous.test.ts": spec(1) + spec(4) },
    ],
    [70, "update", { "binary.test.ts": spec(1), "bad.test.ts": spec(1), "ambiguous.test.ts": spec(1) }],
    [80, "fix: correct", files(3)],
    [90, "hotfix: correct again", files(4)],
    [day + 2, "end"],
  ]);
  assert.deepEqual(run().sameTestFixes, []);
  const hits = run([row(0), row(1)]).sameTestFixes!;
  assert.deepEqual(
    hits.map((p) => [p.commit, p.source, p.matches.map((m) => m.path)]),
    [[ids[1], "git:" + ids[4], [file]]],
  );
});

test("a removed test must be restored exactly and links to its parent version", (t) => {
  const { ids, row, run } = fixture(t, [
    [-1, "base", { [file]: spec(1) + spec(2, "shipping") }],
    [0, "remove", { [file]: null }],
    [1, "restore checks", { [file]: "\n" + spec(1) + spec(9, "shipping") }],
    [day, "end"],
  ]);
  assert.deepEqual(run([row(1)]).sameTestFixes![0]!.matches, [
    { path: file, ref: ids[0], line: 1, laterRef: ids[2], laterLine: 2 },
  ]);
});

test("same-test candidates require mature follow-up, later timestamps and an uninterrupted chain", (t) => {
  const { run, row } = fixture(t, [
    [0, "start", { [file]: spec(1) }],
    [99, "fix: same test", { [file]: spec(2) }],
    [day, "end"],
  ]);
  assert.equal(run().sameTestFixes?.length, 1);
  assert.deepEqual(run([row(0)], { through: iso(start + day - 1), events: [] }).sameTestFixes, []);
  assert.deepEqual(run([{ ...row(0), skipped: ["partial"] }]).sameTestFixes, []);
  for (const delay of [0, day + 1]) {
    const trial = fixture(t, [
      [0, "start", { [file]: spec(1) }],
      [delay, "fix again", { [file]: spec(2) }],
      [day + 2, "end"],
    ]);
    assert.deepEqual(trial.run().sameTestFixes, []);
  }
  const gap = fixture(t, [
    [0, "start", { [file]: spec(1) }],
    [-1, "earlier clock", { [file]: spec(2) }],
    [2, "repair cost", { [file]: spec(3) }],
    [day, "end"],
  ]);
  assert.deepEqual(gap.run().sameTestFixes, []);
});

test("an explicit Git reference takes priority over the same-test lead for the same repair only", (t) => {
  const { run, row, ids } = fixture(t, [
    [0, "one", { [file]: spec(1) }],
    [1, "two", { "check.test.ts": spec(1) }],
    [2, "fix: regression introduced by #10", { [file]: spec(2), "check.test.ts": spec(2) }],
    [day + 1, "end"],
  ]);
  const first = { ...row(0), factory: { id: null, version: null, source: "unknown" as const, pr: 10 } };
  const result = run([first, row(1)]);
  assert.equal(result.records[0]!.events[0]?.confidence, "probable");
  assert.equal(result.records[0]!.events[0]?.source, "git:" + ids[2]);
  assert.deepEqual(
    result.sameTestFixes?.map((p) => p.commit),
    [ids[1]],
  );
});

test("explicit claims, reviews and dismissals via Git or a matching GitHub PR supersede test-only leads", (t) => {
  const { run, ids } = fixture(t, [
    [0, "ship", { [file]: spec(1) }],
    [5, "fix: value", { [file]: spec(2) }],
    [day, "end"],
  ]);
  const through = iso(start + day);
  const github = {
    hostname: "code.example.org",
    repository: "org/shop",
    through,
    pullRequests: [
      { number: 1, title: "ship", mergeCommit: { oid: ids[0] }, mergedAt: iso(start) },
      { number: 2, title: "fix: value", mergeCommit: { oid: ids[1] }, mergedAt: iso(start + 5) },
    ],
    issues: [],
  };
  const event = {
    commit: ids[0],
    kind: "fix",
    at: iso(start + 5),
    source: "github:code.example.org/org/shop#2",
  };
  const dismissed = run(undefined, { through, events: [{ ...event, confidence: "dismissed" }] }, github);
  assert.deepEqual(dismissed.sameTestFixes, []);
  assert.deepEqual(dismissed.records[0]!.observed, []);
  const confirmed = run(undefined, {
    through,
    events: [{ ...event, source: "git:" + ids[1], confidence: "confirmed" }],
  });
  assert.deepEqual(confirmed.sameTestFixes, []);
  assert.equal(confirmed.records[0]!.events.length, 1);
  assert.ok(confirmed.records[0]!.observed.includes("defect"));
  github.pullRequests[1]!.title = "fix: regression introduced by #1";
  const claimed = run(undefined, undefined, github);
  assert.deepEqual(claimed.sameTestFixes, []);
  assert.equal(claimed.records[0]!.events.length, 1);
  assert.ok(!claimed.records[0]!.observed.includes("defect"));
});
