// Report the ordered tests in field-protocol.md. Only the full field
// sample can pass. Other cohorts and time slices are descriptive.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { interval } from "../dist/src/defect-model/paired.js";

const [dir = "reports/token-defects", sample = "field"] = process.argv.slice(2);
assert(["priority", "external", "field"].includes(sample));
const steps = [["tokenRules", "tokenBaseline"], ["tokenEditCount", "tokenEditLength"], ["tokenEditTests"]];
for (const name of [sample, sample + "2026"]) {
  const read = (suffix) => JSON.parse(readFileSync(join(dir, name + "-" + suffix + ".json")));
  const projects = read("limits-projects");
  const {
    report: { balanced },
  } = read("limits");
  const cols = ["hits", "product", "linked", "repair", "opened", "lines"];
  const table = [
    [
      "repository",
      "PRs",
      "cases",
      "product",
      "linked",
      "repair",
      "slots",
      "lineCap",
      "method",
      ...cols.map((k) => "selected_" + k),
    ],
  ];
  const edits = JSON.parse(gunzipSync(readFileSync(join(dir, name + "-edits.json.gz"))));
  const selections = createHash("sha256");
  const methods = Object.keys(balanced.stats);
  const totals = {};
  let slots = 0,
    lines = 0,
    n = 0,
    cases = 0,
    expected = 0;
  const repos = new Set();
  for (const p of projects) {
    assert(!repos.has(p.repo));
    repos.add(p.repo);
    assert(/^[a-zA-Z0-9_][\w.-]*\/[\w.-]+$/.test(p.repo));
    const plan = p.plans.balanced;
    assert.equal(plan.capacity, Math.ceil(p.total / 10));
    // Exercise the public allocator on the compact chronological inputs.
    // Hash the selected SHAs in project order and lexically within projects.
    const rows = edits.slice(n, n + p.total).map(([commit, , lines, score]) => ({ commit, lines, score }));
    const check = selectEditReviews(rows);
    assert.deepEqual(check.limits, { slots: plan.capacity, lines: plan.available });
    assert.equal(check.opened, plan.results.tokenEdits.opened);
    assert.equal(check.changedLines, plan.results.tokenEdits.lines);
    selections.update(
      check.rows
        .map((r) => r.commit)
        .sort()
        .join(""),
    );
    slots += plan.capacity;
    lines += plan.available;
    n += p.total;
    cases += p.cases;
    expected += (p.cases * plan.results.tokenEdits.opened) / p.total;
    for (const key of methods) {
      const x = plan.results[key];
      assert.equal(x.opened, plan.results.tokenEdits.opened);
      assert(x.lines <= plan.available && x.opened <= plan.capacity);
      assert(x.product <= x.hits && x.linked <= x.hits && x.hits <= Math.min(x.opened, p.cases));
      assert(x.repair <= x.opened);
      const agg = (totals[key] ??= {});
      for (const k of cols) {
        assert(Number.isSafeInteger(x[k]) && x[k] >= 0);
        agg[k] = (agg[k] ?? 0) + x[k];
      }
      table.push([
        p.repo,
        p.total,
        p.cases,
        p.product,
        p.linked,
        p.repair,
        plan.capacity,
        plan.available,
        key,
        ...cols.map((k) => x[k]),
      ]);
    }
  }
  assert.equal(n, edits.length);
  assert.deepEqual([slots, lines, cases], [balanced.slots, balanced.available, balanced.cases]);
  for (const key of methods) for (const k of cols) assert.equal(totals[key][k], balanced.stats[key][k]);
  const decision = [];
  const results = {};
  let active = name === "field";
  for (const keys of steps) {
    for (const key of keys) {
      const ref = balanced.comparisons["tokenEdits-" + key];
      const pairs = projects
        .filter((p) => p.cases)
        .map(({ plans, cases }) => {
          const s = plans.balanced.results;
          return [s.tokenEdits.hits - s[key].hits, cases];
        });
      const hits = totals.tokenEdits.hits - totals[key].hits;
      const recall = interval(pairs, 4000);
      assert.deepEqual(recall, ref.recall);
      assert.equal(hits, ref.gained - ref.lost);
      const wins = pairs.filter(([d]) => d > 0).length;
      const losses = pairs.filter(([d]) => d < 0).length;
      const omit = pairs.filter(([, c]) => c < cases).map(([d, c]) => (hits - d) / (cases - c));
      results[key] = {
        hits,
        gained: ref.gained,
        lost: ref.lost,
        recall,
        wins,
        losses,
        ties: pairs.length - wins - losses,
        withoutOneProject: omit.length ? [Math.min(...omit), Math.max(...omit)] : null,
      };
    }
    const pass = keys.every((k) => results[k].recall.low > 0);
    decision.push({ keys, result: active ? (pass ? "pass" : "fail") : "descriptive" });
    active = active && pass;
  }
  const output = {
    name,
    repositories: repos.size,
    changes: n,
    cases,
    slots,
    lines,
    selectedEditsSha256: selections.digest("hex"),
    expectedAtRandomForSlotsOnly: expected,
    decision,
    results,
    totals,
  };
  writeFileSync(join(dir, name + "-decision.json"), JSON.stringify(output, null, 2) + "\n");
  writeFileSync(join(dir, name + "-balanced.csv"), table.map((r) => r.join(",")).join("\n") + "\n");
  console.log(name, n, cases, totals.tokenEdits.hits, decision.map((d) => d.result).join(" "));
}
