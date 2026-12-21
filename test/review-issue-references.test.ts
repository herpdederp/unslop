import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { worksheet } = await import(pathToFileURL(resolve("scripts/review-issue-references.mjs")).href);
const repository = "owner/repo",
  branch = "main",
  through = "2025-02-15T00:00:00Z";
const committedAt = "2025-01-01T00:00:00Z",
  createdAt = "2025-01-31T00:00:00Z";
const commit = "a".repeat(40),
  other = "b".repeat(40);
const github = { repository, branch, through, from: committedAt };
const landing = { commit, committedAt, work: "src", paths: 1, skipped: [] };
const outcomes = { github, through, days: 30, records: [{ commit, status: "mature" }] };
const report = { firstParent: true, commits: [landing], outcomes };
const pr = { number: 11, baseRefName: branch, mergeCommit: { oid: commit } };
const issue = { number: 42, createdAt, title: "Not caused by #11", body: null };
const feed = { ...github, pullRequests: [pr], issues: [issue] };

test("worksheets keep enterprise URLs, source identifiers and references on the same host", () => {
  const hostname = "tenant.ghe.com";
  const enterprise = { ...report, outcomes: { ...outcomes, github: { ...github, hostname } } };
  const snapshot = {
    ...feed,
    hostname,
    issues: [
      { ...issue, title: "https://tenant.ghe.com/owner/repo/pull/11" },
      { ...issue, number: 43, title: "https://github.com/owner/repo/pull/11" },
      { ...issue, number: 44, title: "https://tenantXghe.com/owner/repo/pull/11" },
    ],
  };
  const { rows } = worksheet(enterprise, snapshot);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].issueUrl, "https://tenant.ghe.com/owner/repo/issues/42");
  assert.equal(rows[0].source, "github:tenant.ghe.com/owner/repo#42");
  assert.throws(() => worksheet(report, snapshot), /Inconsistent/);
});

test("match exact issue references once without exposing flags, conclusions or GitHub prose", () => {
  const source = {
    ...feed,
    issues: [
      { ...issue, body: "Owner/Repo#11 and https://github.com/owner/repo/pull/11 and " + commit },
      { ...issue, number: 43, title: "See `" + other.toUpperCase() + "`" },
    ],
  };
  const input = {
    ...report,
    commits: [
      { ...landing, author: "name", findings: [{ kind: "runner" }] },
      { ...landing, commit: other, factory: { pr: 12 } },
    ],
    outcomes: {
      ...outcomes,
      records: [
        { commit: other, status: "mature" },
        { commit, status: "mature", observed: ["defect"] },
      ],
    },
  };
  const row = {
    pr: 11,
    commit,
    issue: 42,
    at: "2025-01-31T00:00:00.000Z",
    source: "github:owner/repo#42",
    prUrl: "https://github.com/owner/repo/pull/11",
    issueUrl: "https://github.com/owner/repo/issues/42",
  };
  assert.deepEqual(worksheet(input, source), {
    repository,
    rows: [
      row,
      {
        ...row,
        pr: 12,
        commit: other,
        issue: 43,
        source: "github:owner/repo#43",
        prUrl: "https://github.com/owner/repo/pull/12",
        issueUrl: "https://github.com/owner/repo/issues/43",
      },
    ],
  });
  for (const title of [
    "(#11)",
    "OWNER/REPO#11",
    "https://github.com/owner/repo/pull/11",
    "https://github.com/owner/repo/commit/" + commit,
  ]) {
    assert.deepEqual(worksheet(report, { ...feed, issues: [{ ...issue, title }] }).rows, [row]);
  }
});

test("exclude foreign, partial, late, early, unlinked and ineligible references", () => {
  const none = (input: unknown, data: unknown) => assert.deepEqual(worksheet(input, data).rows, []);
  none(report, {
    ...feed,
    issues: [
      {
        ...issue,
        title:
          "#111 #11x other/repo#11 https://github.com/other/repo/pull/11 https://github.com/other/repo/commit/" +
          commit +
          " " +
          commit.slice(1) +
          " " +
          commit +
          "a",
      },
    ],
  });
  const late = "2025-01-31T00:00:01Z";
  for (const change of [{ createdAt: committedAt }, { createdAt: late }, { lastEditedAt: late }])
    none(report, { ...feed, issues: [{ ...issue, ...change }] });
  for (const change of [
    { paths: 0 },
    { work: undefined },
    { skipped: [{}] },
    { counts: { incomplete: true } },
  ])
    none({ ...report, commits: [{ ...landing, ...change }] }, feed);
  none({ ...report, outcomes: { ...outcomes, through: "2025-01-05T00:00:00Z" } }, feed);
  none({ ...report, outcomes: { ...outcomes, records: [{ commit, status: "pending" }] } }, feed);
  none(report, { ...feed, pullRequests: [], issues: [{ ...issue, title: commit }] });
});

test("reject mixed snapshots, unsafe URL components and conflicting PR mappings", () => {
  for (const change of [
    { branch: "dev" },
    { repository: "owner/other" },
    { through: createdAt },
    { from: createdAt },
    { pullRequests: [{ ...pr, baseRefName: "other" }] },
    { pullRequests: [pr, pr] },
  ])
    assert.throws(() => worksheet(report, { ...feed, ...change }));
  assert.throws(() => worksheet({ ...report, commits: [{ ...landing, factory: { pr: 12 } }] }, feed));
  const bad = "owner/..";
  assert.throws(() =>
    worksheet(
      { ...report, outcomes: { ...outcomes, github: { ...github, repository: bad } } },
      { ...feed, repository: bad },
    ),
  );
});

test("worksheet binds the snapshot hostname and avoids cross-server issue matches", () => {
  const hostname = "git.example.org",
    root = "https://" + hostname + "/" + repository;
  const scoped = { ...report, outcomes: { ...outcomes, github: { ...github, hostname } } };
  const extra = {
    ...feed,
    hostname,
    issues: [
      { ...issue, title: "More in " + root + "/pull/11" },
      { ...issue, number: 44, title: "See https://github.com/owner/repo/pull/11" },
    ],
  };
  const { rows } = worksheet(scoped, extra);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].issueUrl, root + "/issues/42");
  assert.equal(rows[0].prUrl, root + "/pull/11");
  assert.equal(rows[0].source, "github:" + hostname + "/" + repository + "#42");
  assert.throws(() => worksheet(report, extra), /Inconsistent/);
});
