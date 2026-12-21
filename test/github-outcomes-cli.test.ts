import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git, temporary } from "../src/source.js";
import { iso } from "../src/audit/history.js";

test("offline GitHub CLI discovers the qualified rollback and separates test weakening from an issue report", (t) => {
  const temp = temporary("github-outcome-cli");
  t.after(() => temp.close());
  const repo = temp.path;
  const start = 1770000000;
  const day = 86400;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const add = (i: number, text: string) => {
    const data = "data " + Buffer.byteLength(text) + "\n" + text + "\n";
    const parent = i ? "from " + git(repo, ["rev-parse", "HEAD"]).toString().trim() + "\n" : "";
    git(
      repo,
      ["fast-import", "--quiet"],
      Buffer.from(
        "commit refs/heads/main\ncommitter Dev <dev@example.invalid> " +
          (start + i * day) +
          " +0000\ndata 4\nwork\n" +
          parent +
          "M 100644 inline a.test.ts\n" +
          data +
          "\ndone\n",
      ),
    );
    return git(repo, ["rev-parse", "HEAD"]).toString().trim();
  };
  const original = "test('sum', () => { expect(add(1,2)).toBe(3) })";
  add(0, original);
  const target = add(1, "test('sum', () => { add(1,2) })");
  const later = add(2, original);
  const feed = join(repo, "github.json");
  const secret = "UNTRUSTED_BODY_MUST_STAY_LOCAL";
  writeFileSync(
    feed,
    JSON.stringify({
      repository: "example/project",
      branch: "main",
      through: iso(start + 31 * day),
      pullRequests: [
        { number: 336, title: "Change tests", mergeCommit: { oid: target }, mergedAt: iso(start + day) },
        {
          number: 337,
          title: 'Revert "Change tests"',
          body: "Reverts Example/Project#336\n" + secret,
          mergeCommit: { oid: later },
          mergedAt: iso(start + 2 * day),
        },
      ],
      issues: [{ number: 338, title: "Regression from PR #336", createdAt: iso(start + 3 * day) }],
    }),
  );
  const run = (...flags: string[]) =>
    spawnSync(
      process.execPath,
      [
        "dist/src/audit-cli.js",
        "--repo",
        repo,
        "--from",
        iso(start + day),
        "--to",
        iso(start + day),
        "--github-outcomes",
        feed,
        ...flags,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  const result = run("--json");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, new RegExp(secret));
  const { outcomes, commits } = JSON.parse(result.stdout);
  assert.equal(commits.length, 1);
  assert.equal(outcomes.overall.total, 1);
  assert.equal(outcomes.overall.sizeBaseline.measured, 1);
  assert.equal(outcomes.records[0].size.lines, 2);
  assert.match(run().stdout, /Size-only Brier score n\/a/);
  assert.equal(outcomes.overall.weakening.reported.weakening.positive, 1);
  assert.equal(outcomes.overall.weakening.defect.weakening.positive, 0);
  assert.equal(outcomes.overall.weakening.revert.weakening.positive, 0);
  const compact = run("--summary");
  assert.equal(compact.status, 0, compact.stderr);
  assert.doesNotMatch(compact.stdout, new RegExp(secret));
  const brief = JSON.parse(compact.stdout).outcomes;
  assert.equal(brief.records, undefined);
  assert.equal(brief.overall.timeline, undefined);
  assert.equal(brief.github.issueTrails, outcomes.github.issueTrails.length);
  assert.deepEqual(brief.overall.weakening, outcomes.overall.weakening);
  assert.deepEqual(brief.holdout, outcomes.holdout);
  assert.deepEqual(
    outcomes.records[0].events.map((e: { kind: string }) => e.kind),
    ["revert", "regression"],
  );
  assert.match(run().stdout, /Test weakening 1\/1 .*other blockers only no data/);
  assert.match(run("--html", "--github", "other/repo").stderr, /github-outcome-repository-mismatch/);
  assert.equal(run("--attribution-only").status, 2);
  {
    const snapshot = JSON.parse(readFileSync(feed, "utf8"));
    snapshot.hostname = "tenant.ghe.com";
    writeFileSync(feed, JSON.stringify(snapshot));
    assert.match(run("--hostname", "github.com").stderr, /github-outcome-hostname-mismatch/);
    const enterprise = run("--review", "--html");
    assert.equal(enterprise.status, 0, enterprise.stderr);
    assert.match(enterprise.stdout, /"hostname":"tenant.ghe.com"/);
    assert.match(enterprise.stdout, /https:\/\/tenant\.ghe\.com\/example\/project\/blob\//);
    assert.doesNotMatch(enterprise.stdout, new RegExp(secret));
    assert.match(enterprise.stdout, /Brier lift/);
    new Function(enterprise.stdout.split("<script>")[1]!.split("</script>")[0]!);
  }
  {
    const hostname = "git.example.org";
    writeFileSync(feed, JSON.stringify({ ...JSON.parse(readFileSync(feed, "utf8")), hostname }));
    assert.match(run("--html", "--hostname", "github.com").stderr, /github-outcome-hostname-mismatch/);
    const enterprise = run("--review", "--html");
    assert.equal(enterprise.status, 0, enterprise.stderr);
    const embedded = JSON.parse(
      enterprise.stdout.match(/<script[^>]*id="report"[^>]*>(.*?)<\/script>/s)![1]!,
    );
    assert.equal(embedded.hostname, hostname);
    assert.equal(embedded.outcomes.github.hostname, hostname);
    assert.equal(
      embedded.outcomes.records[0].events[0].source,
      "github:git.example.org/example/project#337",
    );
    const link = embedded.review.ranked[0].evidence[0].link;
    assert.ok(link.startsWith("https://git.example.org/example/project/blob/"));
  }
});
