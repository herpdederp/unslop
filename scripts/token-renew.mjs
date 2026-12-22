// Replay the predeclared rankings. Extract each project's observations
// in first-parent order. The only training data are from earlier panels.
// Labels are joined to the scores after scoring the entire project.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { cohort, horizon } from "../dist/src/defect-model/cohort.js";
import { cachePath, extract, readCache, writeCache } from "../dist/src/defect-model/cache.js";
import { frequencyControl, windowScore } from "../dist/src/defect-model/window-score.js";
import { indicators } from "../dist/src/priority/recipe.js";
import { batches } from "../dist/src/priority/queue.js";
import { regionInputs } from "../dist/src/priority/region-inputs.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { historyInputs, width } from "../dist/src/recurrence.js";
import { boundary, projects, read, repositories, trainingKeys } from "./token-data.mjs";
import { predict } from "./token-priority.mjs";
import { frequencies } from "./token-external.mjs";
import { edits, controls } from "./token-edits.mjs";
import { changeScores } from "./token-regions.mjs";
import { applyWindows } from "./token-windows.mjs";
import { weightedScores } from "./token-weight-study.mjs";

export const frozen = (name) => read(new URL("../benchmarks/" + name + ".json", import.meta.url));
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const normalized = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");

export function checkLocks() {
  for (const name of ["renew-frame", "renew-lock", "renew-analysis", "renew-outcomes"]) {
    const lock = frozen(name);
    for (const [path, hash] of Object.entries(lock.digests)) {
      assert.match(path, /^(?:benchmarks|src|scripts)\/[a-zA-Z0-9._/-]+$/);
      assert(!path.split("/").includes(".."));
      assert.equal(sha256(normalized(new URL("../" + path, import.meta.url))), hash, path);
    }
  }
  const sample = frozen("renew-lock").projects;
  const frame = frozen("renew-frame").projects;
  const pins = projects("renew");
  assert.deepEqual(Object.keys(frame), Object.keys(sample));
  assert.deepEqual(
    pins.map((p) => p.repo),
    Object.keys(sample).filter((k) => sample[k].eligible),
  );
  const used = new Set();
  for (const earlier of [
    "",
    "-reserve",
    "-independent",
    "-validation",
    "-confirmation",
    "-panel",
    "-replication",
    "-overflow",
    "-triples",
    "-priority",
    "-external",
    "-field",
  ])
    for (const pin of frozen("defects" + earlier)) used.add(pin.repo.toLowerCase());
  for (const name of Object.keys(frame)) {
    assert(!used.has(name.toLowerCase()), "Repeated project");
    used.add(name.toLowerCase());
    assert.equal(frame[name].head, sample[name].head);
  }
  for (const p of pins) {
    assert.equal(p.digest, sample[p.repo].digest);
    assert.equal(p.head, sample[p.repo].head);
  }
  return pins;
}

const datedKeys = ["tokenRules", "tokenBaseline", "tokenRisk", "tokenContext", "tokenCombined"];
const pastKeys = ["tokenPast", "tokenWithoutPatch", "tokenWithoutHistoryCode", "tokenWithSizes"];

export async function makeScorer(repos, cache, table) {
  const fits = frozen("priority-fits");
  fits.full.tokenRisk = frozen("priority-model");
  const past = frozen("history-fits");
  const training = await trainingKeys(repos, cache, fits.trainingDigest);
  const full = predict(fits.full, training);
  const rolling = pastKeys.map((k) => scorer(past.full[k]));
  const older = training.filter((k) => k[2] + horizon < boundary);
  const dated = predict(fits.mature, older);
  const datedHistory = scorer(past.mature.tokenPast);
  const apply = applyWindows(table);
  const scaleOnly = windowScore(frequencyControl(table.bpe));

  // Neither scores nor the history buffer depend on the outcome join.
  return ({ repo, commit, time, cohort }, evidence, tokens, obs, regions) => {
    assert.equal(commit, evidence.commit);
    assert.equal(commit, obs.commit);
    assert.equal(obs.skippedFiles, 0);
    assert.equal(obs.counts.lines, tokens.size.added + tokens.size.removed);
    assert.equal(obs.counts.added, tokens.size.added);
    const observation = { ...obs, counts: { ...obs.counts, ...indicators(evidence) } };
    const label = { repo, commit, time, cohort, defect: false, product: false };
    const inputs = { label, evidence, tokens, observation };
    const row = full(inputs);
    const scores = row.scores;
    const edit = controls(observation);
    for (const [j, k] of edits.entries()) scores[k] = edit.scores[j];
    for (const [i, k] of pastKeys.entries()) scores[k] = rolling[i](observation).score;
    Object.assign(scores, changeScores(observation, regions), frequencies(tokens.additions));
    const windows = apply(tokens);
    Object.assign(scores, weightedScores(scores, windows));
    const matched = scaleOnly(tokens.bpe);
    assert.equal(matched.used, windows.bpe.used);
    const frequency = weightedScores(scores, { ...windows, bpe: matched });
    scores.frequencyHistory = frequency.bpeHistory;
    scores.frequencyTfIdf = frequency.tfidfHistory;
    if (time >= boundary) {
      const earlier = dated(inputs).scores;
      for (const k of datedKeys) scores[k + "Early"] = earlier[k];
      scores.tokenPastEarly = datedHistory(observation).score;
    }
    assert(Object.values(scores).every(Number.isFinite));
    return {
      ...row,
      depth: obs.depth,
      historyClipped: obs.historyClipped,
      regionClipped: regions.clipped,
      regionHits: regions.repeatedRegions,
      actionHits: regions.repeatedActionRegions,
      editCounts: edit.counts,
      windowClipped: tokens.clipped,
      covered: windows.bpe.used,
      windows: windows.bpe.distinct,
    };
  };
}

