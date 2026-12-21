import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { githubOutcomeLinks, parseGitHubOutcomes } from "../src/audit/github-outcomes.js";
import { iso } from "../src/audit/history.js";
import { outcomeOptions, trackOutcomes } from "../src/audit/outcomes.js";
import { git, temporary } from "../src/source.js";

const start = 1_800_000_000;
const day = 86_400;
const window = { from: start, to: start };
const date = (n: number) => iso(start + n);
const through = date(31 * day);
const snapshot = { repository: "Example/project", branch: "main", through, issues: [], pullRequests: [] };
const sha = "a".repeat(40);
const landing = (commit = sha) => ({
  commit,
  committedAt: date(0),
  work: "source",
  findings: [],
  skipped: [],
  factory: { id: null, version: null, source: "unknown" as const, pr: 11 },
});
const issue = (number: number, title: string, body = "") => ({
  number,
  title,
  body,
  createdAt: date(1),
  lastEditedAt: null,
});
const pr = (number: number, oid: string, n: number, title: string, body = "") => ({
  number,
  title,
  body,
  mergedAt: date(n),
  mergeCommit: { oid },
  baseRefName: "main",
});

function repository(t: TestContext) {
  const temp = temporary("github-outcomes");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  let i = 0;
  const add = (n: number, message: string, parent?: string) => {
    const ref = "refs/heads/changes-" + ++i;
    const record =
      "commit " +
      ref +
      "\ncommitter Dev <dev@example.invalid> " +
      (start + n) +
      " +0000\ndata " +
      Buffer.byteLength(message) +
      "\n" +
      message +
      "\n" +
      (parent ? "from " + parent + "\n" : "") +
      "\ndone\n";
    git(repo, ["fast-import", "--quiet"], Buffer.from(record));
    return git(repo, ["rev-parse", ref]).toString().trim();
  };
  return { repo, add };
}

test("enterprise references stay scoped to their own host and repository", () => {
  const hostname = "tenant.ghe.com";
  const issues = [
    issue(12, "Broken by https://tenant.ghe.com/example/project/pull/11"),
    issue(13, "Broken by https://github.com/example/project/pull/11"),
    issue(14, "Broken by https://tenant.ghe.com.invalid/example/project/pull/11"),
    issue(15, "Broken by [#11](https://tenant.ghe.com/example/project/pull/11)"),
    issue(16, "Broken by https://tenant.ghe.com/other/project/pull/11"),
    issue(17, "Broken by #11"),
    issue(18, "Broken by [#11](https://github.com/example/project/pull/11)"),
  ];
  const report = trackOutcomes(
    "",
    "",
    window,
    [landing()],
    outcomeOptions(undefined, false, undefined, { ...snapshot, hostname, issues }),
  );
  assert.equal(report.github?.hostname, hostname);
  assert.deepEqual(
    report.records[0]!.events.map((e) => e.source),
    [12, 15, 17].map((n) => "github:" + hostname + "/Example/project#" + n),
  );
  assert.throws(() => parseGitHubOutcomes({ ...snapshot, hostname: "host.example/other" }));
});

test("local PR references, qualified URLs and full SHA identify provisional reports without leaking text", () => {
  const issues = [
    issue(12, "Regression from PR #11", "Bisected to " + sha + ".\nPrivate reporter name"),
    issue(13, "Unexpected crash", "Broken by https://github.com/example/PROJECT/pull/11."),
    issue(14, "A bug introduced in commit " + sha.toUpperCase()),
    issue(15, "Example/project#11 broke search"),
    issue(16, "Regression in https://github.com/Example/project/commit/" + sha),
  ];
  const report = trackOutcomes(
    "",
    "",
    window,
    [landing()],
    outcomeOptions(undefined, false, undefined, { ...snapshot, issues }),
  );
  assert.deepEqual(
    report.records[0]!.events,
    issues.map((row) => ({
      commit: sha,
      at: row.createdAt,
      kind: "regression",
      confidence: "probable",
      source: "github:Example/project#" + row.number,
    })),
  );
  assert.deepEqual(report.records[0]!.observed, ["reported"]);
  assert.equal(report.overall.assessed, 0);
  assert.equal(report.overall.recent.counts.reported, 1);
  assert.equal(report.overall.recent.counts.defect, 0);
  assert.doesNotMatch(JSON.stringify(report), /Private reporter|Unexpected crash|Bisected/);
});

