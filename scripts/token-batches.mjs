// Supplementary deployment simulation. Rank the next ten eligible changes
// in first-parent order within a project. A report logged before that batch
// closes cannot count as a new discovery. It still consumes a review slot.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { interval } from "../dist/src/defect-model/paired.js";
import { order } from "../dist/src/priority/queue.js";
import { addEdits, edits } from "./token-edits.mjs";

const [dir = "reports/token-defects", sample = "external"] = process.argv.slice(2);
assert(["priority", "external", "field"].includes(sample));
const direct = existsSync(join(dir, sample + "-edits.json.gz"));
const load = (name) => JSON.parse(gunzipSync(readFileSync(join(dir, name + ".json.gz"))));
const first = new Map();
const url = new URL("../benchmarks/defects-" + sample + "-review.csv", import.meta.url);
for (const line of readFileSync(url, "utf8").trimEnd().split(/\r?\n/).slice(1)) {
  const [, , sha, , at, category] = line.slice(1, -1).split('","');
  assert(["product", "other", "uncertain"].includes(category));
  if (category === "uncertain") continue;
  const time = Date.parse(at);
  assert(Number.isFinite(time));
  first.set(sha, Math.min(time, first.get(sha) ?? Infinity));
}
const history = ["tokenPast", "tokenWithoutPatch", "tokenWithoutHistoryCode", "tokenWithSizes"];
const keys = [
  "tokenRisk",
  "tokenRules",
  "tokenBaseline",
  "tokenContext",
  "tokenLexical",
  "tokenCombined",
  "lines",
  ...history,
  ...(direct ? edits : []),
];
const diffs = [
  ...["tokenRules", "tokenBaseline", "tokenContext", "tokenLexical"].map((k) => ["tokenRisk", k]),
  ...["tokenRisk", "tokenRules", "tokenBaseline", ...history.slice(1)].map((k) => ["tokenPast", k]),
  ...(direct
    ? ["tokenRules", "tokenBaseline", "tokenPast", ...edits.slice(1)].map((k) => ["tokenEdits", k])
    : []),
];

function evaluate(groups, days) {
  const stats = Object.fromEntries(keys.map((k) => [k, { hits: 0, product: 0, lines: 0 }]));
  const compare = diffs.map(([key, base]) => ({ key, base, gained: 0, lost: 0, groups: [] }));
  let reviews = 0,
    late = 0,
    cases = 0,
    product = 0,
    incomplete = 0,
    long = 0;
  for (const rows of groups) {
    incomplete += rows.length % 10;
    const found = Object.fromEntries(keys.map((k) => [k, new Set()]));
    let n = 0;
    for (let i = 0; i + 10 <= rows.length; i += 10) {
      const block = rows.slice(i, i + 10);
      const times = block.map((r) => r.time);
      const end = Math.max(...times);
      if (end - Math.min(...times) > days * 86400000) {
        long++;
        continue;
      }
      const eligible = (r) => r.positive && first.get(r.commit) > end;
      reviews++;
      for (const r of block) {
        if (eligible(r)) {
          n++;
          if (r.product) product++;
        } else if (r.positive) late++;
      }
      for (const k of keys) {
        const queue = block.map((r) => {
          assert(Number.isFinite(r.scores[k]));
          return { commit: r.commit, score: r.scores[k], lines: r.scores.lines, r };
        });
        const { r, lines } = order(queue)[0];
        stats[k].lines += lines;
        if (!eligible(r)) continue;
        found[k].add(r.commit);
        stats[k].hits++;
        if (r.product) stats[k].product++;
      }
    }
    if (!n) continue;
    cases += n;
    for (const c of compare) {
      const a = found[c.key],
        b = found[c.base];
      c.gained += a.difference(b).size;
      c.lost += b.difference(a).size;
      c.groups.push([a.size - b.size, n]);
    }
  }
  const comparisons = compare.map(({ groups, ...c }) => {
    assert.equal(stats[c.key].hits - stats[c.base].hits, c.gained - c.lost);
    return { ...c, recall: interval(groups) };
  });
  return { reviews, late, cases, product, incomplete, long, stats, comparisons };
}

for (const name of [sample, sample + "2026"]) {
  const rows = load(name).flatMap((f) => f.rows);
  if (direct) addEdits(dir, name, rows);
  const past = load(name + "-history");
  assert.equal(past.length, rows.length);
  for (const [i, [sha, , , ...scores]] of past.entries()) {
    const r = rows[i];
    assert.equal(r.commit, sha);
    assert.equal(r.positive, first.has(sha));
    if (r.positive) assert(first.get(sha) > r.time);
    assert.equal(scores.length, history.length);
    for (const [j, k] of history.entries()) r.scores[k] = scores[j];
  }
  const projects = [...Map.groupBy(rows, (r) => r.repo).values()];
  const report = { all: evaluate(projects, Infinity), week: evaluate(projects, 7) };
  for (const r of Object.values(report))
    assert.equal((r.reviews + r.long) * 10 + r.incomplete, rows.length);
  writeFileSync(join(dir, name + "-batches.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(name, report.all.reviews, report.all.cases, report.all.stats.tokenRisk);
}
