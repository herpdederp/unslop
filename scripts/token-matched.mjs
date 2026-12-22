// Secondary diagnostic. Compare changes within one project, outside the
// review budget experiment. An unlabelled PR can itself contain a defect.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DAY } from "../dist/src/core.js";
import { interval } from "../dist/src/defect-model/paired.js";
import { edits, scored } from "./token-edits.mjs";

const methods = [
  "tokenRisk",
  "tokenRules",
  "tokenBaseline",
  "tokenContext",
  "tokenLexical",
  "tokenVolume",
  "tokenCode",
  "tokenCombined",
  "tokenControl",
  "lines",
  "blocked",
  "rawBpe",
  "bpeCount",
  "bpeChars",
];

export function matched(
  rows,
  exact,
  product = false,
  keys = methods,
  targets = ["tokenEdits", "tokenRisk"],
) {
  const eligible = (r) => (product ? r.product : r.positive);
  const byRepo = Map.groupBy(rows, (r) => r.repo);
  const pairs = [],
    distinct = new Set();
  let comparisons = 0;
  for (const [repo, group] of byRepo) {
    const controls = group.filter((r) => !r.positive);
    for (const a of group.filter(eligible)) {
      const near = controls.filter((b) => {
        if (a.supported !== b.supported) return false;
        const x = a.scores.lines,
          y = b.scores.lines;
        if (exact) return x === y;
        return Math.abs(a.time - b.time) <= 90 * DAY && 10 * Math.max(x, y) <= 11 * Math.min(x, y);
      });
      if (!near.length) continue;
      comparisons += near.length;
      for (const b of near) distinct.add(b.commit);
      // First average over the controls for this case. An unusually common
      // patch size should not give one case a larger vote.
      const wins = {};
      for (const key of keys) {
        let count = 0;
        for (const b of near) {
          const diff = a.scores[key] - b.scores[key];
          assert(Number.isFinite(diff));
          count += diff > 0 ? 1 : diff === 0 ? 0.5 : 0;
        }
        wins[key] = count / near.length;
      }
      pairs.push({ repo, wins });
    }
  }
  const groups = [...Map.groupBy(pairs, (p) => p.repo).values()];
  function estimate(a, b) {
    return interval(
      groups.map((g) => [g.reduce((sum, p) => sum + (p.wins[a] - (b ? p.wins[b] : 0)), 0), g.length]),
    );
  }
  const rates = Object.fromEntries(keys.map((k) => [k, estimate(k)]));
  if (exact && pairs.length && rates.lines) assert.equal(rates.lines.difference, 0.5);
  const diff = {};
  const contrasts = [
    ...targets.flatMap((target) => keys.filter((k) => k !== target).map((k) => [target, k])),
    ["tokenCode", "tokenVolume"],
    ["tokenCombined", "tokenControl"],
    ["rawBpe", "bpeCount"],
    ["rawBpe", "bpeChars"],
  ];
  for (const [a, b] of contrasts) {
    if (keys.includes(a) && keys.includes(b)) diff[a + "_" + b] = estimate(a, b);
  }
  return {
    exact,
    product,
    cases: rows.filter(eligible).length,
    matched: pairs.length,
    comparisons,
    controls: distinct.size,
    rates,
    diff,
  };
}

// A change can attract a public reference without a reported defect.
// Condition on receipt of a reference, then separately use references
// among unlabelled changes as the outcome. Neither enters any score.
export function referenceChecks(sample, rows, customKeys, targets) {
  const url = new URL("../benchmarks/" + sample + "-references.json", import.meta.url);
  const refs = JSON.parse(readFileSync(url));
  const mentions = new Set(),
    single = new Set();
  const byRepo = Map.groupBy(rows, (r) => r.repo);
  assert.equal(Object.keys(refs).length, byRepo.size);
  for (const [repo, group] of byRepo) {
    const [digest, codes] = refs[repo];
    assert.equal(
      digest,
      createHash("sha256")
        .update(group.map((r) => r.commit).join(""))
        .digest("hex"),
    );
    assert.match(codes, /^[012]+$/);
    assert.equal(codes.length, group.length);
    for (const [i, r] of group.entries()) {
      if (codes[i] !== "0") mentions.add(r.commit);
      if (codes[i] === "2") single.add(r.commit);
      assert(!r.positive || mentions.has(r.commit));
    }
  }
  const keys = customKeys ?? [
    "tokenEdits",
    "tokenEditCount",
    "tokenEditTests",
    "tokenRules",
    "tokenBaseline",
    "tokenContext",
    "tokenPast",
    "lines",
  ];
  function measure(group) {
    return {
      total: group.length,
      exact: matched(group, true, false, keys, targets),
      recent: matched(group, false, false, keys, targets),
    };
  }
  return {
    mentioned: measure(rows.filter((r) => mentions.has(r.commit))),
    single: measure(rows.filter((r) => single.has(r.commit))),
    mentionOnly: measure(
      rows
        .filter((r) => !r.positive)
        .map(({ commit, repo, scores, supported, time }) => ({
          commit,
          repo,
          scores,
          supported,
          time,
          positive: mentions.has(commit),
        })),
    ),
  };
}

if (import.meta.main) {
  const [folder = "reports/token-defects", sample = "priority"] = process.argv.slice(2);
  assert(["priority", "external", "field"].includes(sample));
  const read = (k) => JSON.parse(gunzipSync(readFileSync(join(folder, k + ".json.gz"))));
  const direct = existsSync(join(folder, sample + "-edits.json.gz"));
  const keys = direct ? [...methods, "tokenPast", ...edits] : methods;
  const bpe = sample === "priority" && !direct ? new Map(read(sample + "-frequencies")) : null;
  for (const name of [sample, sample + "2026"]) {
    const rows = direct ? scored(folder, name) : read(name).flatMap((f) => f.rows);
    assert.equal(new Set(rows.map((r) => r.commit)).size, rows.length);
    for (const r of rows) {
      if (bpe) Object.assign(r.scores, bpe.get(r.commit));
      assert(!r.product || r.positive);
      assert(Number.isSafeInteger(r.scores.lines) && r.scores.lines >= 0);
      assert(keys.every((k) => Number.isFinite(r.scores[k])));
    }
    const results = {
      exact: matched(rows, true, false, keys),
      recent: matched(rows, false, false, keys),
      productExact: matched(rows, true, true, keys),
      productRecent: matched(rows, false, true, keys),
    };
    if (direct && name === sample) results.references = referenceChecks(name, rows);
    writeFileSync(join(folder, name + "-matched.json"), JSON.stringify(results, null, 2) + "\n");
    console.log(
      name,
      "eligible",
      results.exact.cases,
      "exact",
      results.exact.matched,
      "similar size within 90 days",
      results.recent.matched,
    );
  }
}
