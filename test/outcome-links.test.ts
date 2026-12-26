import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { history, iso, revisionWindow } from "../src/audit/history.js";
import { gitOutcomeLinks } from "../src/audit/outcome-links.js";
import { trackOutcomes } from "../src/audit/outcomes.js";
import { git, temporary } from "../src/source.js";

const start = 1_800_000_000;
function repository(t: TestContext) {
  const temp = temporary("links");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  let n = 0;
  function add(offset: number, body: string, ...parents: string[]) {
    const ref = "refs/heads/change-" + ++n;
    const record =
      "commit " +
      ref +
      "\ncommitter Private <user@example.invalid> " +
      (start + offset) +
      " +0000\n" +
      "data " +
      Buffer.byteLength(body) +
      "\n" +
      body +
      "\n" +
      parents.map((sha, i) => (i ? "merge " : "from ") + sha + "\n").join("") +
      "\ndone\n";
    git(repo, ["fast-import", "--quiet"], Buffer.from(record));
    return git(repo, ["rev-parse", ref]).toString().trim();
  }
  return { repo, add };
}

test("outcomes and SHA ranges use raw seconds even with a non-UTF-8 log setting", (t) => {
  const { repo, add } = repository(t);
  const from = 86_400,
    to = from + 10;
  const base = add(from - start - 1, "base");
  const commit = add(from - start, "ship", base);
  const tip = add(to - start, "Revert " + commit, commit);
  git(repo, ["config", "i18n.logOutputEncoding", "UTF-16"]);
  assert.deepEqual(revisionWindow(repo, tip, base).window, { from, to, after: base });
  assert.deepEqual(revisionWindow(repo, tip, tip).window, { from: to, to, after: tip });
  const rows = history(repo, tip, { from: 0, to: 0, after: base }).rows;
  assert.deepEqual(
    rows.map((c) => c.commit),
    [commit, tip],
  );
  assert.equal(history(repo, tip, { from, to }).rows.length, 2);
  const matches = gitOutcomeLinks(repo, tip, from, to, [{ commit }]);
  assert.deepEqual(
    matches.map((e) => e.at),
    [iso(to)],
  );
  const results = trackOutcomes(repo, tip, { from, to }, [], { days: 1, git: true });
  assert.equal(results.through, iso(to));
});

test("a changed decoded time inside the window cannot distort the audit or outcome links", (t) => {
  const { repo, add } = repository(t);
  const base = add(0, "ship");
  const utf7 = (text: string) =>
    "+" + Buffer.from(text, "utf16le").swap16().toString("base64").replace(/=+$/, "") + "-";
  const author = "Z" + utf7("\ncommitter Y <y@example.invalid> 5 -0100\n");
  const subject = utf7("\u00e9");
  const tipTime = start + 10;
  const record =
    "commit refs/heads/main\ncommitter " +
    author +
    " <ci@example.invalid> " +
    tipTime +
    " -0100\nencoding UTF-7\ndata " +
    subject.length +
    "\n" +
    subject +
    "\nfrom " +
    base +
    "\n\ndone\n";
  git(repo, ["fast-import", "--quiet"], Buffer.from(record));
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  assert.deepEqual(window, { from: tipTime, to: tipTime, after: base });
  const decoded = git(repo, ["log", "-1", "--encoding=UTF-8", "--format=%s", tip]).toString().trim();
  if (decoded !== "\u00e9") return t.skip("this Git cannot convert UTF-7");
  const wide = { from: 0, to: tipTime };
  assert.throws(() => history(repo, tip, wide), /unsupported-commit-encoding/);
  assert.throws(() => history(repo, tip, window), /unsupported-commit-encoding/);
  assert.throws(
    () => gitOutcomeLinks(repo, tip, wide.from, wide.to, [{ commit: base }]),
    /unsupported-commit-encoding/,
  );
});

test("explicit rollback links are distinct from defects and contain no raw Git text", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "introduce feature");
  const first = add(
    1,
    'Revert "introduce feature"\n\nThis reverts commit ' + commit + ".\n\nPrivate details.",
    commit,
  );
  const second = add(
    2,
    "fix: restore prior design\n\nRevert " + commit + " (#51). Restore old behavior.",
    first,
  );
  const third = add(3, "Revert #51", second);
  const targets = [{ commit, pr: 51 }];
  const links = gitOutcomeLinks(repo, third, start, start + 3, targets);
  assert.deepEqual(
    links,
    [first, second, third].map((id, i) => ({
      commit,
      at: iso(start + 1 + i),
      source: "git:" + id,
      kind: "revert",
      confidence: i === 2 ? "probable" : "confirmed",
    })),
  );
  assert.doesNotMatch(JSON.stringify(links), /Private|user@example|feature/);
  assert.deepEqual(gitOutcomeLinks(repo, third, start, start + 1, targets), links.slice(0, 1));
  assert.deepEqual(gitOutcomeLinks(repo, third, start + 4, start + 5, targets), []);
});

