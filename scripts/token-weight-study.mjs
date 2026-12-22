// Development only. Replay the three completed panels with the term
// counts available before each panel. No data from the next project set
// enter the exploratory comparisons or their scaling constants.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { scored } from "./token-edits.mjs";
import { compareQueues } from "./token-compare.mjs";

// Weights for the new projects stay fixed even for a queue of one PR.
// Both presence and TF-IDF use the precomputed table and the same bound.
export function weightedScores({ tokenPast, tokenWithoutPatch }, { bpe, syntax }) {
  const adjust = (value) => 0.5 * Math.max(-1.5, Math.min(1.5, value));
  return {
    bpePresence: bpe.presence,
    bpeTfIdf: bpe.tfidf,
    syntaxPresence: syntax.presence,
    bpeMeta: tokenWithoutPatch + adjust(bpe.presence),
    bpeHistory: tokenPast + adjust(bpe.presence),
    tfidfHistory: tokenPast + adjust(bpe.tfidf),
    syntaxHistory: tokenPast + adjust(syntax.presence),
    pairHistory: tokenPast + (adjust(bpe.presence) + adjust(syntax.presence)) / 2,
  };
}

function replay(dir, name) {
  const rows = scored(dir, name);
  const windows = JSON.parse(gunzipSync(readFileSync(join(dir, name + "-sequences.json.gz"))));
  assert.equal(windows.length, rows.length);
  // The pilot compared several transformations on these panels. A
  // within-panel RMS was used for exploration only. Keep it separate
  // from the unscaled, saturated weights for the new projects.
  const rms = (k, style) =>
    Math.max(1e-7, Math.sqrt(windows.reduce((s, [, w]) => s + w[k][style] ** 2, 0) / rows.length));
  const norm = {};
  for (const key of ["bpe", "syntax"]) {
    norm[key] = { presence: rms(key, "presence"), tfidf: rms(key, "tfidf") };
  }
  for (const [i, [commit, w]] of windows.entries()) {
    const r = rows[i],
      s = r.scores;
    assert.equal(commit, r.commit);
    Object.assign(s, weightedScores(s, w));
    for (const k of ["bpe", "syntax"]) {
      for (const style of ["presence", "tfidf"]) {
        const x = w[k][style] / norm[k][style];
        const prefix = k + "-" + style + "-adjusted16-";
        s[prefix + "history"] = s.tokenPast + 0.2 * x;
        s[prefix + "meta"] = s.tokenWithoutPatch + 0.2 * x;
        s[prefix + "edit"] = s.tokenEdits + 0.6 * x;
      }
    }
  }
  const methods = [
    "tokenRules",
    "tokenBaseline",
    "tokenPast",
    "tokenWithoutPatch",
    "tokenEdits",
    ...Object.keys(weightedScores(rows[0].scores, windows[0][1])),
    ...Object.keys(rows[0].scores).filter((k) => k.includes("-adjusted16-")),
  ];
  const groups = Array.from(Map.groupBy(rows, (r) => r.repo).values());
  const { summary } = compareQueues(groups, methods, ["bpeHistory"]);
  const result = { name, rms: norm, ...summary };
  writeFileSync(join(dir, name + "-window-study.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(
    name,
    rows.length,
    summary.cases,
    "history",
    summary.stats.tokenPast.hits,
    "BPE",
    summary.stats.bpeHistory.hits,
    "TF-IDF",
    summary.stats.tfidfHistory.hits,
  );
}
if (import.meta.main) {
  const [dir = "reports/token-defects", ...panels] = process.argv.slice(2);
  for (const name of panels.length ? panels : ["priority", "external", "field"]) {
    assert(["priority", "external", "field"].includes(name));
    replay(dir, name);
  }
}
