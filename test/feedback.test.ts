import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { git, temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

function feedback(repo: string, out: string, ...args: string[]) {
  return spawnSync(
    process.execPath,
    [resolve("scripts/feedback.mjs"), "--repo", repo, "--out", out, ...args],
    { encoding: "utf8", windowsHide: true },
  );
}

test("feedback keeps project data in the local review and reuses checks for a warm replay", (t) => {
  const dir = temporary("feedback");
  t.after(() => dir.close());
  const subject = 'private-subject </script><img src="private-image">';
  const path = "packages/private-area/private-file.test.ts";
  const original = "it('private-case', () => expect(privateFee()).toBe(4));";
  const widened = original.replace("toBe(4)", "toBeDefined()");
  const { repo, base } = reviewRepository(t, [
    ["start", { [path]: original, "other.test.ts": original }],
    ["private-other", { "other.test.ts": widened }],
    ["private-control", { "notes.md": "private-text" }],
    [
      subject,
      { [path]: widened, "packages/private-area/fee.ts": "export function privateFee(){return 5;}" },
    ],
  ]);
  const head = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  const ci = join(dir.path, "ci.json");
  writeFileSync(ci, JSON.stringify([{ commit: head, validation: "passed", factory: "private-factory" }]));
  const out = join(dir.path, "result");
  const run = feedback(repo, out, "--after", base, "--ci-records", ci, "--top", "1", "--warm", "--flow");
  assert.equal(run.status, 0, run.stderr);
  const text = readFileSync(join(out, "summary.json"), "utf8");
  assert.doesNotMatch(text, /private-|privateFee|\bTester\b|test@example\.invalid|\.test\.ts/i);
  for (const sha of git(repo, ["rev-list", "HEAD"]).toString().trim().split("\n"))
    assert.ok(!text.includes(sha.slice(0, 7)));
  const summary = JSON.parse(text);
  assert.equal(summary.schema, 1);
  assert.equal(summary.baseline, null);
  assert.equal(summary.comparison, null);
  assert.equal(summary.current.commits, 3);
  assert.equal(summary.current.flow.lines.productAdded, 1);
  assert.equal(summary.current.flow.coChange.landings, 1);
  assert.equal(summary.current.flow.exports.noImporter, 1);
  assert.equal(summary.current.flow.weekly, undefined);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}/);
  assert.equal(summary.current.blocked, 2);
  assert.equal(summary.current.byKind["matcher-widened"].blocking, 2);
  assert.equal(summary.current.attributed, 1);
  assert.equal(summary.current.validation.passed, 1);
  assert.equal(summary.current.cacheHits, 0);
  assert.equal(summary.warm.cacheHits, 3);
  assert.equal(summary.sample.ranked, 1);
  const html = readFileSync(join(out, "review.html"), "utf8");
  assert.doesNotMatch(html, /<img src="private-image">/i);
  const island = html.match(/<script\b[^>]*\bid="report"[^>]*>([\s\S]*?)<\/script>/i);
  assert.ok(island);
  const local = JSON.parse(island[1]!);
  assert.deepEqual(local.summary, summary);
  const ranked = local.cases.filter((c: { group: string }) => c.group === "ranked");
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].subject, subject);
  assert.equal(ranked[0].commit, head);
});

test("feedback compares identical ordered histories and samples cleared checks separately from controls", async () => {
  const { indexHistory, selectCases } = await import(
    pathToFileURL(resolve("scripts/feedback-data.mjs")).href
  );
  const row = (commit: string, blocked: boolean, incomplete = false) => ({
    commit,
    subject: "private-subject",
    counts: {
      net: { tests: 0, assertions: 0 },
      incomplete,
      files: [{ path: "private.test.ts", before: { tests: 1 }, after: { tests: 1 } }],
    },
    findings: blocked ? [{ severity: "blocking", kind: "assertion-removed", path: "private.test.ts" }] : [],
  });
  const commits = [row("a", false), row("b", true), row("c", false), row("d", false, true)];
  const prior = indexHistory([row("a", true), row("b", false), row("c", false), row("d", false, true)]);
  const review = { ranked: [{ commit: "b", reason: "private-reason" }] };
  assert.throws(() => selectCases(commits, review, prior.toReversed(), 5), /comparison-range-mismatch/);
  const result = selectCases(commits, review, prior, 5);
  assert.deepEqual(result.comparison, {
    gainedBlockers: 1,
    clearedBlockers: 1,
    moreBlockers: 1,
    fewerBlockers: 1,
  });
  assert.deepEqual(result.sample, { ranked: 1, cleared: 1, controls: 1, losses: 0 });
  assert.deepEqual(
    result.cases.map((c: { group: string; commit: string }) => [c.group, c.commit]),
    [
      ["ranked", "b"],
      ["cleared", "a"],
      ["controls", "c"],
    ],
  );
});

test("feedback refuses to write inside the audited repository or overwrite an existing output", (t) => {
  const dir = temporary("feedback");
  t.after(() => dir.close());
  const { repo } = reviewRepository(t, [["start", { "file.ts": "run();" }]]);
  const nested = join(repo, "review");
  assert.notEqual(feedback(repo, nested).status, 0);
  assert.ok(!existsSync(nested));
  const saved = join(dir.path, "summary.json");
  writeFileSync(saved, "original");
  assert.notEqual(feedback(repo, dir.path).status, 0);
  assert.deepEqual(readdirSync(dir.path), ["summary.json"]);
  assert.equal(readFileSync(saved, "utf8"), "original");
});
test("feedback can keep flow metrics while skipping line history on cold and warm runs", (t) => {
  const tmp = temporary("feedback-skipped");
  t.after(() => tmp.close());
  const { repo, base } = reviewRepository(t, [
    ["base", { "src/item.ts": "export const id=0;" }],
    ["change", { "src/item.ts": "export const id=1;" }],
  ]);
  const out = join(tmp.path, "result");
  const run = feedback(repo, out, "--after", base, "--flow", "--no-survival", "--warm");
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /Line survival/);
  const summary = JSON.parse(readFileSync(join(out, "summary.json"), "utf8"));
  assert.equal(summary.settings.survival, false);
  assert.equal(summary.current.flow.survivalStatus, "not-measured");
  assert.deepEqual(summary.current.flow.survival, []);
  assert.equal(summary.current.flow.lines.productAdded, 1);
  assert.equal(summary.current.flow.unavailableFiles, null);
  assert.equal(summary.warm.cacheHits, 1);
  assert.match(readFileSync(join(out, "review.html"), "utf8"), /Line survival and rework not measured/);
  assert.notEqual(feedback(repo, join(tmp.path, "bad"), "--after", base, "--no-survival").status, 0);
});
