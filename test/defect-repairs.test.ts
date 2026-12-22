import assert from "node:assert/strict";
import test from "node:test";
import { horizon } from "../src/defect-model/cohort.js";
import { repairAssertions } from "../src/defect-model/repair-assertions.js";
import { trackLines } from "../src/defect-model/repairs.js";

const label = {
  commit: "a",
  repo: "test/project",
  time: 1000,
  cohort: "test",
  defect: false,
  product: false,
  sources: [],
};
const changes = (diff: string, added: number, removed: number, path = "file.ts") => [
  { path, diff, added, removed },
];
const original = changes("@@ -1,0 +2,3 @@\n+// note\n+original();\n+}\n", 3, 0);
const fix = changes("@@ -3 +3 @@\n-original();\n+fixed();\n", 1, 1);
const edit = (commit: string, subject = "feat: change", time = 5000) => ({ commit, subject, time });

test("a later fix must change the actual added line, after insertions and removals", () => {
  const replaced: unknown[] = [];
  const state = trackLines([label], (r) => replaced.push(r));
  state.apply(edit("a"), original);
  assert.ok(state.exposed.has("a"));
  state.apply(edit("b"), changes("@@ -0,0 +1,2 @@\n+let n=0;\n+let a=1;\n@@ -2 +3,0 @@\n-// note\n", 2, 1));
  state.apply(edit("c", "fix: adjacent"), changes("@@ -3 +3 @@\n-hello();\n+hello(2);\n", 1, 1));
  assert.deepEqual(state.events(), []);
  state.apply(
    edit("d", "fix(parser): corrected", label.time + horizon),
    changes("@@ -4 +4 @@\n-original();\n+fixed();\n", 1, 1),
  );
  assert.deepEqual(state.events(), [
    { commit: "a", repair: "d", lines: 1, at: new Date(label.time + horizon).toISOString() },
  ]);
  assert.deepEqual(replaced, [{ commit: "a", repair: "d", path: "file.ts", line: 3 }]);
});

test("repair sensitivity ignores unrelated subjects, prior replacements, trivia and late edits", () => {
  for (const event of [
    edit("b", "chore: format"),
    edit("b", "revert", label.time + horizon + 1),
    edit("b", "fix", label.time),
  ]) {
    const state = trackLines([label]);
    state.apply(edit("a"), original);
    state.apply(event, fix);
    state.apply(edit("c", "fix: update"), fix);
    assert.deepEqual(state.events(), []);
  }
  const test = trackLines([label]);
  test.apply(edit("a"), changes("@@ -0,0 +1,2 @@\n+// note\n+}\n", 2, 0));
  test.apply(edit("a"), changes("@@ -0,0 +1 @@\n+run();\n", 1, 0, "lib.test.ts"));
  assert.equal(test.exposed.size, 0);
});

test("repair checks count net assertion additions in complete JS/TS test files", () => {
  const path = "src/guard.test.ts";
  const test = 'it("guards",()=>{expect(guard()).toBe(true);});';
  assert.deepEqual(
    repairAssertions([
      { path, after: test },
      { path: "src/guard.ts", after: test },
    ]),
    { files: 1, before: 0, after: 1 },
  );
  assert.deepEqual(
    repairAssertions([
      { path, before: test },
      { path: "test/other.js", after: test },
    ]),
    { files: 2, before: 1, after: 1 },
  );
  assert.equal(repairAssertions([{ path, after: "// expect(value).toBe(0);" }]).after, 0);
  assert.equal(repairAssertions([{ path, after: "expect(" }]).after, null);
  assert.equal(repairAssertions([{ path, after: " ".repeat(1024 * 1024 + 1) }]).after, null);
  assert.equal(repairAssertions([{ path, after: test }], true).after, null);
});
