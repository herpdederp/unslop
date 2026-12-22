// Re-read only the changes behind a public report. No messages, file paths,
// code fragments or individual vocabulary terms are written to the result.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { inputs } from "../dist/src/priority/queue.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { read, projects, repositories } from "./token-data.mjs";

const [locations, sample, dir = "reports/token-defects"] = process.argv.slice(2);
if (!locations || !["priority", "external", "field"].includes(sample))
  throw new Error("Use node scripts/token-reasons.mjs repos.json priority|external|field [report-dir]");
const repos = repositories(locations);
function explanations(name, model) {
  const rows = JSON.parse(gunzipSync(readFileSync(join(dir, name + ".json.gz")))).flatMap((f) => f.rows);
  const expected = new Map();
  for (const r of rows) if (r.positive) expected.set(r.commit, r.scores.tokenRisk);
  const results = {};
  const predict = scorer(model);
  function add(row) {
    const { commit, clipped, counts: c } = row;
    if (!expected.has(commit)) return;
    const { effects, score } = predict(row);
    assert.equal(score, expected.get(commit));
    assert.equal(row.skippedFiles, 0);
    assert.equal(effects.findings, 0);
    results[commit] = {
      lines: c.lines,
      files: c.files,
      operations: c.deltaOps,
      title: c.inTitle,
      tests: c.inTests,
      clipped,
      score,
      effects,
    };
    expected.delete(commit);
  }
  function finish() {
    assert.equal(expected.size, 0);
    console.log(name, Object.keys(results).length, "explanations");
    writeFileSync(join(dir, name + "-reasons.json"), JSON.stringify(results) + "\n");
  }
  return { add, finish };
}

const full = explanations(sample, read(new URL("../benchmarks/priority-model.json", import.meta.url)));
const dated = explanations(
  sample + "2026",
  read(new URL("../benchmarks/priority-fits.json", import.meta.url)).mature.tokenRisk,
);
for (const pin of projects(sample)) {
  const path = repos[pin.repo];
  const { selected, labels } = cohort(path, pin);
  const cases = selected.filter((r, i) => labels[i].defect);
  let n = 0;
  for (const row of inputs(path, cases)) {
    assert.equal(row.commit, cases[n++].commit);
    full.add(row);
    dated.add(row);
  }
  console.log(pin.repo, n);
}
full.finish();
dated.finish();
