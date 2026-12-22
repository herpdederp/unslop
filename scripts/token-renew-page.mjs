// Render an offline copy of the held-out comparison from the locked
// scores. Recreate the exact selected ID lists, then join public evidence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { order } from "../dist/src/priority/queue.js";
import { fromDisk, decide } from "./token-renew-report.mjs";
import { reviewPage } from "./token-renew-view.mjs";
const labels = {
  tokenChanges: "Change tokenizer",
  tokenRules: "Unslop findings",
  tokenBaseline: "Findings + volume",
  tokenPast: "Fitted history",
  tokenEdits: "Previous edit rule",
  changeSizeWords: "Size + file activity",
  changeSizeLength: "Lengths + file activity",
  changeWords: "Context + token counts",
  changeLength: "Context + character counts",
  changeRepeatWords: "Repetition + token counts",
  changeRepeatLength: "Repetition + lengths",
  changeTestWords: "Counts + test terms",
  changeAny: "All revisited locations",
  changeNoRegion: "No location bonus",
  changeCodeOnly: "Code and test terms alone",
  rawBpe: "BPE window frequencies",
  bpeCount: "BPE token count",
  bpeChars: "Length of additions",
  bpeHistory: "History + BPE weights",
  frequencyHistory: "History + frequency bands",
  tfidfHistory: "History + BPE TF-IDF",
  frequencyTfIdf: "History + TF-IDF bands",
  syntaxHistory: "History + syntax weights",
};
export function readLedger(text) {
  const [header, ...lines] = text.replaceAll("\r\n", "\n").trimEnd().split("\n");
  assert.equal(header, '"repository","pr","sha","evidence","utc","class","basis"');
  const map = new Map();
  for (const line of lines) {
    const m =
      /^"([\w.-]+\/[\w.-]+)","([1-9]\d*)","([a-f0-9]{40})","((?:pull|issues)\/\d+|commit\/[a-f0-9]{40})","([^"]+)","(product|other|uncertain)","((?:[^"]|"")*)"$/.exec(
        line,
      );
    assert(m, "Invalid evidence record");
    const [, repo, pr, id, ref, utc, category, note] = m;
    if (category === "uncertain") continue;
    assert(Number.isFinite(Date.parse(utc)));
    assert(!repo.split("/").some((k) => k === "." || k === ".."));
    if (!map.has(id)) map.set(id, { repo, pr, links: [] });
    const item = map.get(id);
    assert.equal(item.repo, repo);
    assert.equal(item.pr, pr);
    item.links.push({ ref, utc, category, note: note.replaceAll('""', '"') });
  }
  return map;
}

function evidence(groups, main, ledger) {
  const keys = Object.keys(labels);
  const sums = keys.map(() => ({ hash: createHash("sha256"), cost: 0, hits: 0, product: 0 }));
  const items = [];
  for (const [j, group] of groups.entries()) {
    const selected = group.filter((r) => r.positive);
    const project = main.projects[j];
    assert.equal(project.repo, group[0].repo);
    assert.equal(group.length, project.changes);
    assert.equal(selected.length, project.cases);
    const records = new Map();
    for (const r of selected) {
      const entry = ledger.get(r.commit);
      assert.equal(entry?.repo, r.repo);
      assert.equal(
        entry.links.some((e) => e.category === "product"),
        r.product,
      );
      const detail = {
        ...entry,
        id: r.commit,
        at: r.time,
        lines: r.scores.lines,
        blocked: !!r.scores.blocked,
        incomplete: r.incomplete,
        depth: r.depth,
        edits: r.editCounts,
        locations: r.actionHits,
        clipped: r.historyClipped || r.clipped || r.regionClipped,
        n: group.length,
        ranks: [],
      };
      items.push(detail);
      records.set(r.commit, detail);
    }
    for (const [i, k] of keys.entries()) {
      const candidates = group.map((r) => ({
        commit: r.commit,
        score: r.scores[k],
        lines: r.scores.lines,
      }));
      const plan = selectEditReviews(candidates);
      const chosen = new Set(plan.rows.map((r) => r.commit));
      assert.equal(plan.opened, project.opened);
      assert.equal(plan.changedLines, project.stats[k].lines);
      sums[i].cost += plan.changedLines;
      for (const row of group)
        if (chosen.has(row.commit)) {
          sums[i].hash.update(row.commit);
          if (row.positive) sums[i].hits++;
          if (row.product) sums[i].product++;
        }
      // Preserve the rank before line adjustment as well as whether
      // each change made the actual list. A negative entry was skipped.
      for (const [pos, c] of order(candidates).entries()) {
        const value = records.get(c.commit);
        if (value) value.ranks.push((pos + 1) * (chosen.has(c.commit) ? 1 : -1));
      }
    }
  }
  assert.equal(items.length, main.cases);
  for (const [i, k] of keys.entries()) {
    const ref = main.stats[k],
      sum = sums[i];
    assert.equal(sum.hash.digest("hex"), ref.selectedSha256);
    assert.equal(sum.cost, ref.lines);
    assert.equal(sum.hits, ref.hits);
    assert.equal(sum.product, ref.product);
  }
  return items;
}
export function reportData(groups, main, alerts, ledger) {
  assert.deepEqual(decide(main), main.decision);
  const items = evidence(groups, main, ledger);
  const names = Object.keys(labels);
  const pairs = {};
  for (const a of ["tokenChanges", "rawBpe", "bpeHistory", "tfidfHistory"]) {
    const index = names.indexOf(a);
    pairs[a] = {};
    for (const [i, k] of names.entries()) {
      if (k === a) continue;
      const x = main.comparisons[a + "-" + k];
      assert.equal(items.filter((r) => r.ranks[index] > 0 && r.ranks[i] < 0).length, x.gained);
      assert.equal(items.filter((r) => r.ranks[index] < 0 && r.ranks[i] > 0).length, x.lost);
      pairs[a][k] = x;
    }
  }
  const flags = {};
  for (const key of ["blocked", "calibrated", "growth", "weakened"]) {
    const r = alerts[key];
    assert.equal(r.cases, main.cases);
    assert.equal(r.opened, r.slots);
    assert.equal(r.stats[key].lines, r.budget);
    flags[key] = { n: r.opened, lines: r.budget, hits: r.stats[key].hits };
    for (const a of Object.keys(pairs)) {
      assert(r.stats[a].lines <= r.budget);
      flags[key][a] = {
        hits: r.stats[a].hits,
        lines: r.stats[a].lines,
        recall: r.comparisons[a + "-" + key].recall,
      };
    }
  }
  const { repositories, changes, opened, cases, budget, decision } = main;
  const stats = Object.fromEntries(names.map((k) => [k, main.stats[k]]));
  return { labels, stats, pairs, flags, items, repositories, changes, opened, cases, budget, decision };
}

export function page(data) {
  const template = readFileSync(new URL("./token-renew.html", import.meta.url), "utf8").replaceAll(
    "\r\n",
    "\n",
  );
  const code = "(" + reviewPage.toString().replaceAll("\r\n", "\n") + ")(document)";
  assert(!/<\/script/i.test(code));
  const hash = createHash("sha256").update(code).digest("base64");
  return template
    .replace("SCRIPT_HASH", () => hash)
    .replace(/<script>\s*\/\* VIEW \*\/\s*<\/script>/, () => "<script>" + code + "</script>")
    .replace("/* DATA */", () => JSON.stringify(data).replaceAll("<", "\\u003c"));
}
if (import.meta.main) {
  const [dir = "reports/token-defects"] = process.argv.slice(2);
  const read = (name) => JSON.parse(readFileSync(join(dir, "renew-" + name + ".json")));
  const { groups } = fromDisk(dir);
  const refs = readLedger(
    readFileSync(new URL("../benchmarks/defects-renew-review.csv", import.meta.url), "utf8"),
  );
  const main = read("primary");
  assert.equal(refs.size, main.cases);
  const data = reportData(groups, main, read("flags"), refs);
  const target = join(dir, "changes.html");
  writeFileSync(target, page(data));
  console.log(target, data.repositories, data.changes, data.cases);
}