test("causal fixes stay provisional and combine duplicate SHA and PR references", (t) => {
  const { repo, add } = repository(t);
  const commit = add(0, "ship (#11)");
  const one = add(
    1,
    "fix(ui): replace incorrect state\n\nFollow-up to #11.\nA regression introduced by #11.\nCaused by " +
      commit +
      ".",
    commit,
  );
  const two = add(2, "fix: preserve reply\n\nBisected to " + commit.slice(0, 12) + " (#11).", one);
  const three = add(3, "fix: retries\n\nThe test introduced by PR #11 has been adjusted.", two);
  const four = add(4, "fix: extra validation\n\nFollow-up to #11.", three);
  const five = add(5, "fix: stop double saving\n\nRoot cause: " + commit + ".", four);
  const links = gitOutcomeLinks(repo, five, start, start + 5, [{ commit, pr: 11 }]);
  assert.deepEqual(
    links.map((e) => [e.source, e.kind, e.confidence]),
    [
      ["git:" + one, "fix", "probable"],
      ["git:" + two, "fix", "probable"],
      ["git:" + three, "fix", "possible"],
      ["git:" + four, "rework", "possible"],
      ["git:" + five, "fix", "probable"],
    ],
  );
  assert.ok(links.every((e) => e.commit === commit));
});

test("ignore quotes, examples, negations, bare issues, side branches and nested squashes", (t) => {
  const { repo, add } = repository(t);
  const commit = add(1, "fix: regression from #11");
  const side = add(2, "Revert " + commit, commit);
  const main = add(
    3,
    "fix: fix installation (#11)\n\n" +
      [
        "Fixes #11. See also " + commit + ".",
        "Not caused by #11.",
        "Regression introduced by other/project#11.",
        "Bisected to fffffff (#11).",
        "Revert " + commit.slice(0, 12),
        "Revert " + commit + " if needed.",
        "> This reverts commit " + commit + ".",
        "~~~",
        "Revert " + commit,
        "~~~",
        "    Revert " + commit,
        "* fix(ui): history from the topic branch",
        "This reverts commit " + commit + ".",
      ].join("\n"),
    commit,
  );
  const head = add(4, "Merge topic", main, side);
  assert.deepEqual(gitOutcomeLinks(repo, head, start, start + 4, [{ commit, pr: 11 }]), []);
});

test("references must follow a known landing in first-parent order and committer time", (t) => {
  const { repo, add } = repository(t);
  const past = add(0, "fix: regression introduced by #23");
  const commit = add(2, "ship", past);
  const tied = add(2, "Revert " + commit, commit);
  const older = add(1, "Revert " + commit, tied);
  const targets = [{ commit, pr: 23 }];
  assert.deepEqual(gitOutcomeLinks(repo, older, start, start + 4, targets), []);
  assert.throws(() => gitOutcomeLinks(repo, older, start + 1, start, targets), /invalid-outcome-window/);
  assert.throws(
    () => gitOutcomeLinks(repo, older, start, start + 4, [...targets, { commit: past, pr: 23 }]),
    /invalid-outcome-target/,
  );
  assert.throws(() => gitOutcomeLinks(repo, "--all", start, start + 4, targets), /invalid-audit-head/);
});

test("on request, a fix or revert that names a recent change counts as a possible follow-up", (t) => {
  const { repo, add } = repository(t);
  const day = 86_400;
  const one = add(0, "Add sessions (#1)");
  const two = add(day, "Rename a flag (#2)", one);
  const fix = add(2 * day, "fix: expire sessions (#3)\n\nMissed in #1. See also other/project#2.", two);
  const plain = add(3 * day, "Describe sessions (#4)\n\nBuilds on #1 and #2.", fix);
  const merge = add(4 * day, "Merge pull request #5 from team/flag\n\nRevert the flag from #2", plain);
  const head = add(30 * day, "fix: typo in #1 (#6)", merge);
  const targets = [one, two, fix, plain, merge, head].map((commit, i) => ({ commit, pr: i + 1 }));
  const find = (mentions?: boolean) =>
    gitOutcomeLinks(repo, head, start, start + 30 * day, targets, mentions).map((e) => [
      e.source,
      e.commit,
      e.kind,
      e.confidence,
    ]);
  assert.deepEqual(find(true), [
    ["git:" + fix, one, "rework", "possible"],
    ["git:" + merge, two, "rework", "possible"],
  ]);
  assert.deepEqual(find(), []);
});
