// A supplemental check on what the linked follow-up actually changed.
// Never feed a later edit, title or reference to the scoring functions.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { git } from "../dist/src/source.js";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { repairLinks } from "../dist/src/defect-model/repairs.js";
import { linkedCommits } from "../dist/src/defect-model/localization.js";
import { comparison } from "../dist/src/priority/comparison.js";
import { read, projects, repositories } from "./token-data.mjs";

const [locations, sample, folder = "reports/token-defects"] = process.argv.slice(2);
if (!locations || !["priority", "external", "field"].includes(sample))
  throw new Error("Use node scripts/token-trace.mjs repos.json priority|external|field [report-dir]");
const repos = repositories(locations);
const merges = read(new URL("../benchmarks/" + sample + "-merges.json", import.meta.url));
const folds = JSON.parse(gunzipSync(readFileSync(join(folder, sample + ".json.gz"))));
const rows = folds.flatMap((f) => f.rows);
const present = new Map(rows.map((r) => [r.commit, r]));
assert.equal(present.size, rows.length);
const exposed = new Set(),
  touched = new Set(),
  exact = new Set();
const repairs = [],
  matches = [],
  coverage = [];
for (const pin of projects(sample)) {
  const repo = repos[pin.repo];
  assert(repo, "Missing repository " + pin.repo);
  const { labels } = cohort(repo, pin);
  for (const label of labels) {
    const r = present.get(label.commit);
    assert.equal(label.repo, r.repo);
    assert.equal(label.time, r.time);
    assert.equal(label.defect, r.positive);
    present.delete(label.commit);
  }
  const first = new Set(
    git(repo, ["--no-lazy-fetch", "rev-list", "--first-parent", pin.head, "--"])
      .toString()
      .trim()
      .split(/\s+/),
  );
  const links = linkedCommits(labels, first, merges[pin.repo]);
  const result = repairLinks(repo, pin.head, labels, links.observe);
  for (const sha of result.exposed) exposed.add(sha);
  for (const event of result.events) {
    touched.add(event.commit);
    repairs.push(event);
  }
  // Retain public SHAs and line counts, omitting paths and source text.
  for (const [key, lines] of Map.groupBy(links.matched, (e) => e.commit + "/" + e.repair)) {
    const [commit, repair] = key.split("/");
    assert(exposed.has(commit));
    exact.add(commit);
    matches.push({ commit, repair, lines: lines.length });
  }
  const stats = {
    repo: pin.repo,
    links: links.listed,
    onBranch: links.exact,
    linkedPRs: links.refs.size,
    exposed: result.exposed.length,
    edited: labels.filter((r) => exact.has(r.commit)).length,
  };
  coverage.push(stats);
  console.log(stats.repo, stats.exposed, stats.linkedPRs, stats.edited);
}
assert.equal(present.size, 0);
const methods = [
  "tokenRisk",
  "tokenRules",
  "tokenBaseline",
  "tokenContext",
  "tokenLexical",
  "tokenCombined",
];
function test(set, restricted) {
  const input = (restricted ? rows.filter((r) => exposed.has(r.commit)) : rows).map((r) => {
    const positive = set.has(r.commit);
    return { ...r, positive, product: positive && r.product };
  });
  return comparison(input, methods, "slots");
}
const summary = {
  coverage,
  overlap: rows.filter((r) => r.positive && touched.has(r.commit)).length,
  linked: test(exact, false),
  linkedExposed: test(exact, true),
  repair: test(touched, false),
  repairExposed: test(touched, true),
};
const save = (suffix, result) =>
  writeFileSync(join(folder, sample + suffix + ".json"), JSON.stringify(result, null, 2) + "\n");
save("-trace", { exposed: [...exposed], repairs, matches });
save("-trace-summary", summary);
console.log(
  sample,
  "exposed",
  exposed.size,
  "linked replacements",
  exact.size,
  "later fixes",
  touched.size,
);
