import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const { compareReports, medians, passOrder } = await import(
  pathToFileURL(resolve("scripts/benchmark-review.mjs")).href
);

test("the benchmark alternates build order and computes each stage's median separately", () => {
  assert.deepEqual(passOrder(3), [
    ["baseline", "candidate"],
    ["candidate", "baseline"],
    ["baseline", "candidate"],
  ]);
  for (const bad of [0, -1, 1.2, NaN]) assert.throws(() => passOrder(bad), /positive integer/);
  const passes = [
    { scanMs: 100, peakKiB: 11 },
    { scanMs: 9, peakKiB: 5 },
    { scanMs: 4, peakKiB: 91 },
    { scanMs: 7, peakKiB: 12 },
  ];
  assert.deepEqual(medians(passes), { scanMs: 8, peakKiB: 11.5 });
  assert.deepEqual(medians(passes.slice(0, 3)), { scanMs: 9, peakKiB: 11 });
});

const blocker = {
  id: "one",
  kind: "test-deletion",
  severity: "blocking",
  status: "outstanding",
  review: { confidence: "direct", subject: "private subject" },
  output: "private test",
  path: "private path",
};
function landing(commit: string, ...findings: (typeof blocker)[]) {
  const counts = { incomplete: false, net: { tests: 0 }, assertions: { removed: 0 }, concentrated: [] };
  return { commit, counts, findings };
}

test("the diff distinguishes lost and gained blockers from status changes without exposing source", () => {
  const resolved = { ...blocker, status: "resolved" };
  const before = {
    commits: [landing("a", blocker), landing("b"), landing("c", blocker), landing("d", resolved)],
  };
  const after = {
    commits: [landing("a"), landing("b", blocker), landing("c", resolved), landing("d", blocker)],
  };
  const diff = compareReports(before, after);
  assert.deepEqual(diff.lostLastBlocker, ["a"]);
  assert.deepEqual(diff.gainedFirstBlocker, ["b"]);
  assert.deepEqual(diff.lostLastOutstanding, ["a", "c"]);
  assert.deepEqual(diff.gainedFirstOutstanding, ["b", "d"]);
  assert.equal(diff.changes.length, 4);
  assert.doesNotMatch(JSON.stringify(diff), /private/);
  assert.throws(() => compareReports(before, { commits: after.commits.toReversed() }), /landing order/);
});

test("finding order is immaterial but repeated occurrences and confidence changes count", () => {
  const other = { ...blocker, id: "two" };
  const contextual = { ...blocker, review: { ...blocker.review, confidence: "contextual" } };
  const before = { commits: [landing("a", blocker, other, blocker)] };
  const reordered = { commits: [landing("a", other, blocker, blocker)] };
  assert.deepEqual(compareReports(before, reordered).changes, []);
  const after = { commits: [landing("a", other, contextual, blocker)] };
  const { changes } = compareReports(before, after);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].removed[0].occurrences, 1);
  assert.equal(changes[0].added[0].confidence, "contextual");
});

test("review priorities are compared only when both builds produce a review", () => {
  const audit = { commits: [landing("a", blocker)] };
  const ranked = { ...audit, review: { ranked: [{ commit: "a" }], contextual: [] } };
  const contextual = { ...audit, review: { ranked: [], contextual: [{ commit: "a" }] } };
  assert.deepEqual(compareReports(audit, ranked).changes, []);
  const { changes } = compareReports(ranked, contextual);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].before.rank, 1);
  assert.equal(changes[0].after.rank, null);
  assert.equal(changes[0].after.contextual, true);
});

test("a changed legacy priority marker is visible even with unchanged findings and shortlist", () => {
  const row = landing("a", blocker);
  const previous = { ...row, counts: { ...row.counts, concentrated: ["private path"] } };
  const diff = compareReports({ commits: [previous] }, { commits: [row] });
  assert.equal(diff.changes[0].before.concentratedFiles, 1);
  assert.equal(diff.changes[0].after.concentratedFiles, 0);
  assert.doesNotMatch(JSON.stringify(diff), /private/);
});
