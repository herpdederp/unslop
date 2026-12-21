import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { parseAttribution } from "../src/audit/attribution.js";
import { parseGitHubOutcomes } from "../src/audit/github-outcomes.js";

// Only the supplied fake handles these requests. Never contact GitHub in tests.
const { snapshot } = await import(pathToFileURL(resolve("scripts/export-outcomes.mjs")).href);
const options = {
  repo: "owner/project",
  branch: "dev",
  from: "2024-01-01",
  through: "2024-01-31T23:59:59Z",
};
const start = "2024-01-01T00:00:00Z",
  older = "2023-12-31T23:59:59Z",
  newer = "2024-02-01T00:00:00Z";
const issue = (number: number, createdAt: string) => ({
  number,
  createdAt,
  title: "Problem",
  body: null,
  lastEditedAt: null,
});
const pr = {
  number: 1,
  baseRefName: "dev",
  title: "Update",
  body: "Description",
  mergedAt: start,
  lastEditedAt: newer,
  mergeCommit: { oid: "a".repeat(40) },
  author: { __typename: "Bot", login: "factory-droid" },
  labels: { totalCount: 1, nodes: [{ name: "paid" }] },
};
function page(nodes: unknown[], totalCount = nodes.length, endCursor: string | null = null) {
  return {
    data: {
      repository: {
        nameWithOwner: options.repo,
        visibility: "PUBLIC",
        ref: { name: options.branch },
        records: { nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor } },
      },
    },
  };
}

