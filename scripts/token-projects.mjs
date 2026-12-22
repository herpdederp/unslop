// Project-level counts and a descriptive synthesis of the unchanged fitted
// ranking. Keep the two study decisions and the dated subsets separate.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { comparison } from "../dist/src/priority/comparison.js";
import { rank } from "../dist/src/defect-model/metrics.js";
import { addEdits, edits } from "./token-edits.mjs";

const folder = process.argv[2] ?? "reports/token-defects";
const samples = process.argv.slice(3);
if (!samples.length) samples.push("priority", "external");
assert(samples.every((s) => ["priority", "external", "field"].includes(s)));
const direct = samples.every((s) => existsSync(join(folder, s + "-edits.json.gz")));
const history = samples.every((s) => existsSync(join(folder, s + "-history.json.gz")));
const past = history ? ["tokenPast", "tokenWithoutPatch", "tokenWithoutHistoryCode", "tokenWithSizes"] : [];
const methods = [
  "tokenRisk",
  "tokenRules",
  "tokenBaseline",
  "tokenContext",
  "tokenLexical",
  "tokenVolume",
  "tokenCode",
  "tokenCombined",
  "tokenControl",
  "rawBpe",
  "bpeCount",
  "bpeChars",
  "lines",
  ...past,
  ...(direct ? edits : []),
];
const zipped = (name) => JSON.parse(gunzipSync(readFileSync(join(folder, name + ".json.gz"))));
const json = (name) => JSON.parse(readFileSync(join(folder, name + ".json")));
const cells = [
  "sample",
  "repository",
  "n",
  "sourcePRs",
  "clipped",
  "incomplete",
  "cases",
  "product",
  "reviews",
  ...methods,
  "gainedVsContext",
  "lostVsContext",
  "rawBlocks",
  "casesBlocked",
  ...(history ? ["historyClipped", "historyGainedVsPatch", "historyLostVsPatch"] : []),
];
const table = [cells];
const all = [],
  seen = new Set();
for (const name of samples) {
  const folds = zipped(name);
  const rows = folds.flatMap((f) => f.rows);
  const expected = json(name + "-comparisons").slots;
  const bpe = json(name + "-bpe").slots;
  if (name === "priority") {
    const extra = new Map(zipped(name + "-frequencies"));
    assert.equal(extra.size, rows.length);
    for (const row of rows) Object.assign(row.scores, extra.get(row.commit));
  }
  const historical = history ? json(name + "-history-summary").slots : null;
  const rules = direct ? json(name + "-edits-summary").slots : null;
  if (direct) addEdits(folder, name, rows);
  if (history) {
    const extra = zipped(name + "-history");
    assert.equal(extra.length, rows.length);
    for (const [i, [sha, , limited, ...scores]] of extra.entries()) {
      assert.equal(rows[i].commit, sha);
      rows[i].historyClipped = limited;
      assert.equal(scores.length, past.length);
      for (const [j, k] of past.entries()) {
        assert(Number.isFinite(scores[j]));
        rows[i].scores[k] = scores[j];
      }
    }
  }
  const base = table.length;
  for (const [repo, group] of Map.groupBy(rows, (r) => r.repo)) {
    assert(!seen.has(repo.toLowerCase()), "Shared repository");
    assert(/^[a-zA-Z0-9_][\w.-]*\/[\w.-]+$/.test(repo));
    seen.add(repo.toLowerCase());
    const count = (fn) => group.filter(fn).length;
    const n = Math.ceil(group.length / 10);
    const selected = methods.map((k) => rank(group, k).review(n));
    const patch = selected[methods.indexOf("tokenRisk")].found;
    const context = selected[methods.indexOf("tokenContext")].found;
    const before = selected[methods.indexOf("tokenPast")]?.found;
    table.push([
      name,
      repo,
      group.length,
      count((r) => r.supported),
      count((r) => r.clipped),
      count((r) => r.incomplete),
      count((r) => r.positive),
      count((r) => r.product),
      n,
      ...selected.map((r) => r.hits),
      patch.difference(context).size,
      context.difference(patch).size,
      count((r) => r.scores.blocked),
      count((r) => r.scores.blocked && r.positive),
      ...(history
        ? [count((r) => r.historyClipped), before.difference(patch).size, patch.difference(before).size]
        : []),
    ]);
  }
  const total = (key) => table.slice(base).reduce((n, r) => n + r[cells.indexOf(key)], 0);
  assert.equal(total("n"), expected.total);
  assert.equal(total("cases"), expected.cases);
  assert.equal(total("reviews"), expected.methods.tokenRisk.visits);
  for (const key of methods)
    assert.equal(
      total(key),
      (expected.methods[key] ?? bpe.methods[key] ?? historical?.methods[key] ?? rules?.methods[key]).hits,
      key,
    );
  for (const r of rows) all.push(r);
}
const label = samples.length > 1 ? "patch" : samples[0];
const data = comparison(all, methods, "slots");
const csv = table.map((r) => r.join(",")).join("\r\n");
writeFileSync(join(folder, label + "-projects.csv"), csv + "\r\n");
writeFileSync(join(folder, label + "-projects.json"), JSON.stringify(data, null, 2) + "\n");
console.log(label, data.groups, data.total, data.cases, data.methods.tokenRisk.hits);
