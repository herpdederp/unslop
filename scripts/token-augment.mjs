// Does the new ordering add anything if the existing ranking stays in
// the queue? Give each ranking the same weight. Only use one project's
// current backlog. No labels, reference text or fitted stacking weights.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareQueues } from "./token-compare.mjs";
import { fromDisk } from "./token-renew-report.mjs";

export const anchors = ["tokenRules", "tokenBaseline", "tokenPast"];
export const additions = [
  "tokenChanges",
  "tokenEdits",
  "changeSizeWords",
  "changeSizeLength",
  "changeWords",
  "changeLength",
  "changeTestWords",
  "changeCodeOnly",
  "rawBpe",
  "bpeCount",
  "bpeChars",
];
export function midranks(values) {
  assert(values.every(Number.isFinite));
  const indices = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const output = new Float64Array(values.length);
  // A constant signal contributes 1/2 for every change. Use the
  // midpoint of each tie before using the Git ID for final sorting.
  for (let start = 0; start < indices.length;) {
    let end = start + 1;
    while (end < indices.length && values[indices[end]] === values[indices[start]]) end++;
    for (let i = start; i < end; i++) output[indices[i]] = (start + end) / (2 * indices.length);
    start = end;
  }
  return output;
}

export function combine(rows, anchor, keys = additions) {
  const mid = (k) => midranks(rows.map((r) => r.scores[k]));
  const reference = mid(anchor);
  const sets = Object.fromEntries(keys.map((k) => [k, mid(k)]));
  return rows.map((r, i) => {
    const scores = { lines: r.scores.lines, original: r.scores[anchor], reference: reference[i] };
    for (const key of keys) scores["plus-" + key] = (reference[i] + sets[key][i]) / 2;
    const { commit, repo, product, positive } = r;
    return { commit, repo, product, positive, scores };
  });
}

export function augment(groups) {
  const report = {};
  for (const anchor of anchors) {
    const panels = groups.map((g) => combine(g, anchor));
    const methods = ["original", "reference", ...additions.map((k) => "plus-" + k)];
    report[anchor] = compareQueues(panels, methods, ["plus-tokenChanges", "plus-rawBpe"]).summary;
  }
  return report;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? "reports/token-defects";
  const { groups } = fromDisk(dir);
  const result = augment(groups);
  writeFileSync(join(dir, "renew-augment.json"), JSON.stringify(result, null, 2) + "\n");
  for (const [k, data] of Object.entries(result)) {
    const s = data.stats;
    console.log(
      k,
      s.original.hits,
      s.reference.hits,
      s["plus-tokenChanges"].hits,
      s["plus-changeWords"].hits,
      s["plus-rawBpe"].hits,
      s["plus-bpeCount"].hits,
    );
  }
}
