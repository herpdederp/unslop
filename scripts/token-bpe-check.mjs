// Cross-check the optional portable tokenizer against the benchmark on Git
// inputs. Compare packed windows with exact ID tuples before combining them.
import assert from "node:assert/strict";
import { isSource, isTest } from "../dist/src/analysis/syntax.js";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { scoreAdditions, textLimit, patches } from "../dist/src/defect-model/tokens.js";
import { projects, repositories } from "./token-data.mjs";

const [map] = process.argv.slice(2);
if (!map) throw new Error("Run npm run pack:bpe, then node scripts/token-bpe-check.mjs repos.json");
const { encode, decode, ngrams, tokenizeBpeDiff } = await import("../reports/token-defects/bpe.mjs");
const repos = repositories(map);
function measure(list) {
  let used = 0;
  for (const data of list.values()) used += Math.sqrt(data);
  return used / 3;
}
let files = 0,
  sides = 0,
  tokens = 0,
  hunks = 0,
  encoded = 0,
  clipped = 0,
  changes = 0,
  distinct = 0,
  windows = 0,
  repositoriesChecked = 0,
  folded = 0,
  affected = 0;
let largestDifference = 0;
function check(row) {
  const a = scoreAdditions(row.files).additions;
  const byId = new Map(),
    byHash = new Map();
  let left = textLimit,
    observed = 0,
    characters = 0,
    lines = 0;
  for (const f of row.files) {
    if (!isSource(f.path)) continue;
    files++;
    const channel = Number(isTest(f.path));
    const parts = tokenizeBpeDiff(f);
    for (const { added, removed } of parts) {
      hunks++;
      // Preserve boundary markers and literal spellings. Decode the complete
      // hunk before applying the independent 128 Ki code unit addition limit.
      const text = decode(added);
      const old = decode(removed);
      assert.deepEqual(encode(text), added);
      assert.deepEqual(encode(old), removed);
      sides += 2;
      characters += text.length;
      lines += text.split("\n").length - 1;
      const ids = left < text.length ? encode(text.slice(0, left)) : added;
      left = Math.max(0, left - text.length);
      observed += ids.length;
      for (const gram of ngrams(ids)) {
        const term = channel + ":" + gram.join(",");
        let h = (2166136261n * 16777619n) & 0xffffffffn;
        for (const id of gram) h = ((h ^ BigInt(id)) * 16777619n) & 0xffffffffn;
        const key = channel * 2 ** 32 + Number(h);
        byId.set(term, 1 + (byId.get(term) ?? 0));
        byHash.set(key, 1 + (byHash.get(key) ?? 0));
        windows++;
      }
    }
  }
  assert.equal(observed, a.tokens);
  assert.equal(characters, a.characters);
  assert.equal(lines, a.lines);
  assert.equal(a.clipped, characters > textLimit);
  assert.equal(a.distinct, byHash.size);
  assert(Math.abs(a.mass - measure(byHash)) < 1e-7);
  if (byHash.size !== byId.size) {
    affected++;
    folded += byId.size - byHash.size;
    largestDifference = Math.max(largestDifference, Math.abs(a.mass - measure(byId)));
  }
  clipped += Number(a.clipped);
  tokens += observed;
  distinct += byId.size;
  changes++;
  encoded += Number(observed > 0);
}
for (const tag of ["priority", "external", "field"]) {
  for (const pin of projects(tag)) {
    const repo = repos[pin.repo];
    const { labels } = cohort(repo, pin);
    const ids = labels
      .map((r) => r.commit)
      .sort()
      .slice(0, 3);
    for (const row of patches(repo, ids)) check(row);
    repositoriesChecked++;
  }
  console.log(tag, repositoriesChecked, changes);
}
console.log(
  JSON.stringify({
    repositoriesChecked,
    changes,
    encoded,
    clipped,
    files,
    hunks,
    sides,
    tokens,
    windows,
    distinct,
    affected,
    folded,
    largestDifference,
  }),
);