test("paginate merged PRs and all issues independently, preserving cutoffs and exact attribution", () => {
  const responses = [
    page(
      [
        { ...pr, number: 4, mergedAt: newer },
        { ...pr, number: 5, mergedAt: older },
      ],
      3,
      "p2",
    ),
    page([pr], 3),
    page([issue(6, newer), issue(3, options.through)], 4, "i2"),
    page([issue(2, start), issue(7, older)], 4),
  ];
  const seen: (string | null)[] = [];
  const { outcomes, attribution } = snapshot(
    options,
    (query: string, vars: { branch?: string; cursor: string | null }) => {
      seen.push(vars.cursor);
      if (vars.branch) {
        assert.equal(vars.branch, options.branch);
        assert.match(query, /states:MERGED/);
        assert.match(query, /field:CREATED_AT/);
      } else assert.match(query, /issues\(/);
      return responses.shift();
    },
  );
  assert.deepEqual(seen, [null, "p2", null, "i2"]);
  const result = parseGitHubOutcomes(outcomes);
  assert.deepEqual(
    result.issues.map((i) => i.number),
    [2, 3],
  );
  assert.equal(result.pullRequests.length, 1);
  assert.equal(result.pullRequests[0]!.lastEditedAt, newer);
  assert.equal(result.pullRequests[0]!.mergeCommit.oid, pr.mergeCommit.oid);
  assert.equal(result.from, "2024-01-01T00:00:00.000Z");
  assert.deepEqual(attribution, [
    {
      number: 1,
      mergedAt: start,
      mergeCommit: pr.mergeCommit,
      author: { login: "app/factory-droid" },
      labels: pr.labels.nodes,
    },
  ]);
  assert.equal(parseAttribution({}, { github: attribution, knownAgents: true }).github.size, 1);
});

test("enterprise exports pin every page to the requested host and keep non-public data opt-in", () => {
  const hostname = "tenant.ghe.com";
  const input = { ...options, hostname: hostname.toUpperCase() };
  const hosts: string[] = [];
  for (const visibility of ["INTERNAL", "PRIVATE"]) {
    const request = (_q: string, vars: { branch?: string }, host: string) => {
      hosts.push(host);
      const result = page(vars.branch ? [pr] : []);
      result.data.repository.visibility = visibility;
      return result;
    };
    assert.throws(() => snapshot(input, request), /allow-private/);
    const { outcomes } = snapshot({ ...input, "allow-private": true }, request);
    assert.equal(parseGitHubOutcomes(outcomes).hostname, hostname);
  }
  assert.deepEqual(hosts, Array(6).fill(hostname));
  for (const bad of [
    "--other",
    "https://tenant.ghe.com",
    "host.invalid/path",
    "me@host.invalid",
    "example..org",
    "evil.test:88",
    "bad.test\n",
  ]) {
    assert.throws(
      () => snapshot({ ...options, hostname: bad }, () => assert.fail("unexpected request")),
      /hostname/,
    );
  }
});

test("fail on partial, unstable, ambiguous and incorrectly scoped GitHub records", () => {
  const run = (...pages: unknown[]) => snapshot(options, () => pages.shift());
  assert.throws(() => run(page([pr], 2)), /Incomplete/);
  assert.throws(() => run(page([pr], 2, "p2"), page([], 3)), /changing/);
  assert.throws(
    () => run(page([pr], 3, "p2"), page([{ ...pr, number: 2, mergedAt: newer }], 3, "p2")),
    /cursor/,
  );
  assert.throws(() => run(page([]), page([issue(2, start), issue(3, newer)])), /order/);
  assert.throws(() => run(page([{ ...pr, baseRefName: "other" }])), /branch/);
  assert.throws(() => run(page([{ ...pr, mergeCommit: null }])), /merge SHA/);
  assert.throws(() => run(page([{ ...pr, labels: { totalCount: 2, nodes: [] } }])), /labels/);
  assert.throws(() => run(page([pr, { ...pr, number: 2 }])), /share a merge SHA/);
  assert.throws(() => run(page([pr]), page([issue(1, start)])), /repeated/);
  assert.throws(() => run({ ...page([pr]), errors: [{}] }), /public repository/);
  const hidden = page([]);
  hidden.data.repository.visibility = "PRIVATE";
  assert.throws(() => run(hidden), /public repository/);
  for (const through of [older, "2023-02-29", "2099-01-01", "2024-01-01T00:00:00"])
    assert.throws(
      () => snapshot({ ...options, through }, () => assert.fail("Invalid time reached GitHub")),
      /window|UTC/,
    );
});

test("export progress is opt-in and reports page counts on stderr without record contents", (t) => {
  const progress: string[] = [];
  t.mock.method(console, "error", (line: string) => progress.push(line));
  t.mock.method(console, "log", () => assert.fail("Unexpected stdout while exporting"));
  const run = (enabled: boolean) => {
    const pages = [page([pr]), page([issue(2, start)], 2, "next"), page([issue(3, start)], 2)];
    return snapshot({ ...options, progress: enabled }, () => pages.shift());
  };
  const quiet = run(false);
  assert.deepEqual(progress, []);
  assert.deepEqual(run(true), quiet);
  assert.deepEqual(progress, ["Pull requests · 1/1 read", "Issues · 1/2 read", "Issues · 2/2 read"]);
});

test("a chosen GitHub host applies to every page and nonpublic exports require explicit consent", () => {
  const hostname = "code.example.org";
  const pages = [page([pr]), page([])];
  const hosts: string[] = [];
  const out = snapshot(
    { ...options, hostname: hostname.toUpperCase() },
    (_q: string, _v: unknown, host: string) => {
      hosts.push(host);
      return pages.shift();
    },
  );
  assert.deepEqual(hosts, [hostname, hostname]);
  assert.equal(parseGitHubOutcomes(out.outcomes).hostname, hostname);
  assert.equal(snapshot(options, () => page([])).outcomes.hostname, "github.com");
  const internal = page([]);
  internal.data.repository.visibility = "INTERNAL";
  assert.throws(() => snapshot({ ...options, hostname }, () => internal), /public repository/);
  assert.equal(
    snapshot({ ...options, hostname, "include-private": true }, () => internal).outcomes.hostname,
    hostname,
  );
  for (const bad of [
    "",
    "a/owner",
    "--help",
    "https://code.example.org",
    "host:9000",
    "name@server.org",
    "evil\nsite.org",
    "bad..host",
    "x.invalid?test",
    "-org.invalid",
    "a".repeat(64) + ".test",
  ]) {
    assert.throws(
      () => snapshot({ ...options, hostname: bad }, () => assert.fail("unexpected request")),
      /hostname/,
    );
    assert.throws(() => parseGitHubOutcomes({ ...out.outcomes, hostname: bad }), /invalid-github/);
  }
});
