// The scoring pass never consults the outcomes. A separate join checks the
// locked patch score, Git identity and row order before using any labels.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { editTokens } from "../dist/src/edit-tokens.js";
import { historyInputs, width } from "../dist/src/recurrence.js";
import { comparison } from "../dist/src/priority/comparison.js";
import { scorer } from "../dist/src/priority/scorer.js";
import { boundary, projects, repositories, read } from "./token-data.mjs";

const history = ["tokenPast", "tokenWithoutPatch", "tokenWithoutHistoryCode", "tokenWithSizes"];
export const edits = [
  "tokenEdits",
  "tokenEditCount",
  "tokenEditLength",
  "tokenEditTests",
  "tokenEditFresh",
  "tokenEditOnly",
];

export function controls(r) {
  const { score, effects: e, units } = editTokens(r);
  const c = r.counts;
  const base = e.scope + e.message + e.activity + e.repeatedContext + e.repeatedCode;
  const hunks = 0.5 * Math.log1p(c["edit.source"] ?? 0);
  const tokens = 0.5 * Math.log1p((c["edit.words"] ?? 0) / 20);
  const size = ((c["existing.chars"] ?? 0) + (c["new.chars"] ?? 0)) / 100;
  return {
    counts: [units.actionHunks, units.newNameParts, units.testTerms],
    scores: [
      score,
      base + hunks + tokens + 0.25 * Math.log1p(c["tests.lines"] ?? 0),
      base + hunks + 0.5 * Math.log1p(size) + 0.25 * Math.log1p((c["tests.chars"] ?? 0) / 40),
      base + hunks + tokens + e.tests,
      score - e.repeatedCode,
      e.actions + e.names + e.tests,
    ],
  };
}

const frozen = (key) => read(new URL("../benchmarks/" + key + ".json", import.meta.url));
const packed = (dir, stem) => JSON.parse(gunzipSync(readFileSync(join(dir, stem + ".json.gz"))));
const write = (dir, stem, data) =>
  writeFileSync(join(dir, stem + ".json.gz"), gzipSync(JSON.stringify(data) + "\n"));
const save = (dir, stem, data) => writeFileSync(join(dir, stem + ".json"), JSON.stringify(data) + "\n");

export function rolling() {
  const models = frozen("history-fits"),
    baseline = frozen("priority-model"),
    earlier = frozen("priority-fits").mature.tokenRisk;
  const queues = ["full", "mature"].map((period) => {
    const apply = history.map((k) => scorer(models[period][k]));
    const check = scorer(period === "full" ? baseline : earlier);
    const past = [],
      units = [];
    return {
      past,
      units,
      add(r, actual) {
        past.push([r.commit, r.depth, r.historyClipped, ...apply.map((fn) => fn(r).score)]);
        units.push([r.commit, check(r).score, r.counts.lines, ...actual.scores, ...actual.counts]);
      },
    };
  });
  function append(r, time) {
    assert.equal(r.skippedFiles, 0);
    assert(Number.isFinite(time));
    const actual = controls(r);
    queues[0].add(r, actual);
    if (time >= boundary) queues[1].add(r, actual);
  }
  function finish(dir, sample) {
    for (const [i, { past, units }] of queues.entries()) {
      const name = sample + (i ? "2026" : "");
      if (sample === "field") write(dir, name + "-history", past);
      else assert.deepEqual(past, packed(dir, name + "-history"), "Changed history scores");
      write(dir, name + "-edits", units);
    }
  }
  return { append, finish };
}

export function extract(locations, sample, dir) {
  const repos = repositories(locations),
    calc = rolling();
  let n = 0;
  for (const p of projects(sample)) {
    const { selected } = cohort(repos[p.repo], p);
    let at = 0;
    for (const r of historyInputs(repos[p.repo], selected)) {
      const item = selected[at];
      assert.equal(r.commit, item.commit);
      assert.equal(r.depth, Math.min(at++, width));
      calc.append(r, Date.parse(item.committedAt));
    }
    assert.equal(at, selected.length);
    n += at;
    console.log(sample, p.repo, at, n);
  }
  calc.finish(dir, sample);
}

