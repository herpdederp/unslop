import assert from "node:assert/strict";
import test from "node:test";
import { createReviewSelector } from "../src/edit-api.js";

test("an immediate review uses only the prefix and never reopens a spent slot", () => {
  const next = createReviewSelector();
  const items = Array.from({ length: 15 }, (_, i) => ({ commit: "id-" + i, score: i }));
  const decisions = items.map(next);
  assert.equal(decisions[0]!.percentile, 0.5);
  assert.equal(decisions[0]!.review, false);
  assert.equal(decisions[0]!.prior, 0);
  const chosen = decisions.findIndex((r) => r.review);
  assert(chosen > 0 && chosen < 8);
  assert.equal(decisions[chosen + 1]!.available, false);
  assert.equal(decisions[9]!.threshold, 0);
  assert.equal(decisions[9]!.review, false);
  assert.equal(decisions[10]!.review, true);
  assert.equal(decisions[10]!.position, 1);
  assert.equal(decisions[10]!.prior, 10);
  assert.deepEqual(items.slice(0, 6).map(createReviewSelector()), decisions.slice(0, 6));
});

test("one slot per ten on declining, tied and irregular scores with bounded history", () => {
  for (const trend of [(n: number) => -n, () => 0, (n: number) => (n * 17) % 31]) {
    const next = createReviewSelector();
    for (let i = 0; i < 240; i += 10) {
      const rows = Array.from({ length: 10 }, (_, n) =>
        next({ commit: String(i + n).padStart(4, "0"), score: trend(i + n) }),
      );
      assert.equal(rows.filter((r) => r.review).length, 1);
      for (const [j, row] of rows.entries()) assert.equal(row.prior, Math.min(i + j, 128));
      if (trend(1) <= 0) assert.equal(rows[9]!.review, true);
    }
  }
});

test("arrival ties favor the lower ID and rejected arrivals consume no history", () => {
  const next = createReviewSelector();
  const item = { commit: "c", score: 1 };
  next(item);
  item.score = 0;
  assert.throws(() => next(item), /Repeated/);
  assert.throws(() => next({ commit: "b", score: Number.NaN }), /finite/);
  assert.throws(() => next({ commit: "", score: 1 }), /change ID/);
  const second = next({ commit: "d", score: 1 });
  assert.equal(second.position, 2);
  assert.equal(second.prior, 1);
  assert.equal(second.percentile, 0.25);
  assert.equal(next({ commit: "a", score: 1 }).percentile, 2.5 / 3);
});
