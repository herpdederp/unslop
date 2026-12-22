// Can a reviewer act at landing? A separate backlog check also asks what
// remains to review if Unslop blockers and incomplete checks are kept aside.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { batchSize, createReviewSelector } from "../dist/src/defect-model/stream.js";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { interval } from "../dist/src/defect-model/paired.js";
import { scored } from "./token-edits.mjs";

export function firstReport(sample) {
  const first = new Map();
  const url = new URL("../benchmarks/defects-" + sample + "-review.csv", import.meta.url);
  for (const row of readFileSync(url, "utf8").trimEnd().split(/\r?\n/).slice(1)) {
    const [, , sha, , at, kind] = row.slice(1, -1).split('","');
    if (kind === "uncertain") continue;
    assert(["product", "other"].includes(kind));
    const time = Date.parse(at);
    assert(Number.isFinite(time));
    first.set(sha, Math.min(time, first.get(sha) ?? Infinity));
  }
  return first;
}

function live(group, key) {
  const decide = createReviewSelector();
  return group.filter((r) => decide({ commit: r.commit, score: r.scores[key] }).review);
}

function backlog(group, key) {
  const candidates = group.map(({ commit, scores }) => ({
    commit,
    score: scores[key],
    lines: scores.lines,
  }));
  const { rows, limits, changedLines } = selectEditReviews(candidates);
  assert(rows.length <= limits.slots && changedLines <= limits.lines);
  const selected = new Set(rows.map((r) => r.commit));
  return group.filter((r) => selected.has(r.commit));
}

const total = (a, fn) => a.reduce((s, r) => s + Number(fn(r)), 0);

// Benchmark only completed blocks. Each prefix has the same decisions
// with or without an incomplete trailing block. The history used to score
// changes still includes the whole eligible stream for each repository.
export function arrivalReport(groups, times, keys, targets, mode) {
  assert(["live", "passing", "passingLive"].includes(mode));
  const online = mode !== "passing";
  const counts = {
    projects: 0,
    changes: 0,
    incompleteTail: 0,
    cases: 0,
    product: 0,
    later: 0,
    reviews: 0,
    lines: 0,
  };
  const stats = Object.fromEntries(keys.map((key) => [key, { hits: 0, product: 0, later: 0, lines: 0 }]));
  const codes = Object.fromEntries(keys.map((k) => [k, createHash("sha256")]));
  const pairs = {};
  for (const key of targets) {
    assert(keys.includes(key));
    for (const base of keys) {
      if (key !== base) pairs[key + "-" + base] = { key, base, gained: 0, lost: 0, diffs: [] };
    }
  }
  const later = (r) => r.positive && times.get(r.commit) - r.time >= 86400000;
  for (const project of groups) {
    const eligible = mode === "live" ? project : project.filter((r) => !r.scores.blocked && !r.incomplete);
    const tail = online ? eligible.length % batchSize : 0;
    const rows = eligible.slice(0, eligible.length - tail);
    counts.incompleteTail += tail;
    if (!rows.length) continue;
    counts.projects++;
    counts.changes += rows.length;
    counts.lines += total(rows, (r) => r.scores.lines);
    const cases = rows.filter((r) => r.positive);
    for (const r of cases) assert(times.get(r.commit) > r.time);
    counts.cases += cases.length;
    counts.product += total(cases, (r) => r.product);
    counts.later += total(cases, later);
    const selected = {};
    let size;
    for (const key of keys) {
      const chosen = (online ? live : backlog)(rows, key);
      if (online) assert.equal(chosen.length * batchSize, rows.length);
      size ??= chosen.length;
      assert.equal(chosen.length, size);
      const hits = chosen.filter((r) => r.positive);
      const s = stats[key];
      s.hits += hits.length;
      s.product += total(hits, (r) => r.product);
      s.later += total(hits, later);
      s.lines += total(chosen, (r) => r.scores.lines);
      selected[key] = new Set(hits);
      for (const r of chosen) codes[key].update(r.commit);
    }
    counts.reviews += size;
    if (!cases.length) continue;
    for (const p of Object.values(pairs)) {
      const a = selected[p.key],
        b = selected[p.base];
      const shared = a.intersection(b).size;
      p.gained += a.size - shared;
      p.lost += b.size - shared;
      p.diffs.push([a.size - b.size, cases.length]);
    }
  }
  for (const [key, hash] of Object.entries(codes)) stats[key].selectedSha256 = hash.digest("hex");
  const comparisons = {};
  for (const [key, { key: a, base: b, gained, lost, diffs }] of Object.entries(pairs)) {
    assert.equal(gained - lost, stats[a].hits - stats[b].hits);
    comparisons[key] = { gained, lost, recall: interval(diffs, 4000) };
  }
  return { ...counts, stats, comparisons };
}

