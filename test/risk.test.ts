import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Revision } from "../src/audit/history.js";
import type { OutcomeEvent } from "../src/audit/outcome-links.js";
import { LineError } from "../src/core.js";
import { measure } from "../src/risk/measure.js";
import { followUps } from "../src/risk/memory.js";
import { landings, read } from "../src/risk/patches.js";
import { contentScore, place, risk } from "../src/risk/rank.js";
import { repeats } from "../src/risk/repeats.js";
import { git } from "../src/source.js";
import { project, repository, start, type Change } from "./risk-fixture.js";

const always = { from: 0, to: 4_000_000_000 };
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, actual + " should be " + expected);

test("the measurements still match the ones the weights were fitted to", (t) => {
  const { repo, commits } = repository(t, project);
  const compare = repeats();
  const scores = Array.from(landings(repo, commits), (landing) => {
    const { counts, terms } = measure(landing);
    return contentScore({ ...counts, ...compare(landing.files, terms) }, terms);
  });
  // Computed by the code that fitted the weights. If a change here is meant
  // to alter a score, fit and measure the weights again as well.
  const fitted = [
    -3.354761826829387, -3.4096386513351864, -2.985666158900019, -3.9714122232291893, -4.946172861871532,
    -3.4566844521724476, -2.6199677195443267, -4.254350461371561,
  ];
  assert.equal(scores.length, fitted.length);
  for (const [i, score] of scores.entries()) near(score, fitted[i]!);
});

test("reads merges, renames, links, binary files, odd names and empty changes", (t) => {
  const { repo, commits } = repository(t, [
    {
      message: "one",
      files: { "a b/\ttab.ts": "x\n", image: Buffer.from([0, 1, 2]), "ma\u00f1ana.ts": "y\n" },
    },
    { message: "two", files: { "ma\u00f1ana.ts": "image" }, link: "ma\u00f1ana.ts" },
    { message: "three" },
    { message: "four\n\nbody", files: { "a b/\ttab.ts": null, "late.ts": "z\n" }, merged: true },
    { message: "five", files: { "late.ts": null, "moved.ts": "z\n" } },
  ]);
  // A repository's own settings must not change what is read.
  git(repo, ["config", "log.showRoot", "false"]);
  git(repo, ["config", "diff.noprefix", "true"]);
  git(repo, ["config", "color.ui", "always"]);
  const read = Array.from(landings(repo, commits));
  assert.deepEqual(
    read.map((l) => l.commit),
    commits,
  );
  assert.deepEqual(
    read.map((l) => l.files.map((f) => [f.path, f.added, f.removed, !!f.unreadable])),
    [
      [
        ["a b/\ttab.ts", 1, 0, false],
        ["image", 0, 0, true],
        ["ma\u00f1ana.ts", 1, 0, false],
      ],
      [["ma\u00f1ana.ts", 1, 1, true]],
      [],
      [
        ["a b/\ttab.ts", 0, 1, false],
        ["late.ts", 1, 0, false],
      ],
      [
        ["late.ts", 0, 1, false],
        ["moved.ts", 1, 0, false],
      ],
    ],
  );
  assert.equal(read[3]!.message.trim(), "four\n\nbody");
  assert.match(read[0]!.files[0]!.diff, /\n@@ [^\n]*\n\+x\n/);
});

test("reads a batch in parts if it's too large, and one huge change without its code", (t) => {
  const { repo, commits } = repository(t, project);
  const huge = commits[6]!;
  const sizes: number[] = [];
  const limited = Array.from(
    landings(repo, commits, (from, batch, patch) => {
      sizes.push(batch.length);
      if (patch !== false && batch.includes(huge)) throw new LineError("git-log-failed");
      return read(from, batch, patch);
    }),
  );
  assert.deepEqual(sizes, [8, 4, 4, 2, 2, 1, 1, 1]);
  const whole = Array.from(landings(repo, commits));
  assert.deepEqual(limited.toSpliced(6, 1), whole.toSpliced(6, 1));
  assert.deepEqual(limited[6], { ...whole[6]!, files: whole[6]!.files.map((f) => ({ ...f, diff: "" })) });
  const missing = () => landings(repo, ["f".repeat(40)]).next();
  assert.throws(missing, /git-log-failed/);
});

