// Evaluate the locked tokenizer and controls on new projects. No fitting,
// corpus-wide vocabulary construction, or score tuning happens here.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { horizon } from "../dist/src/defect-model/cohort.js";
import { effort } from "../dist/src/defect-model/effort.js";
import { patternScores } from "../dist/src/defect-model/roles.js";
import { summarize } from "../dist/src/defect-model/metrics.js";
import { reportStudy, grouped } from "../dist/src/defect-model/summary.js";
import { comparison } from "../dist/src/priority/comparison.js";
import { recipes } from "../dist/src/priority/recipe.js";
import { scorer, byEffort, setupLines } from "../dist/src/priority/scorer.js";
import { read, projects, repositories, measurements, trainingKeys, boundary } from "./token-data.mjs";

const methods = Object.keys(recipes([]));
const controls = ["smallest", "unranked", "lines", "patterns", "areaCharacters", "areaTokens"];
const ranks = [...methods, ...controls];
const costMethods = methods;
const costName = (key) => key.replace(/^token/, "cost");

export function predict(models, keys) {
  assert.deepEqual(Object.keys(models).sort(), methods.toSorted());
  const hashes = new Set(keys.map((k) => k[1]));
  assert.equal(hashes.size, keys.length);
  const events = keys.filter((k) => k[3]).length,
    owners = new Set(keys.map((k) => k[0])).size;
  const functions = methods.map((key) => {
    const m = models[key];
    assert.equal(m.training, keys.length);
    assert.equal(m.cases, events);
    assert.equal(m.projects, owners);
    return [key, scorer(m)];
  });
  const code = new Set(keys.map((k) => k[4]).filter(Boolean)),
    mixed = new Set(keys.map((k) => k[5]).filter(Boolean));
  return ({ label, evidence, observation, tokens }) => {
    const { repo, cohort, time, commit, product, defect: positive } = label;
    assert(!hashes.has(commit), "Training SHA in test set");
    const scores = Object.fromEntries(functions.map(([name, score]) => [name, score(observation).score]));
    const { patterns, areaCharacters, areaTokens } = patternScores(tokens.profile);
    const flag = (name) => Number(evidence.flags.includes(name));
    const { lines, added } = observation.counts;
    Object.assign(scores, {
      lines,
      added,
      codeAdded: tokens.additions.lines,
      patterns,
      areaCharacters,
      areaTokens,
      blocked: flag("blocked"),
      calibrated: flag("calibrated-blocked"),
      growth: flag("growth"),
      weakened: flag("weakened"),
      smallest: -lines,
      unranked: 0,
    });
    return {
      repo,
      commit,
      time,
      cohort,
      product,
      positive,
      clipped: observation.clipped,
      supported: !!(observation.counts["existing.n"] || observation.counts["new.n"]),
      code: !!tokens.fingerprint,
      incomplete: evidence.incomplete || evidence.partialImports,
      duplicate: code.has(tokens.fingerprint) || mixed.has(tokens.profile.fingerprint),
      scores,
    };
  };
}

function checks(rows) {
  const subset = (group, basis = "slots", weekly = false) => comparison(group, ranks, basis, weekly);
  const product = rows.map((r) => ({ ...r, positive: r.product }));
  const clean = rows.filter((r) => !r.clipped && !r.incomplete && !r.duplicate);
  const complete = rows.filter((r) => !r.incomplete);
  const unique = rows.filter((r) => !r.duplicate);
  return {
    slots: subset(rows),
    mixed: subset(rows, "mixed"),
    fixed: subset(rows, "fixed"),
    weekly: subset(rows, "slots", true),
    weeklyMixed: subset(rows, "mixed", true),
    product: subset(product),
    productMixed: subset(product, "mixed"),
    clean: subset(clean),
    complete: subset(complete),
    unique: subset(unique),
    supported: subset(rows.filter((r) => r.supported)),
    passed: subset(rows.filter((r) => !r.scores.blocked)),
  };
}

