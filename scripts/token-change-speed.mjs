// Measure scoring from Git objects, including the extra pass for the
// operation history. Exclude cohort selection, process startup, review
// allocation and comparisons against the saved results from the timer.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { detect } from "../dist/src/defect-model/evidence.js";
import { indicators } from "../dist/src/priority/recipe.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { regionInputs } from "../dist/src/priority/region-inputs.js";
import { changeTokens } from "../dist/src/priority/change-score.js";
import { editTokens } from "../dist/src/edit-tokens.js";
import { historyInputs } from "../dist/src/recurrence.js";
import { checkLocks, frozen, readProject } from "./token-renew.mjs";
import { repositories } from "./token-data.mjs";

const methods = ["tokenChanges", "tokenEdits", "tokenRules"];
const rules = scorer(frozen("priority-fits").full.tokenRules);
const terms = { title: [], body: [], path: [] };

function score(repo, rows, key) {
  if (key === "tokenRules") {
    return Array.from(detect(repo, rows), (e) => [e.commit, rules({ counts: indicators(e), terms }).score]);
  }
  if (key === "tokenEdits") {
    return Array.from(historyInputs(repo, rows), (r) => [r.commit, editTokens(r).score, r.counts.lines]);
  }
  const stream = regionInputs(repo, rows);
  const result = Array.from(historyInputs(repo, rows), (r) => {
    const next = stream.next();
    assert(!next.done && next.value.commit === r.commit);
    return [r.commit, changeTokens(r, next.value.regions).score, r.counts.lines];
  });
  assert(stream.next().done);
  return result;
}

export function measure(repo, rows, reference, ordinal) {
  // Rotate the first pass across projects and reverse on pass two.
  const j = ordinal % methods.length;
  const order = methods.slice(j).concat(methods.slice(0, j));
  const runs = [];
  for (const sequence of [order, order.toReversed()]) {
    const run = {};
    for (const key of sequence) {
      const before = performance.now();
      const results = score(repo, rows, key);
      run[key] = performance.now() - before;
      assert.equal(rows.length, results.length);
      for (const [i, [commit, value, lines]] of results.entries()) {
        assert.equal(commit, rows[i].commit);
        assert.equal(commit, reference[i].commit);
        assert.equal(value, reference[i].scores[key]);
        if (key !== "tokenRules") assert.equal(lines, reference[i].scores.lines);
      }
    }
    runs.push(run);
  }
  return {
    n: rows.length,
    lines: reference.slice(0, rows.length).reduce((n, r) => n + r.scores.lines, 0),
    runs,
  };
}

export function summarize(data) {
  function sum(f) {
    return data.reduce((n, r) => n + f(r), 0);
  }
  const n = sum((r) => r.n);
  const byProject = data.map((r) =>
    Object.fromEntries(methods.map((k) => [k, (r.runs[0][k] + r.runs[1][k]) / (2 * r.n)])),
  );
  const stats = {};
  for (const k of methods) {
    const sorted = byProject.map((a) => a[k]).sort((a, b) => a - b);
    const q = (p) => sorted[Math.ceil(p * data.length) - 1];
    stats[k] = {
      meanMs: sum((r) => r.runs[0][k] + r.runs[1][k]) / (2 * n),
      medianProjectMs: q(0.5),
      p95ProjectMs: q(0.95),
      fasterThanRules: byProject.filter((t) => t[k] < t.tokenRules).length,
    };
  }
  return { projects: data.length, n, lines: sum((r) => r.lines), stats };
}

if (import.meta.main) {
  const [file, dir = "reports/token-defects"] = process.argv.slice(2);
  if (!file) throw Error("Use node scripts/token-change-speed.mjs repos.json [results]");
  const repos = repositories(file);
  const data = [];
  for (const [i, p] of checkLocks().entries()) {
    const repo = repos[p.repo],
      { selected } = cohort(repo, p);
    const item = measure(repo, selected.slice(0, 32), readProject(dir, p), i);
    data.push({ repo: p.repo, ...item });
    console.log(p.repo, item.n, item.lines);
  }
  const environment = { node: process.version, arch: process.arch, platform: process.platform };
  const summary = summarize(data);
  writeFileSync(
    join(dir, "renew-speed.json"),
    JSON.stringify({ environment, summary, data }, null, 2) + "\n",
  );
  console.log(summary);
}
