// Development only. A score ablation changes one input family at a
// time. The follow-up uses the same scorer and matched controls.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { changeTokens } from "../dist/src/priority/change-score.js";
import { regionInputs } from "../dist/src/priority/region-inputs.js";
import { historyInputs } from "../dist/src/recurrence.js";
import { projects, repositories } from "./token-data.mjs";
import { scored } from "./token-edits.mjs";
import { compareQueues } from "./token-compare.mjs";

export function changeScores(input, regions) {
  const { score, effects: e } = changeTokens(input, regions);
  const n = (k) => input.counts[k] ?? 0;
  const l = (k, per = 1) => Math.log1p(n(k) / per);
  const raw = e.scope + e.size + e.activity;
  const context = raw + e.message + e.repeatedMessage + e.repeatedPaths;
  const sizes =
    raw +
    0.5 * (l("title") + l("title", 6)) +
    0.25 * l("body", 6) -
    2 * n("past.file.nearest") -
    n("past.file.rHot");
  const hunks = 0.5 * l("edit.source");
  const source = hunks + 0.5 * l("edit.words", 20);
  const words = source + 0.25 * l("tests.lines");
  const chars =
    hunks + 0.5 * Math.log1p((n("existing.chars") + n("new.chars")) / 100) + 0.25 * l("tests.chars", 40);
  const area = 0.25 * Math.log1p(regions.repeatedRegions);
  const counts = e.actions + e.names + e.tests;
  const edits = e.repeatedCode + counts;

  return {
    tokenChanges: score,
    // Only the broadest controls replace *both* vocabulary from
    // message/path tokens and the code-specific effects.
    changeSizeWords: sizes + words + area,
    changeSizeLength: sizes + chars + area,
    // Keep the same message, path, size and activity effects. Replace
    // every code feature including the triple and region components.
    changeWords: context + words + area,
    changeLength: context + chars + area,
    // Keep code repetition as well. These harder controls credit all
    // nonempty headers, even when no operation changed there.
    changeRepeatWords: context + e.repeatedCode + words + area,
    changeRepeatLength: context + e.repeatedCode + chars + area,
    changeTestWords: context + e.repeatedCode + source + e.tests + area,
    // Region ablations and a removal of all recurring context.
    changeAny: context + edits + area,
    changeNoRegion: context + edits,
    changeFresh: raw + e.message + counts,
    changeCodeOnly: edits + e.revisited,
  };
}

export function developmentReport(dir, name, observed) {
  assert(["priority", "external", "field"].includes(name));
  const rows = scored(dir, name);
  assert.equal(rows.length, observed.length);
  for (const [i, [commit, scores]] of observed.entries()) {
    assert.equal(rows[i].commit, commit);
    Object.assign(rows[i].scores, scores);
  }
  const methods = [
    "tokenRules",
    "tokenBaseline",
    "tokenEdits",
    "tokenEditCount",
    "tokenPast",
    "tokenWithoutPatch",
    ...Object.keys(observed[0][1]),
  ];
  const groups = Array.from(Map.groupBy(rows, (r) => r.repo).values());
  const { summary } = compareQueues(groups, methods, ["tokenChanges", "changeAny"]);
  writeFileSync(join(dir, name + "-region-study.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(
    name,
    rows.length,
    summary.cases,
    "edits",
    summary.stats.tokenEdits.hits,
    "changes",
    summary.stats.tokenChanges.hits,
    "any",
    summary.stats.changeAny.hits,
    "words",
    summary.stats.changeWords.hits,
    "length",
    summary.stats.changeLength.hits,
  );
}

function measure(repos, name) {
  const observations = [];
  for (const p of projects(name)) {
    const repo = repos[p.repo];
    const { selected } = cohort(repo, p);
    const regional = regionInputs(repo, selected);
    for (const row of historyInputs(repo, selected)) {
      const r = regional.next();
      assert(!r.done && row.commit === r.value.commit);
      observations.push([row.commit, changeScores(row, r.value.regions)]);
    }
    assert(regional.next().done);
    console.log(name, p.repo, observations.length);
  }
  return observations;
}

if (import.meta.main) {
  const [file, dir = "reports/token-defects", ...names] = process.argv.slice(2);
  if (!file) throw Error("Use node scripts/token-regions.mjs repos.json [results] [panels...]");
  const repos = repositories(file);
  for (const name of names.length ? names : ["priority", "external", "field"]) {
    assert(["priority", "external", "field"].includes(name));
    developmentReport(dir, name, measure(repos, name));
  }
}
