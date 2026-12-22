// A directory called "integration" can hold product code. This is a
// sensitivity analysis of the fixed path heuristic, never a new fit.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { isTest } from "../dist/src/analysis/syntax.js";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { testPath } from "../dist/src/edit-api.js";
import { allocate } from "../dist/src/defect-model/effort.js";
import { interval } from "../dist/src/defect-model/paired.js";
import { projects, repositories } from "./token-data.mjs";
import { scored } from "./token-edits.mjs";

function identify(files) {
  let test = false,
    extra = false,
    ambiguous = false,
    other = false;
  for (const { path } of files) {
    const kind = testPath(path);
    if (kind === "none") continue;
    test = true;
    if (!isTest(path)) extra = true;
    if (kind === "test-like") other = true;
    else ambiguous = true;
  }
  return { test, extra, ambiguous, only: ambiguous && !other };
}

const defaults = [
  "tokenEdits",
  "tokenRules",
  "tokenBaseline",
  "tokenPast",
  "tokenEditCount",
  "tokenEditLength",
  "tokenEditTests",
];
function evaluate(rows, keys = defaults) {
  const groups = Map.groupBy(rows, (r) => r.repo);
  const methods = Object.fromEntries(keys.map((k) => [k, { hits: 0, opened: 0, lines: 0 }]));
  const effects = Object.fromEntries(keys.slice(1).map((k) => [k, []]));
  let cases = 0;
  for (const group of groups.values()) {
    const n = group.filter((r) => r.positive).length;
    cases += n;
    let target, opened;
    for (const key of keys) {
      const ranked = group.toSorted(
        (a, b) => b.scores[key] - a.scores[key] || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0),
      );
      const { chosen, used } = allocate(ranked, 10, key);
      const hits = chosen.filter((r) => r.positive).length;
      const m = methods[key];
      m.hits += hits;
      m.opened += chosen.length;
      m.lines += used;
      if (key === keys[0]) {
        target = hits;
        opened = chosen.length;
      } else {
        assert.equal(chosen.length, opened);
        if (n) effects[key].push([target - hits, n]);
      }
    }
  }
  return {
    projects: groups.size,
    total: rows.length,
    cases,
    methods,
    recall: Object.fromEntries(Object.entries(effects).map(([k, v]) => [k, interval(v)])),
  };
}

const [locations, sample, dir = "reports/token-defects"] = process.argv.slice(2);
if (!locations || !["priority", "external", "field"].includes(sample))
  throw new Error("Use node scripts/token-paths.mjs repos.json priority|external|field [report-dir]");
const repos = repositories(locations);
const items = new Map();
for (const p of projects(sample)) {
  const { selected } = cohort(repos[p.repo], p);
  for (const r of selected) {
    assert(!items.has(r.commit));
    items.set(r.commit, identify(r.files));
  }
}
const read = (suffix) => readFileSync(join(dir, sample + "-" + suffix));
for (const v of JSON.parse(gunzipSync(read("edits.json.gz")))) {
  const flags = items.get(v[0]);
  assert(flags);
  flags.terms = v.at(-1);
  if (!flags.test) assert.equal(flags.terms, 0);
}
const rows = scored(dir, sample);
assert.equal(rows.length, items.size);
// Excluding PRs changes both the candidate pool and the budgets. Keep the
// exact same queue as a second check. Mask the entire test vocabulary term
// for a flagged PR because the packed counts are distinct across files.
// This does not reclassify product code or change any context features.
function variants({ scores: s, terms, ambiguous, extra }) {
  const credit = 0.25 * Math.log1p(terms);
  return {
    noAmbiguousCredit: s.tokenEdits - (ambiguous ? credit : 0),
    noBroadCredit: s.tokenEdits - (extra ? credit : 0),
    noTestCredit: s.tokenEdits - credit,
    useTestLines: s.tokenEdits + (s.tokenEditCount - s.tokenEditTests),
    rawNoTests: s.tokenEditTests - credit,
    withoutEditUnits: s.tokenEdits - s.tokenEditOnly,
    contextAlone: s.tokenEditFresh - s.tokenEditOnly,
  };
}
// The two BPE measurements read the exact same addition streams. Mass
// sums sqrt(frequency) over distinct 2–4 token windows and divides by three.
// Preserve the scope, message and history terms. Replace the three edit
// terms together, retaining their total coefficient of 1.25.
function sequences(s) {
  assert(s.rawBpe >= 0 && s.rawBpe <= s.bpeCount);
  const common = s.withoutEditUnits;
  return {
    bpeWindows: common + 1.25 * Math.log1p(s.rawBpe / 20),
    bpeTokens: common + 1.25 * Math.log1p(s.bpeCount / 20),
    bpeLength: common + 1.25 * Math.log1p(s.bpeChars / 100),
  };
}
for (const r of rows) {
  const flags = items.get(r.commit);
  assert(Number.isSafeInteger(flags.terms));
  Object.assign(r, flags);
  Object.assign(r.scores, variants(r));
  Object.assign(r.scores, sequences(r.scores));
}
const tag = (xs) => ({
  total: xs.length,
  cases: xs.filter((r) => r.positive).length,
  withTerms: xs.filter((r) => r.terms > 0).length,
});
const report = {
  all: tag(rows),
  fixedQueue: evaluate(rows, [...defaults, ...Object.keys(variants(rows[0]))]),
  sequences: evaluate(rows, [
    "bpeWindows",
    "bpeTokens",
    "bpeLength",
    "withoutEditUnits",
    "tokenEdits",
    "tokenEditCount",
    "tokenBaseline",
  ]),
  test: tag(rows.filter((r) => r.test)),
  extra: tag(rows.filter((r) => r.extra)),
  ambiguous: tag(rows.filter((r) => r.ambiguous)),
  only: tag(rows.filter((r) => r.only)),
  withoutAmbiguous: evaluate(rows.filter((r) => !r.ambiguous)),
  withoutExtra: evaluate(rows.filter((r) => !r.extra)),
  withoutTest: evaluate(rows.filter((r) => !r.test)),
};
for (const k of ["withoutTest", "withoutExtra", "withoutAmbiguous"])
  console.log(sample, k, report[k].total, report[k].cases, report[k].methods.tokenEdits.hits);
writeFileSync(join(dir, sample + "-paths.json"), JSON.stringify(report, null, 2) + "\n");