// The --effort order depends only on the sizes in the visible queue.
// Recalculate it locally inside every new queue in the checks above.
function withEffort(rows) {
  for (const group of grouped(rows)) {
    const setup = setupLines(group.map((r) => r.scores.lines));
    for (const { scores } of group)
      for (const key of costMethods) scores[costName(key)] = byEffort(scores[key], scores.lines, setup);
  }
}

export function report(name, rows, model, output) {
  const reference = "tokenContext";
  const fold = { name, training: model.training, events: model.cases, rows };
  const comparisons = checks(rows);
  // Subsets and weekly summaries deliberately contain only the raw scores.
  // Effort scores for the complete per-project order are reported separately.
  const summary = reportStudy([fold], reference, false);

  withEffort(rows);
  const costKeys = costMethods.map(costName);
  const allocation = [...ranks, ...costKeys];
  const groups = grouped(rows);
  summary.overall = { ...summary.overall, ...summarize(groups, reference) };
  summary.byProject = Object.fromEntries(groups.map((g) => [g[0].repo, summarize([g], reference)]));
  const products = groups.map((g) => g.map((r) => ({ ...r, positive: r.product })));
  summary.subsets.product = { ...summary.subsets.product, ...summarize(products, reference) };
  summary.effort = effort(rows, reference, allocation);
  summary.balanced = effort(rows, reference, allocation, true);
  for (const key of methods) {
    const a = comparisons.slots.methods[key],
      b = summary.overall.methods[key].budgets[10];
    assert.deepEqual(
      [a.visits, a.lines, a.hits, a.product],
      [b.n, b.lines, b.hits, summary.subsets.product.methods[key].budgets[10].hits],
    );
  }
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, name + ".json.gz"), gzipSync(JSON.stringify([fold]) + "\n"));
  for (const [tag, value] of [
    ["summary", summary],
    ["comparisons", comparisons],
  ]) {
    writeFileSync(join(output, name + "-" + tag + ".json"), JSON.stringify(value, null, 2) + "\n");
  }
  console.log(name, rows.length, summary.overall.cases, "cases", summary.subsets.product.cases, "product");
  for (const key of methods) {
    const s = comparisons.slots.methods[key],
      m = comparisons.mixed.methods[key];
    console.log(key, s.hits, s.mean, m.hits, m.mean);
  }
}

if (import.meta.main) {
  const [locations, output = "reports/token-defects", cache = ".work/token-cache", weights = "benchmarks"] =
    process.argv.slice(2);
  if (!locations)
    throw new Error("Use npm run benchmark:priority -- repos.json [report-dir] [cache-dir] [weight-dir]");
  const repos = repositories(locations),
    pins = projects("priority");
  const previous = [
    "",
    "-reserve",
    "-independent",
    "-validation",
    "-confirmation",
    "-panel",
    "-replication",
    "-overflow",
    "-triples",
  ].flatMap((part) => read(new URL("../benchmarks/defects" + part + ".json", import.meta.url)));
  const used = new Set(previous.map((r) => r.repo.toLowerCase()));
  for (const pin of pins) assert(!used.has(pin.repo.toLowerCase()), "Previously evaluated project");
  const fits = read(join(weights, "priority-fits.json"));
  fits.full.tokenRisk = read(join(weights, "priority-model.json"));
  const train = await trainingKeys(repos, cache, fits.trainingDigest);
  const full = predict(fits.full, train),
    mature = predict(
      fits.mature,
      train.filter((k) => k[2] + horizon < boundary),
    );
  const rows = [],
    recent = [];
  for await (const row of measurements(pins, repos, cache)) {
    rows.push(full(row));
    if (row.label.time >= boundary) recent.push(mature(row));
  }
  report("priority", rows, fits.full.tokenRisk, output);
  report("priority2026", recent, fits.mature.tokenRisk, output);
}