test("only the last 128 changes count as repeats", () => {
  const compare = repeats();
  const words = (...title: string[]) => ({
    title: new Set(title),
    body: new Set<string>(),
    path: new Set<string>(),
  });
  compare([], words("cache", "key"));
  assert.equal(compare([], words("cache"))["past.title.peak"], 1);
  for (let i = 2; i < 128; i++) compare([], words());
  assert.equal(compare([], words("key"))["past.title.peak"], 1);
  assert.equal(compare([], words("key"))["past.title.peak"], 1);
  for (let i = 0; i < 128; i++) compare([], words());
  assert.equal(compare([], words("cache", "key"))["past.title.peak"], 0);
});

test("a follow-up counts once, near its own files, for later landings only", () => {
  const day = 86_400;
  const paths = [
    ["src/a.ts", "yarn.lock"],
    ["src/b.ts"],
    ["src/a.ts"],
    ["src/a.ts"],
    ["lib/c.ts"],
    ["src/a.ts", "yarn.lock"],
    ["README.md"],
    ["README.md"],
    ["README.md", "src/d.ts"],
    ["README.md"],
  ];
  const rows = paths.map((files, i): Revision => {
    const committedAt = new Date((start + i * 120 * day) * 1000).toISOString();
    return {
      commit: String(i).repeat(40),
      parent: null,
      author: "",
      subject: "change " + i,
      committedAt,
      files: files.map((path) => ({ path, unsupported: false })),
    };
  });
  const event = (from: number, to: number): OutcomeEvent => ({
    commit: rows[to]!.commit,
    at: rows[from]!.committedAt,
    source: "git:" + rows[from]!.commit,
    kind: "rework",
    confidence: "possible",
  });
  const memory = followUps(rows, [event(2, 0), event(3, 0), event(7, 6)]);
  const signals = rows.map((row) => memory.signals.get(row.commit)!);
  const related = (i: number) => memory.related(rows[i]!.commit);
  assert.deepEqual(
    signals.map((s) => s.fileFollowUps > 0),
    [false, false, false, true, false, true, false, false, false, true],
  );
  // Lock files and prose only count in a change that has nothing else, and
  // the second fix for the same change adds nothing.
  near(signals[3]!.fileFollowUps, Math.log1p(Math.exp(-1)));
  near(signals[5]!.fileFollowUps, Math.log1p(Math.exp(-3)));
  near(signals[3]!.worstFolder, Math.log1p(Math.exp(-1)));
  assert.equal(signals[4]!.worstFolder, 0);
  assert.deepEqual(related(2), []);
  assert.deepEqual(related(5), [
    { commit: rows[0]!.commit, files: ["src/a.ts"], followUp: rows[2]!.commit, title: "change 2" },
  ]);
});

test("a rank is the share of earlier changes that scored lower", () => {
  assert.equal(place(1, []), 0.5);
  assert.equal(place(3, [1, 2, 4]), 2.5 / 4);
  assert.equal(place(1, [1, 1, 1]), 0.5);
});

