// Optional end-to-end measurement from Git objects to scores. No benchmark
// caches, training, labels or common sample selection in the timed blocks.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { detect } from "../dist/src/defect-model/evidence.js";
import { inputs } from "../dist/src/priority/queue.js";
import { indicators } from "../dist/src/priority/recipe.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { editTokens } from "../dist/src/edit-tokens.js";
import { historyInputs } from "../dist/src/recurrence.js";
import { projects, read, repositories } from "./token-data.mjs";

const [locations, sample = "priority", folder = "reports/token-defects", mode = "patch"] =
  process.argv.slice(2);
if (!locations || !["priority", "external", "field"].includes(sample) || !["patch", "edits"].includes(mode))
  throw new Error(
    "Use node scripts/token-speed.mjs repos.json [priority|external|field] [report-dir] [patch|edits]",
  );
const direct = mode === "edits";
const expected = new Map();
for (const fold of JSON.parse(gunzipSync(readFileSync(join(folder, sample + ".json.gz"))))) {
  for (const r of fold.rows)
    expected.set(r.commit, [r.scores.tokenRisk, r.scores.tokenRules, r.scores.lines]);
}
if (direct) {
  const records = JSON.parse(gunzipSync(readFileSync(join(folder, sample + "-edits.json.gz"))));
  assert.equal(records.length, expected.size);
  for (const [commit, original, lines, score] of records) {
    const e = expected.get(commit);
    assert.deepEqual([original, lines], [e[0], e[2]]);
    assert(Number.isFinite(score));
    e[0] = score;
  }
}
const repos = repositories(locations);
const patch = scorer(read(new URL("../benchmarks/priority-model.json", import.meta.url)));
const rules = scorer(read(new URL("../benchmarks/priority-fits.json", import.meta.url)).full.tokenRules);
const data = [];
const terms = { title: [], body: [], path: [] };
for (const [i, pin] of projects(sample).entries()) {
  const path = repos[pin.repo];
  const { selected } = cohort(path, pin);
  // Use each project's first 32 changes for a history-aware tokenizer.
  // Reordering them would change their scores and the amount of work.
  const rows = direct
    ? selected.slice(0, 32)
    : selected.toSorted((a, b) => (a.commit < b.commit ? -1 : 1)).slice(0, 32);
  const methods = {
    [mode]: () =>
      direct
        ? Array.from(historyInputs(path, rows), (v) => [v.commit, editTokens(v).score, v.counts.lines])
        : Array.from(inputs(path, rows), (v) => [v.commit, patch(v).score, v.counts.lines]),
    rules: () =>
      Array.from(detect(path, rows), (e) => [e.commit, rules({ counts: indicators(e), terms }).score]),
  };
  // Take two independent reads. Reverse the order on the second pass,
  // alternating which implementation goes first across projects.
  const runs = [];
  let lines = 0;
  for (let pass = 0; pass < 2; pass++) {
    const times = {};
    for (const name of (pass + i) % 2 ? ["rules", mode] : [mode, "rules"]) {
      const start = performance.now();
      const scores = methods[name]();
      times[name] = performance.now() - start;
      assert.equal(scores.length, rows.length);
      for (const [j, [sha, score, size]] of scores.entries()) {
        assert.equal(sha, rows[j].commit);
        const result = expected.get(sha);
        assert.equal(score, result[name === mode ? 0 : 1], sha);
        if (name === mode) {
          assert.equal(size, result[2]);
          if (!pass) lines += size;
        }
      }
    }
    runs.push(times);
  }
  data.push({ repo: pin.repo, n: rows.length, lines, runs });
  console.log(pin.repo, rows.length, lines, Math.round(runs[1][mode]), Math.round(runs[1].rules));
}
const n = data.reduce((t, r) => t + r.n, 0);
const lines = data.reduce((t, r) => t + r.lines, 0);
const msPerChange = (k) => data.flatMap((d) => d.runs).reduce((t, r) => t + r[k], 0) / (2 * n);
const summary = { n, lines, [mode + "Ms"]: msPerChange(mode), rulesMs: msPerChange("rules") };
console.log(JSON.stringify(summary));
const environment = { node: process.version, platform: process.platform, arch: process.arch };
writeFileSync(
  join(folder, sample + (direct ? "-edits" : "") + "-speed.json"),
  JSON.stringify({ environment, summary, data }, null, 2) + "\n",
);
