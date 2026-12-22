// Add the untrained frequency controls to an earlier patch study without
// changing a single prediction or rereading any source from a checkout.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { cachePath, readCache } from "../dist/src/defect-model/cache.js";
import { frequencies, frequencyReport } from "./token-external.mjs";
import { projects } from "./token-data.mjs";

const [dir = "reports/token-defects", cache = ".work/token-cache"] = process.argv.slice(2);
const read = (name) =>
  JSON.parse(gunzipSync(readFileSync(join(dir, name + ".json.gz")))).flatMap((f) => f.rows);
const full = read("priority");
const groups = Map.groupBy(full, (row) => row.repo);
const extra = new Map();
for (const pin of projects("priority")) {
  const rows = groups.get(pin.repo);
  assert(rows);
  const data = await readCache(cachePath(cache, pin), rows);
  for (const { label, tokens } of data) {
    assert(!extra.has(label.commit));
    assert.equal(tokens.size.added + tokens.size.removed, label.scores.lines);
    extra.set(label.commit, frequencies(tokens.additions));
  }
}
assert.equal(extra.size, full.length);
for (const name of ["priority", "priority2026"]) {
  const rows = name === "priority" ? full : read(name);
  for (const row of rows) {
    assert(extra.has(row.commit));
    Object.assign(row.scores, extra.get(row.commit));
  }
  frequencyReport(name, rows, dir);
  console.log(name, rows.length, "BPE controls");
}
writeFileSync(join(dir, "priority-frequencies.json.gz"), gzipSync(JSON.stringify([...extra]) + "\n"));