function* direct(repo, selected) {
  const site = regionInputs(repo, selected);
  for (const obs of historyInputs(repo, selected)) {
    const r = site.next();
    assert(!r.done && obs.commit === r.value.commit);
    yield [obs, r.value.regions];
  }
  assert(site.next().done);
}

async function measure(repo, pin, cache, labels, selected) {
  const path = cachePath(cache, pin);
  if (!existsSync(path)) {
    function* build() {
      let index = 0;
      for (const group of batches(selected)) {
        yield* extract(repo, group, labels.slice(index, index + group.length));
        index += group.length;
      }
    }
    mkdirSync(cache, { recursive: true });
    await writeCache(path, build());
  }
  return readCache(path, labels);
}

export async function replay(repo, pin, cache, score, observations = direct) {
  const { selected, labels } = cohort(repo, pin);
  const samples = await measure(repo, pin, cache, labels, selected);
  const stream = observations(repo, selected, pin);
  const rows = [];
  assert.equal(samples.length, labels.length);
  for (const [i, { label, evidence, tokens }] of samples.entries()) {
    const current = stream.next();
    assert(!current.done);
    const [obs, regions] = current.value;
    assert.equal(obs.depth, Math.min(i, width));
    rows.push(score(label, evidence, tokens, obs, regions));
  }
  assert(stream.next().done);
  for (const [i, r] of rows.entries()) {
    const label = labels[i];
    assert.equal(label.commit, r.commit);
    assert.equal(typeof label.product, "boolean");
    r.positive = label.defect;
    r.product = label.product;
  }
  return rows;
}

const folder = (dir) => join(dir, "renew-ranks");
const filename = (dir, pin) => join(folder(dir), pin.digest + ".json.gz");
export function saveProject(dir, pin, rows) {
  mkdirSync(folder(dir), { recursive: true });
  const text = JSON.stringify(rows) + "\n";
  const path = filename(dir, pin);
  if (existsSync(path)) assert.equal(sha256(gunzipSync(readFileSync(path))), sha256(text), pin.repo);
  else writeFileSync(path, gzipSync(text, { level: 2 }), { flag: "wx" });
  return sha256(text);
}
export function readProject(dir, pin) {
  return JSON.parse(gunzipSync(readFileSync(filename(dir, pin))));
}
export function tableFor(dir) {
  const text = normalized(join(dir, "sequence-weights.json"));
  assert.equal(sha256(text), frozen("renew-analysis").windows.sha256);
  return JSON.parse(text);
}
if (import.meta.main) {
  const [file, dir = "reports/token-defects", cache = ".work/token-cache", ...requested] =
    process.argv.slice(2);
  if (!file) throw Error("Use node scripts/token-renew.mjs repos.json [results] [cache] [owner/name ...]");
  const repos = repositories(file);
  const pins = checkLocks();
  const score = await makeScorer(repos, cache, tableFor(dir));
  const sample = frozen("renew-lock").projects;
  const remaining = new Set(requested);
  let count = 0;
  for (const pin of pins) {
    if (requested.length && !remaining.delete(pin.repo)) continue;
    const rows = await replay(repos[pin.repo], pin, cache, score);
    assert.equal(rows.length, sample[pin.repo].eligible);
    const digest = saveProject(dir, pin, rows);
    count += rows.length;
    console.log(pin.repo, rows.length, count, digest);
  }
  assert.equal(remaining.size, 0, "Unknown project name");
}