// A PR is available once both its Git timestamp and public merge have
// passed. Process the entire first-parent prefix, including blocked PRs.
// Reports already known at that point cannot earn a hit. The decision
// still consumes its slot. The score and selection must be unchanged.
export function availability(groups, times, sample) {
  const source = new URL("../benchmarks/" + sample + "-merge-times.json", import.meta.url);
  const clocks = new Map(Object.entries(JSON.parse(readFileSync(source, "utf8"))));
  const timing = { changes: 0, earlier: 0, later: 0, hour: 0, outOfOrder: 0, known: 0, reports: 0 };
  const adjusted = [];
  for (const project of groups) {
    const repo = project[0].repo;
    const [digest, offsets] = clocks.get(repo);
    assert(clocks.delete(repo));
    assert.equal(offsets.length, project.length);
    let at = 0;
    const hash = createHash("sha256");
    const rows = project.map((r, i) => {
      assert.equal(r.repo, repo);
      hash.update(r.commit + ":" + r.time + "\n");
      const delay = offsets[i];
      assert(Number.isSafeInteger(delay));
      timing.changes++;
      if (delay < 0) timing.earlier++;
      if (delay > 0) timing.later++;
      if (Math.abs(delay) >= 3600) timing.hour++;
      const landed = Math.max(r.time, r.time + delay * 1000);
      if (landed < at) timing.outOfOrder++;
      at = Math.max(at, landed);
      assert(Number.isSafeInteger(at));
      if (r.positive) timing.reports++;
      const known = r.positive && times.get(r.commit) <= at;
      if (known) timing.known++;
      return { ...r, time: at, positive: r.positive && !known, product: r.product && !known };
    });
    assert.equal(hash.digest("hex"), digest);
    adjusted.push(rows);
  }
  assert.equal(clocks.size, 0);
  assert.equal(timing.reports, times.size);
  return { adjusted, timing };
}

export function checkAvailability(groups, times, sample, keys, targets, reference) {
  const { adjusted, timing } = availability(groups, times, sample);
  const result = { timing };
  for (const mode of ["live", "passingLive"]) {
    const checked = arrivalReport(adjusted, times, keys, targets, mode);
    const raw = reference[mode];
    for (const k of keys) assert.equal(checked.stats[k].selectedSha256, raw.stats[k].selectedSha256);
    assert(checked.cases <= raw.cases);
    result[mode] = checked;
  }
  return result;
}

if (import.meta.main) {
  const [dir = "reports/token-defects", sample = "field"] = process.argv.slice(2);
  assert(["priority", "external", "field"].includes(sample));
  const times = firstReport(sample);
  for (const name of [sample, sample + "2026"]) {
    const rows = scored(dir, name);
    const groups = [...Map.groupBy(rows, (r) => r.repo).values()];
    const keys = [
      "tokenEdits",
      "tokenRules",
      "tokenBaseline",
      "tokenRisk",
      "tokenPast",
      "tokenWithoutPatch",
      "tokenEditCount",
      "tokenEditLength",
      "tokenEditTests",
      "rawBpe",
      "bpeCount",
      "lines",
      "blocked",
      "unranked",
    ];
    const output = {};
    for (const mode of ["live", "passing", "passingLive"]) {
      const r = arrivalReport(groups, times, keys, ["tokenEdits", "tokenPast"], mode);
      output[mode] = r;
      console.log(name, mode, r.changes, r.reviews, r.cases, r.stats.tokenEdits.hits);
    }
    if (name === sample) {
      const check = checkAvailability(groups, times, sample, keys, ["tokenEdits", "tokenPast"], output);
      console.log(name, "already reported", check.timing.known, "of", check.timing.reports);
      writeFileSync(join(dir, sample + "-availability.json"), JSON.stringify(check, null, 2) + "\n");
    }
    writeFileSync(join(dir, name + "-arrivals.json"), JSON.stringify(output, null, 2) + "\n");
  }
}
