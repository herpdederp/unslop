// Repeat the patch study on the fixed field roster. The ranking methods
// and training fingerprints are the published ones from the earlier studies.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { horizon } from "../dist/src/defect-model/cohort.js";
import { boundary, measurements, projects, read, repositories, trainingKeys } from "./token-data.mjs";
import { predict, report } from "./token-priority.mjs";
import { frequencies, frequencyReport } from "./token-external.mjs";

const [locations, output = "reports/token-defects", cache = ".work/token-cache", which = "both"] =
  process.argv.slice(2);
if (!locations || !["both", "full", "mature"].includes(which))
  throw new Error(
    "Use node scripts/token-field.mjs repos.json [report-dir] [cache-dir] [both|full|mature]",
  );
const repos = repositories(locations);
const frozen = (key) => read(new URL("../benchmarks/" + key + ".json", import.meta.url));
const pins = projects("field"),
  sample = frozen("field-lock").projects;
const seen = new Set();
for (const suffix of [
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
])
  for (const p of frozen("defects" + suffix)) seen.add(p.repo.toLowerCase());
assert.deepEqual(
  pins.map((p) => p.repo),
  Object.keys(sample).filter((k) => sample[k].eligible > 0),
);
for (const p of pins) {
  assert(!seen.has(p.repo.toLowerCase()), "Repeated project");
  seen.add(p.repo.toLowerCase());
  assert.equal(p.head, sample[p.repo].head);
  assert.equal(p.digest, sample[p.repo].digest);
}
mkdirSync(output, { recursive: true });
const fits = frozen("priority-fits");
fits.full.tokenRisk = frozen("priority-model");
const train = await trainingKeys(repos, cache, fits.trainingDigest);
const expected = Object.values(sample).reduce((n, s) => n + s.eligible, 0);
async function run(period) {
  const dated = period === "mature";
  const apply = predict(fits[period], dated ? train.filter((k) => k[2] + horizon < boundary) : train);
  const rows = [];
  let n = 0;
  for await (const item of measurements(pins, repos, cache)) {
    n++;
    if (dated && item.label.time < boundary) continue;
    const r = apply(item);
    Object.assign(r.scores, frequencies(item.tokens.additions));
    rows.push(r);
  }
  assert.equal(n, expected);
  assert.equal(new Set(rows.map((r) => r.commit)).size, rows.length);
  const name = dated ? "field2026" : "field";
  report(name, rows, fits[period].tokenRisk, output);
  frequencyReport(name, rows, output);
}
for (const period of which === "both" ? ["full", "mature"] : [which]) await run(period);
