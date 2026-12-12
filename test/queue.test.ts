import { test } from "node:test";
import assert from "node:assert/strict";
import { gitTreeId } from "../src/source.js";
import { groupCandidates, groupVerdict, type Member } from "../src/service/queue.js";
import { doc } from "./decisions.js";
import { policy } from "./fixtures.js";

test("T9.group · ordered intermediates need their own results for the current base and final SHA", () => {
  const base = { sha: "0".repeat(40), files: { "readme.md": "Start" } };
  function item(change: string, predecessor: string, commit: string, head: string, update: string) {
    const files = { "readme.md": update };
    return {
      change,
      predecessor,
      commit: commit.repeat(40),
      head: head.repeat(40),
      spec: doc,
      files,
      tree: gitTreeId(files),
    };
  }
  const first = item("C-first", base.sha, "1", "a", "Step one"),
    second = item("C-next", first.commit, "2", "b", "Step two");
  const group = (...members: Member[]) =>
    groupCandidates(policy(), base, second.commit, members).map((m) => m.binding);
  const targets = group(first, second);
  assert.equal(targets[1]?.base, first.commit);
  assert.equal(targets[0]?.checkSha, second.commit);
  const results = targets.map((binding) => ({ binding, success: true }));
  assert.ok(groupVerdict(targets, results));
  assert.equal(groupVerdict(targets, [...results].reverse()), false);
  assert.equal(groupVerdict(targets, [results[0]!]), false);
  assert.equal(groupVerdict(targets, [results[0]!, { ...results[1]!, success: false }]), false);
  assert.equal(groupVerdict(group({ ...first, head: "c".repeat(40) }, second), results), false);
  assert.throws(() => group({ ...first, tree: second.tree }, second), /group-tree/);
  assert.throws(() => group(first, { ...second, predecessor: base.sha }), /group-order/);
  assert.throws(() => group(first, { ...second, change: first.change }), /ambiguous-group/);
  assert.throws(() => group(first), /ambiguous-group/);
});
