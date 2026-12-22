// Separate, secondary test of recurrence in past messages, paths and code.
// Recompute the full sequence from Git even for dated or weekly subsets.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { cohort, horizon } from "../dist/src/defect-model/cohort.js";
import { historyInputs, metaColumns, codeColumns, width } from "../dist/src/recurrence.js";
import { train } from "../dist/src/priority/train.js";
import { recipes } from "../dist/src/priority/recipe.js";
import { comparison } from "../dist/src/priority/comparison.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { development, boundary, read, projects, repositories } from "./token-data.mjs";

const [map, study, output = "reports/token-defects", models = "benchmarks"] = process.argv.slice(2);
if (!map || !["fit", "priority", "external"].includes(study))
  throw new Error("Use node scripts/token-history.mjs repos.json fit|priority|external [output] [models]");
const repos = repositories(map);
mkdirSync(output, { recursive: true });
const write = (name, value) => writeFileSync(join(output, name + ".json"), JSON.stringify(value) + "\n");
const load = (name) => JSON.parse(gunzipSync(readFileSync(join(output, name + ".json.gz"))));
const meta = metaColumns.map((k) => ["message", k]);
const extra = codeColumns.map((k) => ["code", k]);
const { tokenRisk, tokenContext } = recipes([]);
function plus(base, code) {
  return { fields: [...base.fields, ...meta, ...code], words: true };
}
const methods = {
  tokenPast: plus(tokenRisk, extra),
  tokenWithoutPatch: plus(tokenContext, []),
  tokenWithoutHistoryCode: plus(tokenRisk, []),
  tokenWithSizes: plus(
    tokenRisk,
    extra.filter(([, k]) => k.endsWith(".n")),
  ),
};

function* observations(pins) {
  const seen = new Set();
  for (const pin of pins) {
    const path = repos[pin.repo];
    if (!path) throw new Error("Missing repository " + pin.repo);
    const { selected, labels } = cohort(path, pin);
    let n = 0;
    for (const r of historyInputs(path, selected)) {
      const label = labels[n];
      assert.equal(label.commit, r.commit);
      assert.equal(r.depth, Math.min(width, n++));
      assert.equal(r.skippedFiles, 0);
      assert(!seen.has(r.commit));
      seen.add(r.commit);
      yield { r, label };
    }
    assert.equal(n, labels.length);
    console.log(pin.repo, n, seen.size);
  }
}

function fit() {
  const full = [],
    mature = [],
    dictionary = new Map();
  const intern = (v) => {
    if (!dictionary.has(v)) dictionary.set(v, v);
    return dictionary.get(v);
  };
  const fields = methods.tokenPast.fields.map(([, k]) => k);
  for (const { r, label } of observations(development)) {
    const counts = Object.fromEntries(fields.map((k) => [k, r.counts[k] ?? 0]));
    for (const k of Object.keys(r.terms)) r.terms[k] = r.terms[k].map(intern);
    const item = { counts, terms: r.terms, project: label.repo, positive: label.defect };
    full.push(item);
    if (label.time + horizon < boundary) mature.push(item);
  }
  dictionary.clear();
  const control = read(new URL("../benchmarks/priority-fits.json", import.meta.url));
  const result = { full: {}, mature: {} };
  for (const [period, rows] of [
    ["mature", mature],
    ["full", full],
  ]) {
    for (const [name, recipe] of Object.entries(methods)) {
      const { model, steps } = train(rows, recipe);
      for (const field of ["training", "projects", "cases"])
        assert.equal(model[field], control[period].tokenContext[field]);
      scorer(model);
      console.log(period, name, model.training, steps);
      result[period][name] = model;
    }
  }
  write("history-fits", result);
}

function report(name, rows) {
  // The paired routine always contrasts its "tokenRisk" argument with
  // the other methods. Expose that score as tokenPast in these outputs.
  const keys = [
    "tokenRisk",
    "tokenWithoutPatch",
    "tokenWithoutHistoryCode",
    "tokenWithSizes",
    "tokenRules",
    "tokenBaseline",
    "tokenContext",
    "tokenStatic",
  ];
  const evaluate = (subset, metric = "slots", weekly = false) => {
    if (!subset.length) return null;
    const result = comparison(subset, keys, metric, weekly);
    result.methods.tokenPast = result.methods.tokenRisk;
    delete result.methods.tokenRisk;
    for (const d of Object.values(result.differences)) d.key = "tokenPast";
    return result;
  };
  const summary = {
    slots: evaluate(rows),
    mixed: evaluate(rows, "mixed"),
    fixed: evaluate(rows, "fixed"),
    weekly: evaluate(rows, "slots", true),
    product: evaluate(rows.map((r) => ({ ...r, positive: r.product }))),
    source: evaluate(rows.filter((r) => r.supported)),
    clean: evaluate(rows.filter((r) => !r.clipped && !r.historyClipped && !r.duplicate && !r.incomplete)),
    fullHistory: evaluate(rows.filter((r) => r.depth === width)),
  };
  const packed = rows.map(({ commit, depth, historyClipped, scores }) => [
    commit,
    depth,
    historyClipped,
    ...keys.slice(0, 4).map((k) => scores[k]),
  ]);
  writeFileSync(join(output, name + "-history.json.gz"), gzipSync(JSON.stringify(packed) + "\n"));
  write(name + "-history-summary", summary);
  console.log(name, summary.slots.total, summary.slots.cases, summary.slots.methods.tokenPast);
}

function evaluate() {
  const weights = read(join(models, "history-fits.json"));
  const staticModels = read(new URL("../benchmarks/priority-fits.json", import.meta.url));
  const baseline = read(new URL("../benchmarks/priority-model.json", import.meta.url));
  const sets = ["full", "mature"].map((period) => {
    const name = study + (period === "full" ? "" : "2026");
    const reference = load(name).flatMap((f) => f.rows);
    const score = scorer(period === "full" ? baseline : staticModels.mature.tokenRisk);
    const rank = Object.keys(methods).map((k) => [k, scorer(weights[period][k])]);
    let n = 0;
    function add(r, label) {
      if (period === "mature" && label.time < boundary) return;
      const row = reference[n++];
      assert.equal(row.commit, r.commit);
      assert.equal(row.repo, label.repo);
      assert.equal(row.time, label.time);
      assert.equal(row.positive, label.defect);
      assert.equal(row.product, label.product);
      assert.equal(row.scores.lines, r.counts.lines);
      assert.equal(row.scores.tokenRisk, score(r).score);
      row.depth = r.depth;
      row.historyClipped = r.historyClipped;
      row.scores.tokenStatic = row.scores.tokenRisk;
      for (const [k, fn] of rank) row.scores[k === "tokenPast" ? "tokenRisk" : k] = fn(r).score;
    }
    function finish() {
      assert.equal(n, reference.length);
      report(name, reference);
    }
    return { add, finish };
  });
  for (const { r, label } of observations(projects(study))) for (const s of sets) s.add(r, label);
  for (const s of sets) s.finish();
}
if (study === "fit") fit();
else evaluate();
