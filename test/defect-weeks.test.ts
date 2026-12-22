import assert from "node:assert/strict";
import test from "node:test";
import { DAY } from "../src/core.js";
import { weeklyReview } from "../src/review-weeks.js";

const row = (
  commit: string,
  day: number,
  lines: number,
  edit: number,
  base: number,
  positive = true,
  repo = "x",
) => ({
  repo,
  commit,
  time: day * DAY,
  positive,
  product: positive,
  scores: { lines, edit, base },
});
test("weekly decisions cannot claim a report already available at the cutoff", () => {
  const r = weeklyReview(
    [row("a", 3, 4, 2, 1), row("b", 3, 4, 1, 2), row("c", 6, 92, 0, 0, false)],
    new Map([
      ["a", 7 * DAY],
      ["b", 7 * DAY + 1],
    ]),
    "edit",
    ["base"],
  );
  assert.equal(r.cases, 1);
  assert.equal(r.known, 1);
  assert.equal(r.methods.edit!.hits, 0);
  assert.equal(r.methods.edit!.known, 1);
  assert.equal(r.methods.base!.hits, 1);
  assert.equal(r.comparisons[0]!.lost, 1);
  assert.equal(r.comparisons[0]!.recall.low, null);
});
test("backdated children stay with their parents and cannot use another week's budget", () => {
  const r = weeklyReview(
    [
      row("a", 1, 1, 5, 8, false),
      row("b", 7, 99, 8, 4, false),
      row("c", 6, 1, 2, 2),
      row("d", 9, 2, 1, 1, false, "y"),
    ],
    new Map([["c", 11 * DAY]]),
    "edit",
    ["base"],
  );
  assert.deepEqual(
    [r.delayed, r.cases, r.known, r.slots, r.weeks, r.empty, r.reviewed, r.available],
    [1, 0, 1, 3, 3, 2, 1, 10],
  );
  assert.equal(r.methods.edit!.known, 1);
  assert.equal(r.methods.base!.lines, 1);
});
test("weeks use scores, SHA ties and full PR cost with paired project differences", () => {
  const rows = [
    row("b", 1, 1, 3, 6, false),
    row("a", 1, 3, 3, 4),
    row("c", 3, 96, 7, 0, false),
    row("d", 8, 99, 2, 1, false),
    row("e", 9, 1, 3, 3),
  ];
  const r = weeklyReview(
    rows,
    new Map([
      ["a", 9 * DAY],
      ["e", 15 * DAY],
    ]),
    "edit",
    ["base"],
  );
  // With a line price the one-line change beats the tied three-line change.
  assert.equal(r.methods.edit!.hits, 1);
  assert.equal(r.comparisons[0]!.recall.blocks, 1);
  rows[1]!.scores.lines = 1;
  const tied = weeklyReview(
    rows,
    new Map([
      ["a", 9 * DAY],
      ["e", 15 * DAY],
    ]),
    "edit",
    ["base"],
  );
  assert.equal(tied.methods.edit!.hits, 2);
  assert.equal(tied.comparisons[0]!.gained, 1);
  assert.equal(tied.comparisons[0]!.recall.difference, 0.5);
});
test("weekly replay rejects missing follow-ups and duplicate candidates", () => {
  const a = row("a", 2, 1, 2, 3);
  assert.throws(() => weeklyReview([a], new Map(), "edit", []), /report/);
  assert.throws(() => weeklyReview([a], new Map([["a", DAY]]), "edit", []), /report/);
  assert.throws(() => weeklyReview([a, a], new Map(), "edit", []), /commit/);
  assert.throws(() => weeklyReview([a], new Map([["a", 6 * DAY]]), "edit", ["bad"]), /input/);
});
