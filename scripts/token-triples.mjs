// Separate replication of the previously frozen role-triple ranking.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { samples } from "../dist/src/defect-model/cache.js";
import { horizon, project } from "../dist/src/defect-model/cohort.js";
import { prepare } from "../dist/src/defect-model/prepare.js";
import { prepareIntent } from "../dist/src/defect-model/rank-intent.js";
import { fourth, testProject } from "../dist/src/defect-model/studies.js";
import { reportStudy } from "../dist/src/defect-model/summary.js";
import { workload } from "../dist/src/defect-model/workload/effort.js";

const [locations, output = "reports/token-defects", cache = ".work/token-cache"] = process.argv.slice(2);
if (!locations) throw new Error("Use node scripts/token-triples.mjs repos.json [report-dir] [cache-dir]");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const repos = read(locations);
const pins = (part) =>
  read(new URL("../benchmarks/defects" + part + ".json", import.meta.url)).map((p) => project.parse(p));
const seen = new Set();
const known = new Set(
  ["", "-independent", "-validation", "-confirmation", "-panel", "-replication"].flatMap((p) =>
    pins(p).map((f) => f.repo.toLowerCase()),
  ),
);
const train = [],
  held = [];
for (const suffix of ["", "-reserve", "-independent", "-validation", "-triples"]) {
  const test = suffix === "-triples";
  for (const pin of pins(suffix)) {
    if (pin.selection.openclaw) continue;
    if (test) {
      assert(!known.has(pin.repo.toLowerCase()), "Previously evaluated project");
      known.add(pin.repo.toLowerCase());
    }
    const dir = repos[pin.repo];
    if (!dir) throw new Error("Repository location required for " + pin.repo);
    const rows = await samples(dir, pin, cache);
    for (const { label, tokens } of rows) {
      assert(!seen.has(label.commit));
      seen.add(label.commit);
      tokens.bpe = tokens.syntax = new Uint32Array();
    }
    prepare(dir, pin, cache, rows, false);
    if (test) prepareIntent(dir, rows);
    (test ? held : train).push(...rows);
    console.log(pin.repo, rows.length, test ? "test" : "training");
  }
}
assert.equal(train.length, 39235);
mkdirSync(output, { recursive: true });
for (const dated of [false, true]) {
  const name = dated ? "triples2026" : "triples";
  const cutoff = Date.parse("2026-01-01T00:00:00Z");
  const fold = testProject(
    dated ? train.filter((r) => r.label.time + horizon < cutoff) : train,
    dated ? held.filter((r) => r.label.time >= cutoff) : held,
    name,
    fourth,
  );
  const result = reportStudy([fold], "areaCharacters", false);
  const keys = [
    "patterns",
    "areaCharacters",
    "areaTokens",
    "areaLines",
    "areaHunks",
    "intent",
    "intentChars",
    "combined",
    "detectors",
    "baseline",
  ];
  const work = {};
  for (const basis of ["lines", "visits", "half", "winsorized"]) {
    work[basis] = workload(fold.rows, basis, false, keys);
  }
  writeFileSync(join(output, name + ".json.gz"), gzipSync(JSON.stringify([fold]) + "\n"));
  for (const [label, data] of [
    ["summary", result],
    ["workload", work],
  ]) {
    writeFileSync(join(output, name + "-" + label + ".json"), JSON.stringify(data, null, 2) + "\n");
  }
  const overall = result.overall;
  console.log(name, overall.total, overall.cases, overall.methods.patterns.budgets[10].hits);
  for (const p of overall.paired.filter(
    (x) => x.key === "patterns" && ["areaCharacters", "areaTokens", "detectors"].includes(x.base),
  ))
    console.log(p.base, p.difference, p.low, p.high);
}
