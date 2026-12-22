// Keep the review lists fixed. Vary only the definition of a case.
// All Git history and follow-up data enter here, after the score join.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { interval } from "../dist/src/defect-model/paired.js";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { read } from "./token-data.mjs";
import { matched } from "./token-matched.mjs";
import { fromDisk, focus } from "./token-renew-report.mjs";

const keys = [
  ...focus,
  "tokenRules",
  "tokenBaseline",
  "tokenEdits",
  "changeSizeLength",
  "changeWords",
  "changeLength",
  "changeTestWords",
  "changeAny",
  "tokenPast",
  "tokenWithoutPatch",
  "frequencyHistory",
  "tokenRisk",
  "rawBpe",
  "bpeCount",
  "lines",
];
const digest = () => createHash("sha256");

export function endpoints(dir, sample, groups) {
  const file = new URL("../benchmarks/defects-" + sample + "-review.csv", import.meta.url);
  const sources = readFileSync(file, "utf8")
    .trimEnd()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => {
      const [repo, , commit, ref, stamp, kind] = line.slice(1, -1).split('","');
      assert(["product", "other", "uncertain"].includes(kind));
      return { repo, commit, ref, time: Date.parse(stamp), kind, id: repo + "/" + ref };
    });
  const accepted = sources.filter((r) => r.kind !== "uncertain");
  const count = Map.groupBy(accepted, (r) => r.id);
  const cases = new Set(accepted.map((r) => r.commit));
  const owners = new Map(groups.flatMap((g) => g.map((r) => [r.commit, r.repo])));
  for (const r of sources) assert.equal(owners.get(r.commit), r.repo);
  const exposed = new Set();
  const changed = new Set();
  const byTitle = new Set(),
    named = new Set();
  const repairs = read(join(dir, sample + "-replacement-edges.json"));
  for (const id of repairs.exposed) {
    assert(owners.has(id));
    exposed.add(id);
  }
  for (const id of repairs.any) {
    assert(exposed.has(id));
    changed.add(id);
  }
  for (const m of repairs.matches) {
    assert(cases.has(m.commit) && changed.has(m.commit));
    named.add(m.commit);
  }
  for (const m of repairs.repairs) {
    assert(changed.has(m.commit));
    byTitle.add(m.commit);
  }
  function withTests(key, basis) {
    const proof = read(join(dir, sample + "-" + key + "-repairs.json"));
    const result = new Set();
    for (const r of proof.repairs)
      for (const commit of r.origins) {
        assert(basis.has(commit) && owners.get(commit) === r.repo);
        if (r.after !== null && r.after > r.before) result.add(commit);
      }
    assert.equal(result.size, proof.cases);
    return result;
  }
  const mentions = new Set(sources.map((r) => r.commit));
  const independent = accepted.filter((r) => count.get(r.id).length === 1);
  return {
    exposed,
    sets: {
      accepted: cases,
      unshared: new Set(independent.map((r) => r.commit)),
      issue: new Set(accepted.filter((r) => r.ref.startsWith("issues/")).map((r) => r.commit)),
      inclusive: mentions,
      named,
      namedTests: withTests("test", named),
      byTitle,
      titleTests: withTests("title", byTitle),
      changed,
    },
  };
}

export function fixedLists(groups, sets, reference) {
  const hashes = Object.fromEntries(keys.map((k) => [k, digest()]));
  const counts = Object.fromEntries(
    Object.keys(sets).map((outcome) => [
      outcome,
      {
        cases: 0,
        hits: Object.fromEntries(keys.map((k) => [k, 0])),
        pairs: Object.fromEntries(
          focus.flatMap((target) =>
            keys
              .filter((base) => base !== target)
              .map((base) => [target + "-" + base, { target, base, blocks: [], gained: 0, lost: 0 }]),
          ),
        ),
      },
    ]),
  );
  for (const g of groups) {
    const lists = {};
    for (const k of keys) {
      const selected = selectEditReviews(
        g.map((r) => ({ commit: r.commit, lines: r.scores.lines, score: r.scores[k] })),
      );
      const ids = new Set(selected.rows.map((r) => r.commit));
      for (const row of g) if (ids.has(row.commit)) hashes[k].update(row.commit);
      lists[k] = ids;
    }
    for (const [endpoint, positive] of Object.entries(sets)) {
      const cases = g.filter((r) => positive.has(r.commit));
      if (!cases.length) continue;
      const a = counts[endpoint];
      a.cases += cases.length;
      const hits = {};
      for (const k of keys) {
        hits[k] = new Set(cases.filter((r) => lists[k].has(r.commit)));
        a.hits[k] += hits[k].size;
      }
      for (const diff of Object.values(a.pairs)) {
        const first = hits[diff.target],
          second = hits[diff.base];
        const same = first.intersection(second).size;
        diff.gained += first.size - same;
        diff.lost += second.size - same;
        diff.blocks.push([first.size - second.size, cases.length]);
      }
    }
  }
  for (const [key, row] of Object.entries(counts)) {
    assert.equal(row.cases, sets[key].size);
    for (const d of Object.values(row.pairs)) {
      assert.equal(d.gained - d.lost, row.hits[d.target] - row.hits[d.base]);
      d.recall = interval(d.blocks);
      delete d.blocks;
    }
  }
  for (const k of keys) {
    assert.equal(hashes[k].digest("hex"), reference.stats[k].selectedSha256, k);
    assert.equal(counts.accepted.hits[k], reference.stats[k].hits);
  }
  return counts;
}

export function corroboration(groups, dir, sample, primary) {
  const { exposed, sets } = endpoints(dir, sample, groups);
  const fixed = fixedLists(groups, sets, primary);
  const rows = groups.flat();
  const compare = (basis, outcome) =>
    matched(
      rows.filter((r) => basis.has(r.commit)).map((r) => ({ ...r, positive: outcome.has(r.commit) })),
      false,
      false,
      keys,
      focus,
    );
  const checks = {
    amongExposed: compare(exposed, sets.named),
    amongReplaced: compare(sets.changed, sets.named),
    testRepairsAmongReplaced: compare(sets.changed, sets.titleTests),
  };
  const overlap = Object.fromEntries(
    Object.entries(sets).map(([k, set]) => [k, set.intersection(sets.accepted).size]),
  );
  return { exposed: exposed.size, overlap, fixed, checks };
}
if (import.meta.main) {
  const [dir = "reports/token-defects"] = process.argv.slice(2);
  const { groups } = fromDisk(dir);
  const primary = read(join(dir, "renew-primary.json"));
  const result = corroboration(groups, dir, "renew", primary);
  writeFileSync(join(dir, "renew-corroboration.json"), JSON.stringify(result) + "\n");
  console.log(result.exposed, result.overlap);
}
