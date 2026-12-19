import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { htmlReport } from "../src/audit/html.js";
import { reviewText, shortlist } from "../src/audit/review.js";
import { reviewHistory } from "./review-priorities.js";

test("a balanced split stays out of the shortlist while real losses survive unrelated growth", (t) => {
  const report = reviewHistory(t)();
  const { commits, review } = report;
  const [loss, split, partial, growth, swap] = commits;
  assert.ok(loss && split && partial && growth && swap);
  assert.deepEqual(
    commits.map((c) => c.counts.net.tests),
    [-1, 0, -1, 1, 0],
  );
  assert.equal(split.counts.net.assertions, 0);
  assert.ok(!review.ranked.some((r) => r.commit === split.commit));
  assert.ok(review.ranked.some((r) => r.commit === loss.commit));
  assert.ok(partial.counts.incomplete);
  assert.ok(review.contextual.some((r) => r.commit === partial.commit));

  for (const [change, kind] of [
    [swap, "disabled-test"],
    [growth, "matcher-widened"],
  ] as const) {
    assert.ok(review.ranked.some((r) => r.commit === change.commit && r.evidence[0]?.kind === kind));
  }
  assert.ok(
    swap.findings.some(
      (f) => f.kind === "test-deletion" && f.output === "discount" && f.status === "outstanding",
    ),
  );

  // A possible migration in one file must not hide an independent new guard.
  swap.counts.files.find((f) => f.path === "swap.test.ts")!.context.push("Possible migration");
  const guarded = shortlist(report, 1).ranked[0]!;
  assert.equal(guarded.commit, swap.commit);
  assert.equal(guarded.score, 100);
  const lossGroup = guarded.evidence.find((e) => e.kind === "test-deletion");
  assert.equal(lossGroup?.confidence, "contextual");
  assert.equal(lossGroup?.findings.length, 2);
});

test("Review first marks a real loss of half a file and excludes a split with equivalent setup", (t) => {
  const { commits } = reviewHistory(t)();
  const [loss, split] = commits;
  assert.deepEqual(loss?.counts.concentrated, ["fee.test.ts"]);
  assert.deepEqual(split?.counts.concentrated, []);
});

test("net-loss-only filters complete commit totals before limiting rankings and preserves the audit", (t) => {
  const run = reviewHistory(t);
  const normal = run("--top", "2");
  assert.deepEqual(
    normal.review.ranked.map((r) => r.subject),
    ["swap", "growth"],
  );

  const filtered = run("--top", "2", "--net-loss-only");
  assert.deepEqual(
    filtered.review.ranked.map((r) => r.subject),
    ["loss"],
  );
  assert.deepEqual(filtered.commits, normal.commits);
  assert.deepEqual(filtered.summary, normal.summary);
  assert.deepEqual(filtered.endpoints, normal.endpoints);
  assert.deepEqual(filtered.review.eligible, normal.review.eligible);
  assert.deepEqual(filtered.review.contextual, normal.review.contextual);
  assert.deepEqual(filtered.review.current, normal.review.current);
  assert.deepEqual(filtered.review.previous, normal.review.previous);
  assert.equal(normal.review.netLossOnly, undefined);
  assert.equal(filtered.review.netLossOnly, true);
  const notice = filtered.review.filterNotice;
  assert.ok(notice && /weakened assertions/.test(notice));
  assert.ok(reviewText(filtered.review).includes(notice));
  const html = htmlReport(filtered);
  const embedded = JSON.parse(html.match(/<script[^>]*id="report"[^>]*>(.*?)<\/script>/s)![1]!);
  assert.deepEqual(embedded.review, filtered.review);
  const script = html.split("<script>")[1]!.split("</script>")[0]!;
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /w\.filterNotice/);
});

test("net-loss-only requires a review", () => {
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--net-loss-only"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stderr).error, "net-loss-only-needs-review");
});
