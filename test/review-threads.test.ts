import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { htmlReport } from "../src/audit/html.js";
import { reviewText } from "../src/audit/review.js";
import { parseReviewThreads } from "../src/audit/review-threads.js";
import { summaryReport } from "../src/audit/summary.js";
import { parseGitHubOutcomes } from "../src/audit/github-outcomes.js";
import { temporary } from "../src/source.js";
import { reviewHistory } from "./review-priorities.js";

const comment = { path: "fee.test.ts", comment: "5432100000000000001", outdated: false };
const merged = {
  number: 9,
  oid: "a".repeat(40),
  mergedAt: "2024-01-02T01:02:03Z",
  observed: 2,
  total: 2,
  status: "complete",
  unresolved: [comment, { ...comment, path: "elsewhere.ts", comment: "2" }],
};
const raw = {
  version: 1,
  repository: "owner/repo",
  hostname: "corp.example.com",
  branch: "main",
  from: "2024-01-01T00:00:00Z",
  through: "2024-02-01T00:00:00Z",
  capturedAt: "2024-05-01T00:00:00Z",
  pullRequests: [merged],
};

test("weekly review joins unresolved discussions only on exact file and merge, keeping rank, counts and findings", (t) => {
  const run = reviewHistory(t);
  const baseline = run();
  assert.equal(baseline.review.threadCoverage, undefined);
  const oid = baseline.commits.find((c) => c.subject === "loss")!.commit;
  const other = baseline.commits.find((c) => c.subject === "growth")!.commit;
  const temp = temporary("threads");
  t.after(() => temp.close());
  const file = join(temp.path, "threads.json");
  writeFileSync(
    file,
    JSON.stringify({
      ...raw,
      pullRequests: [
        { ...merged, oid },
        {
          ...merged,
          number: 10,
          oid: other,
          status: "partial",
          observed: 1,
          unresolved: [{ ...comment, comment: "45" }],
        },
        { ...merged, number: 11, unresolved: [{ ...comment, comment: "99" }] },
      ],
    }),
  );
  const result = run("--review-threads", file);
  assert.deepEqual(result.summary, baseline.summary);
  assert.deepEqual(result.commits, baseline.commits);
  assert.deepEqual(
    result.review.ranked.map((e) => [e.commit, e.score]),
    baseline.review.ranked.map((e) => [e.commit, e.score]),
  );
  const w = result.review;
  assert.equal(w.threadCoverage?.observed, 3);
  assert.equal(w.threadCoverage?.complete, 1);
  assert.equal(w.threadCoverage?.partial, 1);
  assert.equal(w.threadCoverage?.unmatched, w.eligible.length - 2);
  const links = [...w.ranked, ...w.contextual].flatMap((r) =>
    r.evidence.flatMap((e) => e.discussions ?? []),
  );
  const url = "https://corp.example.com/owner/repo/pull/9#discussion_r" + comment.comment;
  assert.deepEqual(links, [{ pr: 9, comment: comment.comment, outdated: false, url }]);
  const text = reviewText(w).join("\n");
  assert.ok(text.includes(url) && text.includes(raw.capturedAt));
  const html = htmlReport(result);
  assert.ok(html.includes(url) && html.includes("Unresolved discussion on PR"));
  assert.doesNotMatch(html, /#discussion_r(?:2|45|99)"/);
});

test("discussion coverage follows undeclared review groups while calibration keeps the full cohort", (t) => {
  const run = reviewHistory(t);
  const full = run();
  const loss = full.commits.find((c) => c.subject === "loss")!;
  const decisions = loss.findings
    .filter((f) => f.kind === "assertion-removed" || f.kind === "test-deletion")
    .map((f) => ({
      commit: loss.commit,
      edit: f.id,
      reviewer: "reviewer-2",
      reason: "Retired fee endpoint",
    }));
  assert.equal(decisions.length, 2);
  const temp = temporary("thread-coverage");
  t.after(() => temp.close());
  const file = join(temp.path, "threads.json");
  const declared = join(temp.path, "declared.json");
  writeFileSync(file, JSON.stringify({ ...raw, pullRequests: [{ ...merged, oid: loss.commit }] }));
  const args = ["--review-threads", file, "--review-declarations", declared];
  const id = loss.findings.find((f) => f.kind === "assertion-removed")!.id;
  writeFileSync(declared, JSON.stringify(decisions.filter((d) => d.edit === id)));
  const partial = run(...args);
  const group = partial.review.ranked.find((e) => e.commit === loss.commit)!.evidence[0]!;
  assert.equal(group.assertions, undefined);
  assert.equal(group.discussions?.[0]?.comment, comment.comment);
  assert.equal(partial.review.threadCoverage?.complete, 1);
  const summary = summaryReport(partial);
  assert.deepEqual(summary.review?.threadCoverage, partial.review.threadCoverage);
  assert.deepEqual(summary.ruleCalibration, full.ruleCalibration);
  assert.equal(summary.review?.declarations?.applied, 1);
  assert.doesNotMatch(
    JSON.stringify(summary),
    /Retired fee endpoint|reviewer-2|discussion_r|5432100000000000001/,
  );
  writeFileSync(declared, JSON.stringify(decisions));
  const all = run(...args);
  assert.equal(all.review.threadCoverage?.complete, 0);
  assert.equal(all.review.threadCoverage?.eligible, full.review.eligible.length - 1);
  assert.equal(all.review.threadCoverage?.observed, 0);
  assert.deepEqual(all.ruleCalibration, full.ruleCalibration);
  assert.deepEqual(all.commits, full.commits);
});

test("reject inconsistent windows, ambiguous IDs, untrusted URLs and cross-repository review feeds", () => {
  const record = (data: unknown) => ({ ...raw, pullRequests: [data] });
  for (const data of [
    { ...raw, capturedAt: raw.from },
    { ...raw, hostname: "other.net/evil" },
    { ...raw, pullRequests: [merged, merged] },
    record({ ...merged, observed: 3 }),
    record({ ...merged, observed: 1, unresolved: [] }),
    record({ ...merged, unresolved: [{ ...comment, url: "https://evil.invalid" }] }),
    record({ ...merged, unresolved: [{ ...comment, body: "forbidden" }] }),
    record({ ...merged, unresolved: [{ ...comment, comment: "1?bad" }] }),
  ])
    assert.throws(() => parseReviewThreads(data), /review-thread/);
  const feed = parseGitHubOutcomes({
    hostname: raw.hostname,
    repository: raw.repository,
    branch: raw.branch,
    through: raw.through,
    pullRequests: [],
    issues: [],
  });
  assert.throws(() => parseReviewThreads({ ...raw, hostname: "github.com" }, feed), /scope-mismatch/);
  assert.deepEqual(parseReviewThreads(raw, undefined, new Map([[merged.oid, { pr: 9 }]])), raw);
  for (const [oid, pr] of [
    [merged.oid, 10],
    ["c".repeat(40), 9],
  ] as const)
    assert.throws(() => parseReviewThreads(raw, undefined, new Map([[oid, { pr }]])), /merge-mismatch/);
  assert.throws(
    () =>
      parseReviewThreads(raw, {
        ...feed,
        pullRequests: [
          {
            number: 9,
            title: "Example",
            mergedAt: merged.mergedAt,
            mergeCommit: { oid: "d".repeat(40) },
          },
        ],
      }),
    /merge-mismatch/,
  );
});

test("discussion imports are confined to weekly review", () => {
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "--review-threads", "missing.json"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /review-threads-need-review/);
});