test("ignore foreign, abbreviated, negated, quoted, stale and ordinary references", () => {
  const body = [
    "Fixes #11",
    "Closes PR #11",
    "See also #11",
    "Regression in other/project#11",
    "Regression from https://github.com/other/project/pull/11",
    "Regression in https://evil.example/github.com/Example/project/pull/11",
    "Regression in https://github.com/Example/project/issues/11",
    "Not caused by #11.",
    "Was this caused by #11?",
    "Pre-existing regression in #11",
    "Broken by #110.",
    "Regression in #11abc",
    "Bisected to " + sha.slice(0, 12),
    "Regression in " + sha + "a",
    "Regression in " + sha.slice(0, 39) + "b",
    "> Regression from #11",
    "    Regression from #11",
    '"Regression in #11"',
    "\x60Regression in #11\x60",
    "~~~txt",
    "Caused by #11",
    "~~~",
    "<!--",
    "Regression in #11",
    "-->",
    "<blockquote>",
    "Regression in #11",
    "</blockquote>",
  ].join("\n");
  const feed = parseGitHubOutcomes({
    ...snapshot,
    issues: [
      issue(12, "Ordinary report", body),
      { ...issue(13, "Regression from #11"), createdAt: date(-1) },
      { ...issue(14, "Regression from #11"), createdAt: date(0) },
      { ...issue(15, "Regression from #11"), lastEditedAt: date(20) },
      { ...issue(16, "Regression from #11"), createdAt: date(11) },
    ],
  });
  assert.deepEqual(githubOutcomeLinks("", "", start, start + 10, [{ ...landing(), pr: 11 }], feed), []);
});

function issueClaims(bodies: string[]) {
  const data = parseGitHubOutcomes({
    ...snapshot,
    issues: bodies.map((body, i) => issue(100 + i, "Upload fails", body)),
  });
  return githubOutcomeLinks("", "", start, start + 60, [{ ...landing(), pr: 11 }], data);
}

test("exact causal links survive inline identifiers, typed references and Markdown", () => {
  const bodies = [
    "The \x60retry()\x60 regression was introduced by [PR #11](https://github.com/example/project/pull/11).",
    "Bisected to <https://github.com/EXAMPLE/project/commit/" + sha + ">.",
    "Regression in pull request 11 when uploading \x60notes.txt\x60.",
    "[the retry change](https://github.com/Example/project/pull/11) broke uploads.",
    "An error introduced in PR #11 affects \x60save()\x60.",
    "Regression in [PR 11](/Example/project/pull/11).",
    "The uploader's regression from #11 is reproducible.",
  ];
  const hits = issueClaims(bodies);
  assert.equal(hits.length, bodies.length);
  assert.ok(hits.every((e) => e.kind === "regression" && e.confidence === "probable"));
});

test("timing and descriptions of changes are review leads only, even on unambiguous targets", () => {
  const bodies = [
    "Uploads fail since #11.",
    "After merging PR #11, the service silently drops files.",
    "Since [#11](https://github.com/example/project/pull/11), the server returns 503.",
    "The cache added in #11 throws on a cold start.",
    "The new code in PR #11 rejected valid invoices.",
    "The \x60parse\x60 function (introduced by #11) times out on empty files.",
    "#11 moved the exporter into another package. Now the nightly job fails.",
    "The patch added retry handling (#11), but imports now fail.",
    "Since #11, uploads fail.",
    "After " + sha + ", importing the module hangs.",
  ];
  const hits = issueClaims(bodies);
  assert.equal(hits.length, bodies.length);
  assert.ok(hits.every((e) => e.kind === "regression" && e.confidence === "possible"));
  const issues = bodies.map((body, i) => issue(100 + i, "Upload fails", body));
  const report = trackOutcomes(
    "",
    "",
    window,
    [landing()],
    outcomeOptions("2", false, undefined, { ...snapshot, issues }),
  );
  assert.deepEqual(report.records[0]!.observed, []);
  assert.equal(report.overall.assessed, 0);
});

