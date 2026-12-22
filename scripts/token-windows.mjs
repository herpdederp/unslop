// Freeze a vocabulary without labels. Estimate a conditional term weight
// using only projects from completed, earlier samples. Score each new
// cohort before incorporating any of its outcomes into the next table.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { samples, readCache, cachePath } from "../dist/src/defect-model/cache.js";
import {
  windowVocabulary,
  expectations,
  countWindows,
  windowScore,
} from "../dist/src/defect-model/window-score.js";
import { historyInputs } from "../dist/src/recurrence.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { development, projects, read, repositories, trainingKeys } from "./token-data.mjs";

const kinds = ["bpe", "syntax"];
const panels = ["priority", "external", "field"];
const table = (make) => Object.fromEntries(kinds.map((k) => [k, make(k)]));
const ref = (name) => read(new URL("../benchmarks/" + name + ".json", import.meta.url));
const digest = (data) => createHash("sha256").update(data).digest("hex");
const load = (dir, stem) => JSON.parse(gunzipSync(readFileSync(join(dir, stem + ".json.gz"))));
const store = (dir, stem, rows) =>
  writeFileSync(join(dir, stem + ".json.gz"), gzipSync(JSON.stringify(rows) + "\n", { level: 2 }));

async function seed(repos, dir, cache) {
  const vocab = table(() => windowVocabulary());
  const keys = await trainingKeys(repos, cache, ref("priority-fits").trainingDigest);
  const rows = Map.groupBy(keys, (r) => r[0]);
  const score = scorer(ref("history-fits").full.tokenWithoutPatch);
  const logits = [];
  let count = 0;
  for (const pin of development) {
    const repo = repos[pin.repo];
    const { labels, selected } = cohort(repo, pin);
    const inputs = rows.get(pin.repo);
    assert.equal(inputs.length, labels.length);
    const observed = historyInputs(repo, selected);
    const values = [];
    for (const [i, { commit, time, defect }] of labels.entries()) {
      const r = observed.next().value;
      assert.equal(r.commit, commit);
      assert.deepEqual(inputs[i].slice(0, 4), [pin.repo, commit, time, defect]);
      values.push([commit, score(r).score]);
    }
    assert(observed.next().done);
    logits.push([pin.repo, values]);
    const path = cachePath(cache, pin);
    const data = existsSync(path) ? await readCache(path, labels) : await samples(repo, pin, cache);
    for (const { label, tokens } of data) {
      if (parseInt(label.commit.slice(0, 8), 16) % 32 !== 0) continue;
      count++;
      for (const k of kinds) vocab[k].add(tokens[k]);
    }
    console.log("seed", pin.repo, values.length, count);
  }
  assert.equal(logits.length, rows.size);
  const keysByType = table((k) => vocab[k].finish());
  store(dir, "sequence-seed", { count, logits, keysByType });
  console.log("Vocabulary", count, keysByType.bpe.length, keysByType.syntax.length);
}

export function applyWindows(weights) {
  const apply = table((k) => windowScore(weights[k]));
  return (tokens) => table((k) => apply[k](tokens[k]));
}

async function train(repos, dir, cache) {
  const seeds = load(dir, "sequence-seed");
  const base = new Map(seeds.logits);
  const model = table((k) => countWindows(seeds.keysByType[k]));
  const seen = new Set();
  const owners = new Set();
  const sum = createHash("sha256");
  for (const sample of ["seed", ...panels]) {
    const prior = sample === "seed";
    const ranks = prior ? [] : load(dir, sample + "-history");
    const apply = prior ? null : applyWindows(table((k) => model[k].finish()));
    const scored = [];
    for (const pin of prior ? development : projects(sample)) {
      const id = pin.repo.toLowerCase();
      assert(!owners.has(id), "Repeated project");
      owners.add(id);
      const group = await samples(repos[pin.repo], pin, cache);
      const scores = [];
      const initial = base.get(pin.repo);
      for (const [i, { tokens, label }] of group.entries()) {
        const row = prior ? initial[i] : ranks[scored.length];
        assert.equal(label.commit, row[0]);
        assert(!seen.has(label.commit), "Repeated PR");
        seen.add(label.commit);
        const value = prior ? row[1] : row[4];
        scores.push(value);
        sum.update(JSON.stringify([label.repo, label.commit, label.defect, value]) + "\n");
        if (apply) scored.push([label.commit, apply(tokens)]);
      }
      // Updating these counts never modifies "apply". Its tables predate
      // the entire group, even its first repository.
      const expected = expectations(scores, group.filter((r) => r.label.defect).length);
      for (const [i, { tokens, label }] of group.entries()) {
        for (const kind of kinds) model[kind].add(tokens[kind], label.defect, expected[i]);
      }
      console.log("count", sample, pin.repo, group.length, seen.size);
    }
    assert.equal(scored.length, ranks.length);
    if (apply) store(dir, sample + "-sequences", scored);
  }
  const weights = table((k) => model[k].finish());
  for (const k of kinds) assert.equal(weights[k].documents, seen.size);
  const output = {
    training: sum.digest("hex"),
    repositories: owners.size,
    vocabularySample: seeds.count,
    ...weights,
  };
  const contents = JSON.stringify(output) + "\n";
  writeFileSync(join(dir, "sequence-weights.json"), contents);
  console.log("trained", seen.size, owners.size, weights.bpe.cases, digest(contents));
}

if (import.meta.main) {
  const [file, dir = "reports/token-defects", cache = ".work/token-cache", mode = "both"] =
    process.argv.slice(2);
  if (!file || !["seed", "train", "both"].includes(mode))
    throw new Error("Use node scripts/token-windows.mjs repos.json [results] [cache] [seed|train|both]");
  const repos = repositories(file);
  mkdirSync(dir, { recursive: true });
  if (mode !== "train") await seed(repos, dir, cache);
  if (mode !== "seed") await train(repos, dir, cache);
}
