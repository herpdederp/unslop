import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { resolve } from "node:path";
import { existsSync, symlinkSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { sha256 } from "../src/core.js";
import { git, temporary } from "../src/source.js";
import { proposedTargets, score } from "../src/audit/evaluation.js";
import { audit, type AuditReport } from "../src/audit/report.js";
import { commitTime, revisionWindow } from "../src/audit/history.js";
import { weeklyReview } from "../src/audit/review.js";
import { reviewRepository } from "./review-priorities.js";

const script = (file: string) => import(pathToFileURL(resolve("scripts", file)).href);
const { nextWindow, blindPacket } = await script("prepare-holdout.mjs");
const { bounds, checkRuns, benchmarkOutput } = await script("benchmark-cache.mjs");

test("benchmark output cannot enter an audited checkout via a directory link", (t) => {
  const { repo } = reviewRepository(t);
  const dir = temporary("benchmark-output");
  t.after(() => dir.close());
  const link = resolve(dir.path, "linked");
  symlinkSync(repo, link, "junction");
  const output = resolve(link, "results");
  assert.throws(() => benchmarkOutput(repo, output), /benchmark-output-must-be-external/);
  assert.equal(existsSync(output), false);
});

test("the cache benchmark measures the same changed lines and reports as a Git outcome audit", (t) => {
  const { repo, base } = reviewRepository(t);
  const rev = (ref: string) => git(repo, ["rev-parse", ref]).toString().trim();
  // Add an observation point after the two last changes have 30 days of follow-up.
  const parent = rev("HEAD");
  const observed = commitTime(repo, parent) + 31 * 86400;
  git(
    repo,
    ["fast-import", "--quiet"],
    Buffer.from(
      "commit refs/heads/observed\ncommitter Tester <test@example.invalid> " +
        observed +
        " +0000\ndata 7\nobserve\nfrom " +
        parent +
        "\n\ndone\n",
    ),
  );
  const pin = { head: rev("observed"), after: rev("HEAD~2"), previousAfter: base };
  const run = (...args: string[]) =>
    execFileSync(process.execPath, args, { encoding: "utf8", windowsHide: true }).trimEnd();
  const result = JSON.parse(
    run("scripts/benchmark-cache.mjs", "--measure", JSON.stringify({ repo, pin, period: 3 })),
  );
  const cli = (format: string) =>
    run(
      "dist/src/audit-cli.js",
      "--repo",
      repo,
      "--head",
      pin.head,
      "--after",
      pin.after,
      "--previous-after",
      base,
      "--review",
      "--git-outcomes",
      format,
    );
  const full = cli("--json");
  assert.equal(JSON.parse(full).outcomes.overall.sizeBaseline.measured, 2);
  assert.equal(result.measuredSizes, 2);
  assert.equal(result.fullDigest, sha256(full));
  assert.equal(result.compactDigest, sha256(cli("--summary")));
});

test("reserve the first 40 unseen landings and keep code, judgments and ranks out of both packets", (t) => {
  const { repo, base } = reviewRepository(
    t,
    Array.from({ length: 45 }, (_, i) => [
      "PRIVATE_SUBJECT_" + i,
      {
        "a.test.ts":
          i % 2 ? 'test("INTERNAL_TEST",()=>work())' : 'test("INTERNAL_TEST",()=>expect(work()).toBe(1))',
      },
    ]),
  );
  const commits = git(repo, ["rev-list", "--first-parent", "HEAD", "--"]).toString().trim().split("\n");
  const at = (back: number) => commits[back]!;
  assert.deepEqual(nextWindow(repo, base, base), { available: 0, needed: 40 });
  assert.deepEqual(nextWindow(repo, base, at(5)), { available: 39, needed: 1 });
  const selection = nextWindow(repo, base, at(0));
  assert.equal(selection.head, at(4));
  assert.deepEqual(
    selection.commits,
    Array.from({ length: 40 }, (_, i) => at(43 - i)),
  );
  assert.throws(() => nextWindow(repo, at(0), base), /first-parent-chain/);
  const { tip, window } = revisionWindow(repo, selection.head, base);
  const report: AuditReport = audit(repo, tip, window);
  report.review = weeklyReview(report, repo, window, { top: 10 }, (sha, range) => audit(repo, sha, range));
  const targets = { ...proposedTargets(), lossHoldout: { after: base, sampleSize: 40 } };
  const { worksheet, instructions } = blindPacket(report, targets, "example/project");
  assert.equal(worksheet.rows.length, 40);
  assert.equal(worksheet.reviewer, "");
  assert.doesNotMatch(
    JSON.stringify({ worksheet, instructions }),
    /PRIVATE_SUBJECT|INTERNAL_TEST|a\.test\.ts|"ranked"|"findings"/,
  );
  const links = Array.from(
    (instructions as string).matchAll(/\/compare\/([a-f0-9]{40})\.\.\.([a-f0-9]{40})/g),
  );
  const order = links.map((m) => m[2]);
  assert.deepEqual(
    order,
    worksheet.rows.map((r: { commit: string }) => r.commit),
  );
  assert.notDeepEqual(order, selection.commits);
  for (const [, parent, commit] of links)
    assert.equal(parent, report.commits.find((c) => c.commit === commit)!.parent);
  for (const row of worksheet.rows)
    assert.deepEqual(
      Object.values(row).filter((x) => x !== null),
      [row.commit],
    );
  const empty = score(
    JSON.parse(JSON.stringify(report)),
    targets,
    { ...worksheet, reviewer: "first" },
    { ...worksheet, reviewer: "second" },
  );
  assert.equal(empty.coverage.byStatus.missing!.length, 40);
  assert.equal(empty.lossHoldout?.genuineLosses.recall, null);
});

test("a rolled review keeps the period fixed and measures only new cache misses", (t) => {
  const { repo } = reviewRepository(t);
  const rev = (n: number) =>
    git(repo, ["rev-parse", "HEAD~" + n])
      .toString()
      .trim();
  assert.deepEqual(bounds(repo, rev(0), 2, 1), {
    initial: { head: rev(1), after: rev(3), previousAfter: rev(5) },
    shifted: { head: rev(0), after: rev(2), previousAfter: rev(4) },
  });
  assert.throws(() => bounds(repo, rev(0), 2, 0), /advance/);
  assert.throws(() => bounds(repo, rev(0), 3, 1), /insufficient/);
  const rows = (sig: string, hits = 0) => ({
    fullDigest: sig.repeat(64),
    compactDigest: sig.repeat(64),
    ruleset: "c".repeat(64),
    profileDigest: "d".repeat(64),
    cache: { hits, misses: 4 - hits },
  });
  const runs = {
    initial: rows("a"),
    cold: rows("a"),
    warm: rows("a", 4),
    incremental: rows("b", 3),
    shifted: rows("b"),
  };
  checkRuns(runs, 2, 1);
  assert.throws(() => checkRuns({ ...runs, incremental: rows("b", 4) }, 2, 1), /incremental hits/);
  assert.throws(
    () => checkRuns({ ...runs, warm: { ...runs.warm, compactDigest: "b".repeat(64) } }, 2, 1),
    /warm compactDigest/,
  );
  assert.throws(() => checkRuns({ ...runs, shifted: rows("a") }, 2, 1), /incremental fullDigest/);
});