const small = (i: number): Change => ({
  message: "docs: describe step " + i + " (#" + (i + 100) + ")",
  files: { ["docs/step-" + (i % 7) + ".md"]: "Step " + i + "\n" },
});
const session = project[0]!.files!["src/session.ts"] as string;
// Quiet pull requests around a feature, its follow-up and a second large edit,
// and one large commit without a pull request.
const branch: Change[] = [
  ...Array.from({ length: 20 }, (_, i) => small(i)),
  { message: "feat: add sessions (#1)", files: { "src/session.ts": session } },
  {
    message: "fix: expire sessions, missed in #1 (#2)",
    files: { "src/session.ts": session.replace("3600", "60") },
  },
  ...Array.from({ length: 20 }, (_, i) => small(i + 20)),
  { message: "Rewrite the client by hand", files: { "src/client.ts": session } },
  {
    merged: true,
    message: "Merge pull request #3 from team/refresh\n\nRefresh sessions after a failed request",
    files: {
      "src/session.ts": session.replace(/open\(/g, "refresh(").replace("?? null", "|| undefined"),
      "src/client.ts": project[2]!.files!["packages/api/client.ts"]!,
    },
  },
  // Numbers can repeat, for example after a revert and a second attempt.
  { ...small(41), message: "docs: describe the last step (#100)" },
];

test("flags the pull request that stands out and names the earlier follow-up in its files", (t) => {
  const { repo, commits } = repository(t, branch);
  writeFileSync(join(repo, "local.ts"), "never committed");
  const report = risk(repo, "main", { ...always, after: commits[21]! });
  assert.equal(report.tip, commits.at(-1));
  assert.deepEqual(
    report.changes.map((c) => c.commit),
    commits.slice(22),
  );
  assert.deepEqual(
    report.changes.filter((c) => c.flagged).map((c) => [c.commit, c.pr, c.title, c.compared]),
    [[commits[43], 3, "Refresh sessions after a failed request", 42]],
  );
  assert.deepEqual(report.changes[21]!.followUps, [
    {
      commit: commits[20],
      files: ["src/session.ts"],
      followUp: commits[21],
      title: "fix: expire sessions, missed in #1 (#2)",
    },
  ]);
  // The commit without a pull request has nothing of its kind to compare with.
  const direct = report.changes[20]!;
  assert.deepEqual(
    [direct.title, direct.pr, direct.compared, direct.rank],
    ["Rewrite the client by hand", undefined, 0, 0.5],
  );
  // A lower bar flags more, and a window selects by landing time.
  const more = risk(repo, "main", { ...always, after: commits[21]! }, 0.5).changes;
  assert.ok(more.filter((c) => c.flagged).length > 1);
  const last = start + 3600 * branch.length;
  assert.equal(risk(repo, "main", { from: last - 7200, to: last }).changes.length, 3);
  assert.deepEqual(risk(repo, "main", { from: last + 1, to: last + 1 }).changes, []);
});

test("later landings never change an earlier rank", (t) => {
  const { repo, commits } = repository(t, branch);
  const full = risk(repo, "main", always).changes;
  const then = risk(repo, commits[30]!, always).changes;
  assert.equal(full.length, branch.length);
  assert.deepEqual(then, full.slice(0, 31));
});

test("compares with up to 512 changes from the past year, whatever range is asked for", (t) => {
  const note = (i: number, after?: number): Change => ({
    message: "Edit note " + i,
    after,
    files: { ["notes/" + (i % 5) + ".txt"]: "Note " + i + "\n" },
  });
  const { repo, commits } = repository(t, [
    ...Array.from({ length: 10 }, (_, i) => note(i)),
    ...Array.from({ length: 520 }, (_, i) => note(i + 10, i ? 3600 : 400 * 86_400)),
  ]);
  const all = risk(repo, "main", always).changes;
  assert.deepEqual(
    [9, 10, 11, 529].map((i) => all[i]!.compared),
    [9, 0, 1, 512],
  );
  assert.deepEqual(risk(repo, "main", { ...always, after: commits[527]! }).changes, all.slice(528));
});

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, "risk", ...args], { encoding: "utf8" });

test("the command prints a short list, full JSON and clear errors", (t) => {
  const { repo, commits } = repository(t, branch);
  const base = ["--repo", repo, "--after", commits[21]!];
  const text = run(...base);
  assert.equal(text.status, 0, text.stderr);
  assert.match(
    text.stdout,
    /^23 changes, 1 worth a second look\n\n#3 Refresh sessions after a failed request\n/,
  );
  assert.match(text.stdout, /Scores higher than 9\d% of the 42 pull requests before it/);
  assert.match(text.stdout, /Earlier follow-ups in the same files: src\/session\.ts \(1\)\n$/);
  assert.equal(JSON.parse(run(...base, "--json").stdout).changes.length, 23);
  const more = JSON.parse(run(...base, "--above", "50", "--json").stdout);
  assert.equal(more.above, 0.5);
  const recent = run("--repo", repo, "--head", "main", "--since", "2h", "--json");
  assert.equal(JSON.parse(recent.stdout).changes.length, 3);
  for (const [args, error] of [
    [[...base, "--since", "2d"], "choose-since-or-after"],
    [[...base, "--above", "100"], "use-above-0-to-100"],
    [["--repo", repo, "--after", "main"], "after-requires-full-commit-sha"],
  ] as const) {
    const failed = run(...args);
    assert.equal(failed.status, 2);
    assert.equal(JSON.parse(failed.stderr).error, error);
  }
});

test("a shallow clone needs enough history to compare with", (t) => {
  const { repo, commits } = repository(t, branch);
  writeFileSync(join(repo, ".git", "shallow"), commits[25] + "\n");
  assert.throws(() => risk(repo, "main", always), /shallow-audit-window-fetch-more-history/);
});
