// Fixed-budget replication on a separate activity-selected sample.
// Import the original predictor and reports. Never fit on the new projects.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { horizon } from "../dist/src/defect-model/cohort.js";
import { grouped } from "../dist/src/defect-model/summary.js";
import { textLimit } from "../dist/src/defect-model/tokens.js";
import { paired } from "../dist/src/defect-model/paired.js";
import { comparison } from "../dist/src/priority/comparison.js";
import { boundary, measurements, projects, read, repositories, trainingKeys } from "./token-data.mjs";
import { predict, report } from "./token-priority.mjs";

const fromBenchmarks = (name) => read(new URL("../benchmarks/" + name + ".json", import.meta.url));
const previous = [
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
];

// Controls use exactly the JS/TS additions seen by the BPE frequency score.
// The character count for this comparison is capped at the same point.
export function frequencies({ mass, tokens, characters }) {
  return { rawBpe: mass, bpeCount: tokens, bpeChars: Math.min(characters, textLimit) };
}

export function frequencyReport(name, rows, output) {
  mkdirSync(output, { recursive: true });
  const keys = [
    "tokenRisk",
    "tokenRules",
    "tokenBaseline",
    "tokenContext",
    "rawBpe",
    "bpeCount",
    "bpeChars",
  ];
  const slots = comparison(rows, keys, "slots");
  const weeks = grouped(rows);
  const all = grouped(rows.map((r) => ({ ...r, time: 0 })));
  const contrasts = {};
  for (const base of ["bpeCount", "bpeChars", "tokenRules"]) {
    const project = paired(all, "rawBpe", base);
    assert.equal(project.gained - project.lost, slots.methods.rawBpe.hits - slots.methods[base].hits);
    contrasts[base] = { project, week: paired(weeks, "rawBpe", base) };
  }
  writeFileSync(join(output, name + "-bpe.json"), JSON.stringify({ slots, contrasts }, null, 2) + "\n");
}

function replication(name, rows, model, output) {
  report(name, rows, model, output);
  frequencyReport(name, rows, output);
}

if (import.meta.main) {
  const [locations, output = "reports/token-defects", cache = ".work/token-cache", sample = "external"] =
    process.argv.slice(2);
  if (!locations || !["external", "priority"].includes(sample))
    throw new Error(
      "Use node scripts/token-external.mjs repos.json [report-dir] [cache-dir] [external|priority]",
    );
  const repos = repositories(locations),
    pins = projects(sample);
  const prior = new Set(
    previous
      .filter((k) => k !== "-" + sample)
      .flatMap((part) => fromBenchmarks("defects" + part).map((p) => p.repo.toLowerCase())),
  );
  for (const p of pins) assert(!prior.has(p.repo.toLowerCase()), "Previous project in external study");
  const fits = fromBenchmarks("priority-fits");
  fits.full.tokenRisk = fromBenchmarks("priority-model");
  const train = await trainingKeys(repos, cache, fits.trainingDigest);
  const full = predict(fits.full, train);
  const mature = predict(
    fits.mature,
    train.filter((k) => k[2] + horizon < boundary),
  );
  const rows = [],
    recent = [];
  for await (const row of measurements(pins, repos, cache)) {
    const extra = frequencies(row.tokens.additions);
    const score = (apply) => {
      const r = apply(row);
      Object.assign(r.scores, extra);
      return r;
    };
    rows.push(score(full));
    if (row.label.time >= boundary) recent.push(score(mature));
  }
  if (sample === "priority") {
    // Exploratory BPE replay. Preserve the original study and its outputs.
    frequencyReport(sample, rows, output);
    frequencyReport(sample + "2026", recent, output);
  } else {
    replication(sample, rows, fits.full.tokenRisk, output);
    replication(sample + "2026", recent, fits.mature.tokenRisk, output);
  }
}