test("a failure elsewhere, a quoted claim or an ambiguous change is insufficient", () => {
  const bodies = [
    "Since #11 we log requests.",
    "Since #11 we log requests. The database fails nightly.",
    "The cache failed. After PR #11 we record hits.",
    "The bug was fixed after #11.",
    "After #11, uploads still fail.",
    "The pre-existing upload failure persists after #11.",
    "After #11, bad requests fail closed.",
    "After #11, bad requests are intentionally rejected.",
    "After #11, invalid addresses are rejected.",
    "After #11, CI should fail on regressions.",
    "An existing failure was unrelated to the change in #11.",
    "Since #11 and #12, importing the module fails.",
    "Fixes #11. Uploads now fail on Linux.",
    "Closes PR #11. Import fails.",
    "Regression in issue #11.",
    "After issue #11, uploads fail.",
    "Regression caused by [#11](https://github.com/elsewhere/project/pull/11).",
    "Regression caused by [#12](https://github.com/example/project/pull/11).",
    "Regression from [PR 12](/Example/project/pull/11).",
    "Regression from [other/project#11](/Example/project/pull/11).",
    "Bug introduced by [not #11](https://github.com/example/project/pull/11).",
    "Regression from [11](/other/project/pull/11).",
    "\x60not\x60 caused by #11.",
    "other/project PR 11 broke search.",
    "other/project: PR 11 broke search.",
    "Regression from PR 11 in other/project.",
    "After commit " + sha.slice(0, 12) + ", uploads fail.",
    "Since [the change](/Example/project/commit/" + sha.slice(0, 12) + "), uploads fail.",
    "Regression in [#11](https://github.com/example/project/issues/11).",
    "Since [#11](https://other.example/pull/11), uploads fail.",
    "Since other/project#11, uploads fail.",
    "The logs say \x60since #11 uploads fail\x60.",
    "\x60#11\x60 broke uploads.",
    "> After #11 uploads fail.",
    "~~~text\nAfter #11 uploads fail\n~~~",
    "After #11, \x60throw new Error('failed')\x60 is documented.",
    "The comment said “since #11 uploads fail”.",
    "After #11 we fixed a crash.",
    "Regression from #11 was ruled out.",
    "Is it a regression from #11?",
    "Since #11, the \x60upload\x60 may fail.",
  ];
  assert.deepEqual(issueClaims(bodies), []);
});

test("repair PRs preserve the strongest direct claim and distinguish temporal from explicit causes", (t) => {
  const { repo, add } = repository(t);
  const origin = add(0, "start");
  const typed = add(1, "a", origin);
  const after = add(2, "b", typed);
  const cause = add(3, "c", after);
  const generic = add(4, "d", cause);
  const feed = parseGitHubOutcomes({
    ...snapshot,
    pullRequests: [
      pr(11, origin, 0, "Start"),
      pr(12, typed, 1, "Fixes [PR #11](https://github.com/Example/project/pull/11)"),
      pr(13, after, 2, "Fix storage", "After #11, the \x60stage\x60 command crashes on Linux."),
      pr(14, cause, 3, "Fix uploads", "Since #11, uploads fail.\nBisected to #11.\nFollow-up to #11."),
      pr(15, generic, 4, "Fixes #11", "Closes #11. This fixes broken uploads."),
    ],
  });
  const links = githubOutcomeLinks(repo, generic, start, start + 10, [landing(origin)], feed);
  assert.deepEqual(
    links.map((e) => [e.source, e.kind, e.confidence]),
    [
      ["github:Example/project#12", "fix", "possible"],
      ["github:Example/project#13", "fix", "possible"],
      ["github:Example/project#14", "fix", "probable"],
    ],
  );
});

test("only later first-parent PRs on the selected branch can claim fixes, rollbacks and follow-ups", (t) => {
  const { repo, add } = repository(t);
  const origin = add(0, "land");
  const side = add(1, "side", origin);
  const tied = add(0, "tied", origin);
  const fix = add(2, "repair", tied);
  const revert = add(3, "back", fix);
  const next = add(4, "follow", revert);
  const vague = add(5, "fix", next);
  const other = add(6, "other", vague);
  const head = add(7, "close", other);
  const pullRequests = [
    pr(11, origin, 0, "Original change"),
    pr(12, side, 1, "revert PR #11"),
    pr(13, tied, 1, "revert PR #11"),
    pr(14, fix, 2, "fix(ui): correct checkbox", "Follow-up to #11.\nBug introduced by PR #11."),
    pr(15, revert, 3, "Revert PR #11"),
    pr(16, next, 4, "Follow-up to https://github.com/Example/project/pull/11"),
    pr(17, vague, 5, "Fixes PR #11"),
    { ...pr(18, other, 6, "Revert PR #11"), baseRefName: "release" },
    pr(19, head, 7, "Fixes #11", "Closes #11"),
  ];
  const feed = parseGitHubOutcomes({ ...snapshot, pullRequests });
  const links = githubOutcomeLinks(repo, head, start, start + 10, [landing(origin)], feed);
  assert.deepEqual(
    links.map((e) => [e.source, e.kind, e.confidence]),
    [
      ["github:Example/project#14", "fix", "probable"],
      ["github:Example/project#15", "revert", "probable"],
      ["github:Example/project#16", "rework", "possible"],
      ["github:Example/project#17", "fix", "possible"],
    ],
  );
});

