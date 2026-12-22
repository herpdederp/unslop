import assert from "node:assert/strict";
import test from "node:test";
import { focus, locations } from "../src/defect-model/lines.js";
import { linkedCommits, locationReport, measureLines } from "../src/defect-model/localization.js";
import { chance } from "../src/defect-model/metrics.js";
import { trackLines } from "../src/defect-model/repairs.js";

const label = {
  commit: "a".repeat(40),
  repo: "test/project",
  time: 1000,
  cohort: "test",
  defect: true,
  product: true,
  sources: ["pull/7", "issues/9", "commit/" + "c".repeat(40)],
};

test("line ranking uses original coordinates, deleted context and neighbors inside each hunk", () => {
  const path = "src/api.ts";
  const diff =
    "@@ -3 +3,6 @@\n-useIt(a);\n+// ignored\n+useIt(a);\n+if (b) {\n+  writeIt(b);\n+}\n+useIt(a);\n@@ -12,0 +18 @@\n+useIt(a);\n";
  const file = { diff, path, added: 7, removed: 1 };
  const rows = locations([file, { ...file, path: "src/api.spec.ts" }, { ...file, path: "README.md" }]);
  assert.deepEqual(
    rows.map((r) => r.line),
    [4, 5, 6, 8, 18],
  );
  const [a, b, c, d, e] = rows;
  assert.equal(a!.changed, 0);
  assert.equal(a!.carried, 2);
  assert.equal(a!.next, 1);
  assert.equal(b!.changedOperations, 1);
  assert.equal(c!.previous, 1);
  assert.equal(c!.uniqueOperations, 1);
  assert.equal(c!.fresh, 2);
  assert.equal(d!.uniqueOperations, 0);
  assert.equal(d!.mostFrequent, 3);
  assert.equal(e!.previous, 0);
  assert.equal(e!.changed, e!.tokens);
  assert.ok(e!.score > a!.score);
  assert.equal(c!.score, focus(c!));
  assert.doesNotMatch(JSON.stringify(rows), /writeIt|useIt/);
  assert.throws(() => locations([{ ...file, added: 8 }]), /Missing additions/);
  assert.throws(() => locations([{ ...file, diff: diff.replace("+3,6", "+3,7") }]), /Incomplete hunk/);
});

test("only an exact first-parent link, regardless of its title, can supply a repair location", () => {
  const repair = "b".repeat(40);
  const links = linkedCommits([label], new Set([repair]), { "pull/7": repair });
  assert.equal(links.listed, 2);
  assert.equal(links.exact, 1);
  const original = { commit: label.commit, time: label.time, subject: "feat" };
  const state = trackLines([label], links.observe);
  const path = "src/main.js";
  state.apply(original, [{ path, added: 2, removed: 0, diff: "@@ -0,0 +1,2 @@\n+a();\n+b();\n" }]);
  state.apply({ commit: "d", time: 2000, subject: "fix: unrelated" }, [
    { path, added: 0, removed: 1, diff: "@@ -1 +0,0 @@\n-a();\n" },
  ]);
  state.apply({ commit: repair, time: 3000, subject: "adjust call" }, [
    { path, added: 1, removed: 1, diff: "@@ -1 +1 @@\n-b();\n+c();\n" },
  ]);
  assert.deepEqual(links.matched, [{ commit: label.commit, repair, path, line: 2 }]);
  assert.throws(() => linkedCommits([label], new Set([repair]), {}));
});

test("line budgets are per PR with source-order ties, random expectation and before-side exclusion", () => {
  const path = "src/x.ts";
  const files = [
    {
      path,
      added: 11,
      removed: 0,
      diff: "@@ -0,0 +1,11 @@\n" + "+run();\n".repeat(10) + "+if (!shouldSkip(input)) return run(input);\n",
    },
  ];
  const a = locations(files, false, (t) => t.length),
    b = locations(files, true);
  const hit = new Set([path + "\0" + 11]);
  const sample = measureLines(label, a, b, [{ path, line: 11, side: "before" }], hit);
  assert.equal(sample.methods.exact.budgets[10]!.hits, 0);
  assert.equal(sample.methods.focus.budgets[10]!.hits, 1);
  assert.equal(sample.methods.order.budgets[10]!.n, 2);
  assert.equal(sample.methods.order.budgets[5]!.n, 1);
  assert.equal(sample.methods.order.budgets[20]!.n, 3);
  assert.equal(sample.methods.focus.auc, 1);
  const { overall, product } = locationReport([sample]);
  assert.equal(overall.cases, 1);
  assert.equal(product.methods.focus!.budgets[10]!.found, 1);
  assert.equal(product.methods.exact!.budgets[10]!.tieFound, chance(11, 1, 2));
  assert.equal(product.methods.exact!.paired!.gained, 1);
  assert.ok(Math.abs(overall.random[10]!.found - 2 / 11) < 1e-12);
  assert.ok(Math.abs(chance(4, 2, 2) - 5 / 6) < 1e-12);
  assert.equal(chance(4, 2, 3), 1);
  assert.equal(chance(4, 0, 2), 0);
  assert.throws(() => measureLines(label, a, b, [], new Set()), /Invalid localization/);
  assert.throws(() => measureLines(label, a, b, [], new Set(["missing"])), /Missing tracked/);
});
