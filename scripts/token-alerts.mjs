// Descriptive comparisons on completed samples. The original reports
// matched the number of alerts. This also matches their line allowance.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scored } from "./token-edits.mjs";
import { compareQueues } from "./token-compare.mjs";

const [dir = "reports/token-defects", name = "field"] = process.argv.slice(2);
assert(["priority", "external", "field"].includes(name));
const old = JSON.parse(readFileSync(join(dir, name + "-limits.json"))).report;
const methods = [
  "tokenEdits",
  "tokenRules",
  "tokenBaseline",
  "tokenRisk",
  "tokenCombined",
  "tokenPast",
  "tokenEditCount",
  "tokenEditLength",
  "tokenEditTests",
  "rawBpe",
  "bpeCount",
  "bpeChars",
];
const groups = [...Map.groupBy(scored(dir, name), (r) => r.repo).values()];
const all = {};
for (const flag of ["blocked", "calibrated", "growth", "weakened", "balanced"]) {
  const match = flag !== "balanced";
  const keys = match ? [flag, ...methods] : methods;
  const { summary: s } = compareQueues(
    groups,
    keys,
    ["tokenEdits", "rawBpe"],
    match ? { flag } : undefined,
  );
  for (const k of match ? [flag] : methods) {
    const ref = old[flag].stats[k];
    if (!ref) continue;
    assert.equal(s.opened, ref.opened);
    for (const field of ["hits", "product", "lines"]) assert.equal(s.stats[k][field], ref[field]);
  }
  all[flag] = s;
  console.log(name, flag, s.opened, s.budget, s.stats[flag]?.hits, s.stats.tokenEdits.hits);
}
writeFileSync(join(dir, name + "-alerts.json"), JSON.stringify(all, null, 2) + "\n");
