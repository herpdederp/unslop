import assert from "node:assert/strict";
import { test } from "node:test";
import type { Patch } from "../src/defect-model/diff.js";
import { codeColumns, metaColumns, recurrence, sequences, width } from "../src/recurrence.js";

function patch(text: string, path = "lib/main.ts"): Patch {
  return { path, added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+" + text + "\n" };
}
const blank = { title: [], path: [], body: [] };
const terms = { ...blank, title: ["cache", "key", "key"] };

test("repetition is causal, scoped to a fresh repository and bounded by prior landings", () => {
  const next = recurrence();
  const first = next([], terms);
  assert.equal(first.counts["past.title.n"], 2);
  assert.equal(first.counts["past.title.peak"], 0);
  assert.equal(first.counts["past.title.nearest"], 0);
  assert.deepEqual(Object.keys(first.counts), [...metaColumns, ...codeColumns]);
  assert.equal(width, 128);
  for (let i = 1; i < width; i++) next([], blank);
  const last = next([], terms).counts;
  assert.equal(last["past.title.peak"], 1);
  assert.equal(last["past.title.rHot"], 0);
  assert.equal(last["past.title.nearest"], 2 / 3);
  const immediate = next([], terms).counts;
  assert.equal(immediate["past.title.peak"], 1);
  assert.equal(immediate["past.title.rHot"], 2 / 5);
  assert.equal(immediate["past.title.rMost"], 2 / 5);
  assert.equal(immediate["past.title.rCommon"], 2 / 5);
  for (let j = 0; j < width; j++) next([], blank);
  assert.deepEqual(next([], terms), first);
  assert.deepEqual(recurrence()([], terms), first);
});

test("patterns cannot join edits across sides, hunks, non-source files, or file boundaries", () => {
  const single = patch("cache.read(key);");
  const partial = { ...single, diff: "@@ -1 +1 @@\n-cache.\n+read\n@@ -6 +7 @@\n+cache.\n" };
  const split = sequences(
    [partial, patch("read"), patch("cache.read(key);", "lib/a.test.ts"), { ...single, binary: true }],
    blank,
  );
  assert.equal(split.sets.pair!.size, 0);
  assert.equal(split.sets.spec!.size, 1);
  assert.equal(split.sets.src!.size, 1);
  const before = recurrence();
  const a = before([single], blank).counts;
  const b = before([single], blank).counts;
  assert.deepEqual(sequences([single], blank).sets.pair, new Set(["cache . read", "read ( key"]));
  assert.equal(a["past.pair.n"], 2);
  assert.equal(a["past.pair.peak"], 0);
  assert.equal(b["past.pair.peak"], 1);
  assert.equal(b["past.pair.nearest"], 2 / 3);
  assert.equal(b["past.op.peak"], 1);
  assert.equal(b["past.spec.n"], 0);
  assert.equal(b["past.file.peak"], 1);
});

test("limits are reported and token histories preserve changes at the boundary", () => {
  const huge = patch("a ".repeat(33000));
  assert.equal(recurrence()([huge], blank).clipped, true);
  const many = Array.from({ length: 513 }, (_, i) => patch("x", "docs/" + i + ".md"));
  const result = recurrence()(many, blank);
  assert.equal(result.clipped, true);
  assert.equal(result.counts["past.file.n"], 512);
  const state = recurrence();
  state([], terms);
  for (let i = 0; i < 7; i++) state([], blank);
  assert.equal(state([], terms).counts["past.title.rHot"], 0.4);
  for (let i = 0; i < 8; i++) state([], blank);
  const late = state([], terms).counts;
  assert.equal(late["past.title.rHot"], 0);
  assert.equal(late["past.title.peak"], 2);
});
