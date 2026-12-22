// Exploratory sensitivity to missing and ambiguous outcome attributions.
// Keep all scores and queue positions. Only change what counts as a hit.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { comparison } from "../dist/src/priority/comparison.js";

import { allocate } from "../dist/src/defect-model/effort.js";
import { interval } from "../dist/src/defect-model/paired.js";
import { scored } from "./token-edits.mjs";

const [folder = "reports/token-defects", sample = "priority"] = process.argv.slice(2);
assert(["priority", "external", "field"].includes(sample));
const file = new URL("../benchmarks/defects-" + sample + "-review.csv", import.meta.url);
const entries = readFileSync(file, "utf8").trimEnd().replaceAll("\r\n", "\n").split("\n").slice(1);
const links = entries.map((entry) => {
  const [repo, , sha, ref, utc, category] = entry.slice(1, -1).split('","');
  assert(["product", "other", "uncertain"].includes(category));
  return { repo, sha, ref, time: Date.parse(utc), category, id: repo + "/" + ref };
});
const byCommit = Map.groupBy(links, (x) => x.sha);
const count = Map.groupBy(
  links.filter((x) => x.category !== "uncertain"),
  (x) => x.id,
);
const keys = [
  "tokenRisk",
  "tokenRules",
  "tokenBaseline",
  "tokenContext",
  "tokenLexical",
  "tokenControl",
  "tokenCombined",
];

const direct =
  existsSync(join(folder, sample + "-edits.json.gz")) && existsSync(join(folder, sample + "-limits.json"));
const rows = direct
  ? scored(folder, sample)
  : JSON.parse(gunzipSync(readFileSync(join(folder, sample + ".json.gz")))).flatMap((f) => f.rows);
const checks = join(folder, sample + "-test-repairs.json");
let additions;
if (existsSync(checks)) {
  const { cases, repairs } = JSON.parse(readFileSync(checks));
  additions = new Set(
    repairs.filter((r) => r.after !== null && r.after > r.before).flatMap((r) => r.origins),
  );
  assert.equal(additions.size, cases);
  assert.equal(rows.filter((r) => r.positive && additions.has(r.commit)).length, cases);
}
const decisions = rows.map((r) => {
  const events = byCommit.get(r.commit) ?? [];
  const accepted = events.filter((x) => x.category !== "uncertain");
  assert(events.every((x) => x.repo === r.repo));
  assert.equal(r.positive, accepted.length > 0);
  assert.equal(
    r.product,
    accepted.some((x) => x.category === "product"),
  );
  const unique = accepted.filter((x) => count.get(x.id).length === 1);
  byCommit.delete(r.commit);
  return {
    unshared: unique.length > 0,
    repair: unique.some((x) => x.ref.startsWith("pull/") || x.ref.startsWith("commit/")),
    delayed: unique.some((x) => x.time >= r.time + 86400000),
    issue: accepted.some((x) => x.ref.startsWith("issues/")),
    inclusive: events.length > 0,
    ...(additions && { addedAssertions: additions.has(r.commit) }),
  };
});
assert.equal(byCommit.size, 0);
const report = {};
for (const name of Object.keys(decisions[0])) {
  const input = rows.map((r, i) => {
    const positive = decisions[i][name];
    return { ...r, positive, product: positive && r.product };
  });
  const out = comparison(input, keys, "slots");
  report[name] = out;
  console.log(name, out.cases, out.methods.tokenRisk.hits, out.differences.tokenContext.earlier.project);
}

// Keep selection independent of the evidence rule. Reuse each project's
// exact opening set across all definitions and check it against the
// original hit count before reporting any sensitivity results.
function underBothLimits() {
  const controls = [
    "tokenRules",
    "tokenBaseline",
    "tokenRisk",
    "tokenPast",
    "tokenEditCount",
    "tokenEditLength",
    "tokenEditTests",
  ];
  const methods = ["tokenEdits", ...controls];
  const expected = JSON.parse(readFileSync(join(folder, sample + "-limits.json"))).report.balanced;
  const projects = [...Map.groupBy(rows, (r) => r.repo).values()];
  const review = new Map();
  for (const key of methods) {
    const selected = new Set();
    let lines = 0,
      hits = 0;
    for (const group of projects) {
      const sorted = group.toSorted(
        (a, b) => b.scores[key] - a.scores[key] || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0),
      );
      const batch = allocate(sorted, 10, key);
      lines += batch.used;
      for (const r of batch.chosen) {
        selected.add(r.commit);
        if (r.positive) hits++;
      }
    }
    const ref = expected.stats[key];
    assert.deepEqual([hits, lines, selected.size], [ref.hits, ref.lines, ref.opened]);
    review.set(key, selected);
  }
  for (const [name, out] of Object.entries(report)) {
    const positives = rows.filter((r, i) => decisions[i][name]);
    const groups = [...Map.groupBy(positives, (r) => r.repo).values()];
    const count = (group, key) => group.reduce((s, r) => s + Number(review.get(key).has(r.commit)), 0);
    const hits = Object.fromEntries(methods.map((key) => [key, count(positives, key)]));
    const recall = Object.fromEntries(
      controls.map((key) => [
        key,
        interval(groups.map((g) => [count(g, "tokenEdits") - count(g, key), g.length])),
      ]),
    );
    out.balanced = { hits, recall };
  }
}
if (direct) underBothLimits();
writeFileSync(join(folder, sample + "-evidence.json"), JSON.stringify(report, null, 2) + "\n");
