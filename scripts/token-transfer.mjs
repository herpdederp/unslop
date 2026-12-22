// Exploratory replay of the frozen intent score on two earlier test sets.
// Leave their original predictions and reports intact. No additional fitting.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { samples } from "../dist/src/defect-model/cache.js";
import { prepare } from "../dist/src/defect-model/prepare.js";
import { prepareIntent } from "../dist/src/defect-model/rank-intent.js";
import { activity } from "../dist/src/defect-model/review.js";
import { intentScores } from "../dist/src/defect-model/intent.js";
import { paired } from "../dist/src/defect-model/paired.js";
import { effort } from "../dist/src/defect-model/effort.js";
import { compare, grouped } from "../dist/src/defect-model/summary.js";

const [locations, directory = "reports/token-defects", cache = ".work/token-cache"] = process.argv.slice(2);
if (!locations) throw new Error("Use node scripts/token-transfer.mjs repos.json [report-dir] [cache-dir]");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const repos = read(locations);
const measures = [
  "intent",
  "intentChars",
  "intentPlain",
  "intentCount",
  "combined",
  "combinedChars",
  "activity",
  "activityChars",
  "detectors",
  "baseline",
  "blocked",
  "weakened",
  "lines",
];
async function replay(study) {
  const path = join(directory, study + ".json.gz");
  const rows = JSON.parse(gunzipSync(readFileSync(path))).flatMap((run) => run.rows);
  const bySHA = new Map(rows.map((r) => [r.commit, r]));
  assert.equal(bySHA.size, rows.length);
  const fixtures = read(new URL("../benchmarks/defects-" + study + ".json", import.meta.url));
  for (const pin of fixtures) {
    const path = repos[pin.repo];
    if (!path) throw new Error("Repository location required for " + pin.repo);
    const data = await samples(path, pin, cache);
    prepare(path, pin, cache, data, study === "panel");
    prepareIntent(path, data);
    for (const { label, evidence, review, editIntent } of data) {
      const row = bySHA.get(label.commit);
      assert(row && row.repo === pin.repo && row.time === label.time);
      assert.equal(row.positive, label.defect);
      assert.equal(row.product, label.product);
      assert.equal(row.scores.activity, activity(review.profile).activity);
      const scores = { ...row.scores, ...intentScores(editIntent, review.profile, evidence.flags) };
      row.scores = Object.fromEntries(measures.map((key) => [key, scores[key]]));
      bySHA.delete(row.commit);
    }
    console.log(study, pin.repo, data.length);
  }
  assert.equal(bySHA.size, 0);
  return rows;
}

function summary(rows) {
  const base = "intentChars";
  const overall = compare(rows, base);
  const projects = grouped(rows.map((r) => ({ ...r, time: 0 })));
  const projectBlocks = overall.paired.map(({ key, base }) => paired(projects, key, base));
  const product = compare(
    rows.map((r) => ({ ...r, positive: r.product })),
    base,
  );
  const limits = effort(rows, base, measures);
  const balanced = effort(rows, base, measures, true);
  const hits = (key) => overall.methods[key].budgets[10].hits;
  console.log(
    projects.length,
    "projects,",
    rows.length,
    "landings,",
    overall.cases,
    "linked,",
    hits("intent"),
    "intent,",
    hits("intentChars"),
    "characters,",
    hits("detectors"),
    "detectors",
  );
  return { overall, product, projectBlocks, limits, balanced };
}

const first = await replay("confirmation"),
  second = await replay("panel");
const projects = new Set(first.map((r) => r.repo));
assert(!second.some((r) => projects.has(r.repo)));
const result = {
  confirmation: summary(first),
  panel: summary(second),
  pooled: summary(first.concat(second)),
};
writeFileSync(join(directory, "transfer-summary.json"), JSON.stringify(result, null, 2) + "\n");