test("Git and GitHub references to one fix share a review key, including dismissal and promotion", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "ship");
  const later = add(day, "fix: regression from #11", commit);
  const tip = add(32 * day, "observation", later);
  const github = { ...snapshot, pullRequests: [pr(12, later, day, "Fix regression from #11")] };
  const run = (events: unknown[]) =>
    trackOutcomes(
      repo,
      tip,
      window,
      [landing(commit)],
      outcomeOptions("30", true, { through, events }, github),
    );
  const found = run([]).records[0]!.events;
  assert.equal(found.length, 1);
  assert.equal(found[0]!.source, "git:" + later);
  const review = { ...found[0], source: "github:Example/project#12", confidence: "dismissed" };
  const dismissed = run([review]);
  assert.equal(dismissed.excluded.dismissed, 1);
  assert.deepEqual(dismissed.records[0]!.events, []);
  const confirmed = run([{ ...review, confidence: "confirmed" }]);
  assert.equal(confirmed.records[0]!.events.length, 1);
  assert.equal(confirmed.overall.assessed, 1);
  assert.throws(() => run([review, found[0]]), /duplicate-outcome-event/);
});

test("GitHub observation obeys the earliest cutoff and equal follow-up horizon", () => {
  const github = {
    ...snapshot,
    from: date(0),
    through: date(2 * day),
    issues: [
      { ...issue(12, "Regression from #11"), createdAt: date(day) },
      { ...issue(13, "Regression from #11"), createdAt: date(day + 1) },
      { ...issue(14, "Regression from #11"), lastEditedAt: date(day + 1) },
    ],
  };
  const run = (days: string, raw?: unknown) =>
    trackOutcomes("", "", window, [landing()], outcomeOptions(days, false, raw, github));
  const mature = run("1");
  assert.equal(mature.excluded.outside, 1);
  assert.equal(mature.overall.recent.counts.reported, 1);
  assert.equal(mature.records[0]!.events.length, 1);
  assert.equal(run("3").excluded.pending, 1);
  const early = run("1", { through: date(day - 1), events: [] });
  assert.equal(early.excluded.pending, 1);
  assert.equal(early.records[0]!.events.length, 0);
});

test("bad exports and conflicting target mappings fail closed", () => {
  const pull = pr(11, sha, 0, "Land");
  for (const edits of [
    { through: "yesterday" },
    { from: date(32 * day) },
    { repository: "foreign" },
    { repository: "example/.." },
    { pullRequests: [{ ...pull, mergedAt: null }] },
    { pullRequests: [pull, { ...pull, number: 12 }] },
    { pullRequests: [pull], issues: [issue(11, "Duplicate")] },
    { issues: [{ ...issue(12, "No"), lastEditedAt: "today" }] },
  ])
    assert.throws(
      () => outcomeOptions("30", false, undefined, { ...snapshot, ...edits }),
      /github-outcome/,
    );
  const check = (extra: object) =>
    trackOutcomes(
      "",
      "",
      window,
      [landing()],
      outcomeOptions("30", false, undefined, { ...snapshot, ...extra }),
    );
  assert.throws(() => check({ from: date(1) }), /incomplete-github-outcome-window/);
  assert.throws(() => check({ issues: [issue(11, "Wrong type")] }), /conflicting-github-outcome-target/);
  assert.throws(
    () => check({ pullRequests: [pr(11, "b".repeat(40), 1, "Wrong SHA")] }),
    /conflicting-github-outcome-target/,
  );
});

