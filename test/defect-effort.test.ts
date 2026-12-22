import assert from "node:assert/strict";
import test from "node:test";
import { allocate, effort } from "../src/defect-model/effort.js";
import type { Prediction } from "../src/defect-model/evaluate.js";
import { balanceQueue, selectQueue } from "../src/defect-model/budget.js";
import { cli } from "../src/defect-model/cli.js";

test("the live queue and benchmark can use the same whole-change limits", async () => {
  assert.deepEqual(
    selectQueue([20, 3, 4, 2, 0], 2, 5, (v) => v),
    {
      slots: 2,
      available: 5,
      chosen: [3, 2],
      used: 5,
      skipped: 2,
    },
  );
  assert.throws(() => selectQueue([NaN], 1, 0, (v) => v), /line count/);
  assert.throws(() => selectQueue([0], 1, -1, (v) => v), /review limit/);
  await assert.rejects(cli(["score", "--line-budget", "0.5"]), /nonnegative/);
  await assert.rejects(cli(["lines", "--line-budget", "5"]), /requires score/);
  await assert.rejects(cli(["score", "--balance"]), /requires --line-budget/);
});

function row(repo: string, id: number, lines: number, blocked = 0): Prediction {
  return {
    commit: repo + "-" + id,
    repo,
    cohort: "fixture",
    time: 1,
    positive: id === 2,
    product: null,
    clipped: false,
    code: true,
    incomplete: false,
    scores: { lines, blocked, weakened: 0, priority: 10 - id, other: id },
  };
}

test("oversized changes cannot consume capacity from another project", () => {
  const a = [row("a", 1, 90), row("a", 2, 7), row("a", 3, 3)];
  const b = [row("b", 1, 1), row("b", 2, 3), row("b", 3, 1)];
  const { slots, available, used, chosen, skipped } = allocate(a, 10);
  assert.deepEqual([slots, available, used, skipped], [1, 10, 7, 1]);
  assert.deepEqual(chosen, [a[1]]);
  const cost = effort(a.concat(b), "other", ["priority"])[10]!;
  assert.equal(cost.available, 10);
  assert.equal(cost.slots, 2);
  assert.equal(cost.methods.priority!.hits, 1);
  assert.equal(cost.methods.priority!.n, 1);
  assert.equal(cost.methods.priority!.paired!.gained, 1);
  assert.equal(cost.methods.priority!.paired!.lost, 0);
});

test("the alarm budget reproduces the actual flagged rows and handles zero alarms", () => {
  const rows = [row("a", 1, 100), row("a", 2, 4, 1), row("a", 3, 3, 1), row("b", 1, 1)];
  const r = effort(rows, "other", ["priority"]);
  const alarms = r.blocked!;
  assert.equal(alarms.base, "blocked");
  assert.deepEqual([alarms.slots, alarms.available], [2, 7]);
  assert.equal(alarms.methods.blocked!.used, 7);
  assert.equal(alarms.methods.blocked!.hits, 1);
  assert.equal(alarms.methods.priority!.hits, 1);
  assert.equal(r.blockedSlots!.methods.priority!.used, 104);
  assert.equal(r.blockedSlots!.methods.blocked!.used, 7);
  assert.equal(r.weakened!.methods.priority!.n, 0);
  assert.equal(r.weakened!.methods.priority!.used, 0);
});

test("a common cost per line can fill more slots without looking at labels", () => {
  const rows = [row("a", 1, 9), row("a", 2, 4, 1), row("a", 3, 6, 1), row("a", 4, 4)];
  const plain = allocate(rows, "blocked");
  assert.deepEqual(plain.chosen, [rows[0]]);
  const balanced = allocate(rows, "blocked", "priority");
  assert.equal(balanced.chosen.length, 2);
  assert(balanced.used <= 10);
  assert.equal(balanced.skipped, 1);
  const result = effort(rows, "other", ["priority"], true).blocked!;
  assert.equal(result.methods.blocked!.n, 2);
  assert.equal(result.methods.blocked!.used, 10);
  assert.equal(result.methods.priority!.n, 2);
  const flipped = rows.map((r) => ({ ...r, positive: !r.positive }));
  assert.deepEqual(
    allocate(flipped, "blocked", "priority").chosen.map((r) => r.commit),
    balanced.chosen.map((r) => r.commit),
  );
});

test("balanced queues honor both limits, including zero-cost changes and ties", () => {
  const rows = [row("a", 1, 22), row("a", 2, 8), row("a", 3, 9), row("a", 4, 9), row("a", 5, 0)];
  const cost = (r: Prediction) => r.scores.lines!;
  for (const slots of [0, 1, 2, 4, 12]) {
    for (const max of [0, 5, 8, 17, 22, 25, 26, 88]) {
      const result = balanceQueue(rows, slots, max, cost, (r) => r.scores.priority!);
      assert.equal(
        result.chosen.length,
        Math.min(slots, [0, 8, 17, 26, 48].filter((v) => v <= max).length),
      );
      assert.equal(
        result.used,
        result.chosen.reduce((n, r) => n + cost(r), 0),
      );
      assert(result.used <= max);
    }
  }
  assert.deepEqual(
    balanceQueue(rows, 3, 17, cost, () => 0).chosen.map((r) => r.commit),
    ["a-5", "a-2", "a-3"],
  );
  assert.deepEqual(balanceQueue(rows, 3, 99, cost, () => 0).chosen, rows.slice(0, 3));
});
