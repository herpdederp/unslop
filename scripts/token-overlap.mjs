// A descriptive check on the larger training pool for the BPE table.
// Duplicated patches need not share a Git ID. Even different text can yield
// the same learned presence feature vector after the vocabulary filter.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { samples } from "../dist/src/defect-model/cache.js";
import { development, projects, repositories } from "./token-data.mjs";
import { compareQueues } from "./token-compare.mjs";
import { checkLocks, readProject, tableFor, sha256 } from "./token-renew.mjs";

export const earlier = () => [...development, ...["priority", "external", "field"].flatMap(projects)];

export function signature(tokens, vocabulary) {
  const keys = [];
  for (let i = 0; i < tokens.bpe.length; i += 2) {
    const id = tokens.bpe[i];
    if (vocabulary.has(id)) keys.push(id);
  }
  // Ignore multiplicity. This also treats identical IDs with different
  // counts in the TF-IDF variant as repeats, a conservative exclusion.
  keys.sort((a, b) => a - b);
  const bytes = Buffer.allocUnsafe(keys.length * 4);
  for (const [i, key] of keys.entries()) bytes.writeUInt32LE(key, 4 * i);
  return {
    source: tokens.fingerprint,
    text: tokens.profile.fingerprint,
    terms: keys.length ? sha256(bytes) : null,
    used: keys.length,
  };
}

export function trainingIndex() {
  const ids = new Set(),
    source = new Set(),
    text = new Set(),
    terms = new Set();
  return {
    ids,
    add(commit, signature) {
      assert(!ids.has(commit));
      ids.add(commit);
      if (signature.source) source.add(signature.source);
      if (signature.text) text.add(signature.text);
      if (signature.terms) terms.add(signature.terms);
    },
    match(commit, signature) {
      assert(!ids.has(commit), "Repeated Git ID");
      return {
        source: source.has(signature.source),
        text: text.has(signature.text),
        terms: terms.has(signature.terms),
      };
    },
  };
}

export function report(groups) {
  const statistics = {};
  const rows = groups.flat();
  for (const type of ["source", "text", "terms", "any", "unseen"]) {
    const subset = rows.filter((r) => r.overlap[type]);
    statistics[type] = { changes: subset.length, cases: subset.filter((r) => r.positive).length };
  }
  const methods = [
    "tokenChanges",
    "tokenRules",
    "tokenBaseline",
    "tokenPast",
    "tokenWithoutPatch",
    "rawBpe",
    "bpeCount",
    "bpeChars",
    "changeSizeWords",
    "changeWords",
    "bpeHistory",
    "tfidfHistory",
    "frequencyHistory",
    "frequencyTfIdf",
  ];
  const controls = ["tokenChanges", "bpeHistory", "tfidfHistory", "rawBpe"];
  const compare = (keep) =>
    compareQueues(
      groups.map((g) => g.filter(keep)),
      methods,
      controls,
    ).summary;
  return {
    statistics,
    disjoint: compare((r) => !r.overlap.any),
    covered: compare((r) => r.overlap.unseen),
  };
}

export async function overlap(dir, records) {
  const pins = checkLocks();
  const { bpe } = tableFor(dir);
  const vocabulary = new Set(bpe.terms.map(([key]) => key));
  const table = trainingIndex();
  for (const p of earlier())
    for await (const { commit, record } of records(p, vocabulary)) table.add(commit, record);
  assert.equal(table.ids.size, bpe.documents);
  const groups = [];
  for (const pin of pins) {
    const rows = readProject(dir, pin);
    let i = 0;
    for await (const { commit, record } of records(pin, vocabulary)) {
      const row = rows[i++];
      assert.equal(row.commit, commit);
      assert.equal(row.covered, record.used);
      const match = table.match(commit, record);
      const any = match.source || match.text || match.terms;
      assert(!row.duplicate || match.source || match.text);
      row.overlap = {
        ...match,
        any,
        unseen: !any && record.used > 0 && !row.windowClipped && !row.incomplete,
      };
    }
    assert.equal(i, rows.length);
    groups.push(rows);
  }
  const result = report(groups);
  writeFileSync(join(dir, "renew-overlap.json"), JSON.stringify(result) + "\n");
  console.log("Training PRs", table.ids.size, result.statistics);
}

if (import.meta.main) {
  const [file, dir = "reports/token-defects", cache = ".work/token-cache"] = process.argv.slice(2);
  if (!file) throw Error("Use node scripts/token-overlap.mjs repos.json [results] [cache]");
  const repos = repositories(file);
  async function* records(pin, vocabulary) {
    const rows = await samples(repos[pin.repo], pin, cache);
    for (const r of rows) yield { commit: r.label.commit, record: signature(r.tokens, vocabulary) };
  }
  await overlap(dir, records);
}