export function addEdits(dir, name, rows) {
  const data = packed(dir, name + "-edits");
  assert.equal(data.length, rows.length);
  for (const [i, v] of data.entries()) {
    const row = rows[i];
    assert.equal(v.length, 6 + edits.length);
    assert.equal(row.commit, v[0]);
    assert.equal(row.scores.tokenRisk, v[1]);
    assert.equal(row.scores.lines, v[2]);
    for (const [j, key] of edits.entries()) {
      const value = v[3 + j];
      assert(Number.isFinite(value));
      row.scores[key] = value;
    }
    const [a, b, c] = v.slice(-3);
    for (const x of [a, b, c]) assert(Number.isSafeInteger(x) && x >= 0);
    assert.equal(
      row.scores.tokenEditOnly,
      0.5 * Math.log1p(a) + 0.5 * Math.log1p(b) + 0.25 * Math.log1p(c),
    );
    if (row.positive) row.editUnits = [a, b, c];
  }
}

export function scored(dir, name) {
  const rows = packed(dir, name).flatMap((f) => f.rows);
  if (name.startsWith("priority")) {
    const frequency = new Map(packed(dir, "priority-frequencies"));
    for (const r of rows) {
      assert(frequency.has(r.commit));
      Object.assign(r.scores, frequency.get(r.commit));
    }
  }
  const past = packed(dir, name + "-history");
  assert.equal(past.length, rows.length);
  const seen = new Set();
  for (const [i, r] of rows.entries()) {
    assert(!seen.has(r.commit));
    seen.add(r.commit);
    const [id, depth, clipped, ...scores] = past[i];
    assert.equal(id, r.commit);
    assert(Number.isSafeInteger(depth) && depth >= 0 && depth <= width);
    assert.equal(typeof clipped, "boolean");
    r.depth = depth;
    r.historyClipped = clipped;
    assert.equal(scores.length, history.length);
    for (const [j, k] of history.entries()) {
      assert(Number.isFinite(scores[j]));
      r.scores[k] = scores[j];
    }
  }
  addEdits(dir, name, rows);
  return rows;
}

// Reuse the same queue order, tie handling, paired differences and bootstrap
// for each primary method. The original patch score gets its own key.
export function compare(rows, key, controls, basis = "slots", weekly = false) {
  if (!rows.length) return null;
  const keys = ["tokenRisk", ...controls];
  const view = rows.map(({ repo, commit, time, positive, product, scores }) => {
    const slim = { lines: scores.lines, tokenRisk: scores[key] };
    for (const k of controls) slim[k] = scores[k === "tokenStatic" ? "tokenRisk" : k];
    return { repo, commit, time, positive, product, scores: slim };
  });
  const result = comparison(view, keys, basis, weekly);
  result.methods[key] = result.methods.tokenRisk;
  delete result.methods.tokenRisk;
  for (const d of Object.values(result.differences)) d.key = key;
  return result;
}
const common = ["tokenRules", "tokenBaseline", "tokenContext", "tokenStatic"];
export const bases = {
  tokenPast: [...history.slice(1), ...common],
  tokenEdits: [...edits.slice(1), ...common, "tokenPast", "tokenWithoutPatch"],
};
export function evaluate(rows, key) {
  const run = (v, basis, weekly) => compare(v, key, bases[key], basis, weekly);
  return {
    slots: run(rows),
    mixed: run(rows, "mixed"),
    fixed: run(rows, "fixed"),
    weekly: run(rows, "slots", true),
    product: run(rows.map((r) => ({ ...r, positive: r.product }))),
    source: run(rows.filter((r) => r.supported)),
    clean: run(rows.filter((r) => !r.clipped && !r.historyClipped && !r.duplicate && !r.incomplete)),
    fullHistory: run(rows.filter((r) => r.depth === width)),
  };
}
export function results(dir, name, writeHistory) {
  const rows = scored(dir, name);
  if (writeHistory) save(dir, name + "-history-summary", evaluate(rows, "tokenPast"));
  const direct = evaluate(rows, "tokenEdits");
  save(dir, name + "-edits-summary", direct);
  console.log(name, rows.length, direct.slots.cases, direct.slots.methods.tokenEdits);
}
if (import.meta.main) {
  const [locations, sample, dir = "reports/token-defects", stage = "all"] = process.argv.slice(2);
  if (
    !locations ||
    !["priority", "external", "field"].includes(sample) ||
    !["all", "extract", "report"].includes(stage)
  )
    throw new Error(
      "Use node scripts/token-edits.mjs repos.json priority|external|field [report-dir] [extract|report|all]",
    );
  if (stage !== "report") extract(locations, sample, dir);
  if (stage !== "extract")
    for (const suffix of ["", "2026"]) results(dir, sample + suffix, sample === "field");
}
