// Supplementary replay with decisions made at week close. Do not replace
// or reinterpret the original backlog comparison with this simulation.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { weeklyReview } from "../dist/src/review-weeks.js";
import { scored } from "./token-edits.mjs";
const [dir = "reports/token-defects", sample = "field"] = process.argv.slice(2);
assert(["priority", "external", "field"].includes(sample));
const file = new URL("../benchmarks/defects-" + sample + "-review.csv", import.meta.url);
const first = new Map();
for (const line of readFileSync(file, "utf8").trimEnd().split(/\r?\n/).slice(1)) {
  const [, , commit, , at, label] = line.slice(1, -1).split('","');
  if (label === "uncertain") continue;
  assert(["other", "product"].includes(label));
  first.set(commit, Math.min(first.get(commit) ?? Infinity, Date.parse(at)));
}
const result = weeklyReview(scored(dir, sample), first, "tokenEdits", [
  "tokenRules",
  "tokenBaseline",
  "tokenRisk",
  "tokenPast",
  "tokenContext",
  "tokenEditCount",
  "tokenEditLength",
  "tokenEditTests",
  "rawBpe",
]);
assert.equal(result.known + result.cases, first.size);
for (const c of result.comparisons) {
  assert.equal(c.gained - c.lost, result.methods.tokenEdits.hits - result.methods[c.base].hits);
}
writeFileSync(join(dir, sample + "-weeks.json"), JSON.stringify(result, null, 2) + "\n");
console.log(
  sample,
  result.total,
  result.weeks,
  result.cases,
  result.known,
  result.reviewed,
  result.methods.tokenEdits,
);
