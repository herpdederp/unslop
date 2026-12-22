// Offline development only. No held-out labels, project offsets or paths in the deployed weights.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { horizon } from "../dist/src/defect-model/cohort.js";
import { recipes } from "../dist/src/priority/recipe.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { train } from "../dist/src/priority/train.js";
import { development, measurements, repositories, boundary, saveKeys, trainingKey } from "./token-data.mjs";

const [locations, output = "reports/token-defects/weights", cache = ".work/token-cache"] =
  process.argv.slice(2);
if (!locations) throw new Error("Use npm run fit:tokens -- repos.json [weight-dir] [cache-dir]");
const repos = repositories(locations);
mkdirSync(output, { recursive: true });
const write = (file, value) => writeFileSync(join(output, file), JSON.stringify(value) + "\n");

const all = [],
  early = [],
  checks = [];
const words = new Map();
function intern(word) {
  const prior = words.get(word);
  if (prior !== undefined) return prior;
  words.set(word, word);
  return word;
}
const features = recipes([]).tokenRisk.fields.map(([, key]) => key);
for await (const { observation, label, tokens } of measurements(development, repos, cache)) {
  // Keep the sparse terms, drop unrelated measurements and give every
  // record the same field order to bound the heap for large replications.
  const counts = Object.fromEntries(features.map((key) => [key, observation.counts[key] ?? 0]));
  for (const [key, value] of Object.entries(observation.counts))
    if (key.startsWith("rule.")) counts[key] = value;
  const terms = observation.terms;
  for (const key of ["title", "path", "body"]) terms[key] = terms[key].map(intern);
  const row = {
    counts,
    terms,
    positive: label.defect,
    project: label.repo,
    clipped: observation.clipped,
    skippedFiles: observation.skippedFiles,
  };
  all.push(row);
  if (label.time + horizon < boundary) early.push(row);
  checks.push(trainingKey({ label, tokens }));
}
words.clear();
assert.equal(all.length, 155541);
assert.equal(all.filter((r) => r.positive).length, 4187);
const outputModels = { trainingDigest: saveKeys(cache, checks), full: {}, mature: {} };
checks.length = 0;
for (const [period, samples] of [
  ["full", all],
  ["mature", early],
]) {
  const kinds = new Set();
  for (const { counts } of samples)
    for (const key of Object.keys(counts)) if (key.startsWith("rule.")) kinds.add(key);
  for (const [method, recipe] of Object.entries(recipes([...kinds]))) {
    const { model, steps } = train(samples, recipe);
    scorer(model);
    console.error(
      period,
      method,
      model.training,
      model.cases,
      model.projects,
      model.fields.length,
      model.terms.length,
      steps,
      "steps",
    );
    if (period === "full" && method === "tokenRisk") write("priority-model.json", model);
    else outputModels[period][method] = model;
  }
}
write("priority-fits.json", outputModels);