test("linked issue closures generate a separate review list and never certify a defect", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "ship");
  const side = add(4, "other branch", commit);
  const tip = add(6, "new work", commit);
  const report = trackOutcomes(
    repo,
    tip,
    window,
    [landing(commit)],
    outcomeOptions("30", false, undefined, {
      ...snapshot,
      issues: [
        issue(12, "Behavior changed", "See #11, also PR #11."),
        issue(13, "See PR #11"),
        issue(14, "See #11"),
        issue(15, "See other/project PR 11"),
        issue(16, "See #11"),
        issue(17, "See #11"),
        { ...issue(18, "See #11"), lastEditedAt: date(31 * day) },
      ],
      pullRequests: [
        pr(19, side, 4, "Fixes #14"),
        pr(
          20,
          tip,
          6,
          "Feature",
          "Fixes #12\nCloses example/PROJECT#12\nResolves https://github.com/example/project/issues/13\nFixes #15\nFixes other/project#16\n> Fixes #17\nCloses #18",
        ),
      ],
    }),
  );
  assert.deepEqual(
    report.github?.issueTrails,
    [12, 13].map((issue) => ({ commit, pr: 11, issue, closingPR: 20 })),
  );
  assert.deepEqual(report.records[0]!.events, []);
  assert.equal(report.overall.assessed, 0);
  assert.equal(report.overall.recent.counts.reported, 0);
  assert.doesNotMatch(JSON.stringify(report), /Behavior changed/);
});

test("issue trails honor the pinned window, edits, eligibility and prior review", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "ship");
  const tip = add(2 * day, "fix", commit);
  const fix = pr(15, tip, 2 * day, "Fixes #13");
  const entry = issue(13, "Review #11");
  const run = (updates = {}, ticket = entry, days = "30", events: unknown[] = [], skipped: string[] = []) =>
    trackOutcomes(
      repo,
      tip,
      window,
      [{ ...landing(commit), skipped }],
      outcomeOptions(
        days,
        false,
        { through, events },
        {
          ...snapshot,
          issues: [ticket],
          pullRequests: [{ ...fix, ...updates }],
        },
      ),
    ).github!.issueTrails;
  assert.equal(run().length, 1);
  assert.deepEqual(run({ lastEditedAt: date(30 * day + 1) }), []);
  assert.deepEqual(run({ mergedAt: date(1) }), []);
  assert.deepEqual(run({}, issue(13, "After #11", ""), "1"), []);
  assert.deepEqual(run({}, issue(13, "See #11"), "32"), []);
  assert.deepEqual(run({}, issue(13, "See #11"), "30", [], ["skipped"]), []);
  assert.deepEqual(run({}, { ...entry, createdAt: date(3 * day) }), []);
  for (const [source, kind] of [
    ["github:Example/project#13", "regression"],
    ["git:" + tip, "fix"],
  ]) {
    assert.deepEqual(
      run({}, entry, "30", [{ commit, source, at: date(day), kind, confidence: "dismissed" }]),
      [],
    );
  }
});

test("host-qualified claims, closing links and review sources stay on the selected server", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "ship"),
    tip = add(10, "repair", commit);
  const hostname = "git.example.org";
  const root = "https://" + hostname + "/Example/project";
  const data = {
    ...snapshot,
    hostname,
    issues: [
      issue(12, "Regression from " + root + "/pull/11"),
      issue(13, "Regression from https://github.com/Example/project/pull/11"),
      issue(14, "Broken by [PR #11](/Example/project/pull/11)"),
      issue(15, "Regression in <" + root + "/commit/" + commit + ">"),
      issue(16, "Regression in https://gitXexampleXorg/Example/project/pull/11"),
      issue(17, "See " + root + "/pull/11"),
    ],
    pullRequests: [pr(18, tip, 10, "Fixes " + root + "/issues/17")],
  };
  const run = (feed?: unknown) =>
    trackOutcomes(repo, tip, window, [landing(commit)], outcomeOptions("30", false, feed, data));
  const r = run();
  assert.equal(r.github?.hostname, hostname);
  const prefix = "github:" + hostname + "/Example/project#";
  assert.deepEqual(
    r.records[0]!.events.map((e) => e.source),
    [12, 14, 15].map((n) => prefix + n),
  );
  assert.deepEqual(r.github?.issueTrails, [{ commit, pr: 11, issue: 17, closingPR: 18 }]);
  const dismissed = { ...r.records[0]!.events[0], confidence: "dismissed" };
  assert.equal(run({ through, events: [dismissed] }).records[0]!.events.length, 2);
  assert.equal(
    run({ through, events: [{ ...dismissed, source: "github:Example/project#12" }] }).records[0]!.events
      .length,
    3,
  );
});
