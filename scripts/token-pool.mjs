// Descriptive synthesis. Keep the original queue within each project and
// study, then cluster paired outcomes from a shared project together.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { compare } from "../dist/src/defect-model/paired.js";

const directory = process.argv[2] ?? "reports/token-defects";
const panels = ["replication", "overflow", "triples"];
const names = [
  "intent",
  "intentChars",
  "intentCount",
  "combined",
  "combinedChars",
  "detectors",
  "baseline",
  "patterns",
  "areaTokens",
  "areaCharacters",
];
const observed = new Set(),
  projects = new Set(),
  cases = [];
const totals = Object.fromEntries(names.map((k) => [k, { n: 0, hits: 0, product: 0, lines: 0 }]));
for (const part of panels) {
  const folds = JSON.parse(gunzipSync(readFileSync(join(directory, part + ".json.gz"))));
  const rows = folds.flatMap((f) => f.rows);
  const summary = JSON.parse(readFileSync(join(directory, part + "-summary.json")));
  for (const row of rows) {
    assert(!observed.has(row.commit));
    observed.add(row.commit);
    projects.add(row.repo);
  }
  const queues = Map.groupBy(rows, (r) => r.repo);
  for (const k of names) {
    const m = totals[k],
      before = { ...m };
    for (const group of queues.values()) {
      const sorted = group.toSorted((x, y) => y.scores[k] - x.scores[k] || (x.commit < y.commit ? -1 : 1));
      for (const r of sorted.slice(0, Math.ceil(group.length / 10))) {
        m.n++;
        m.lines += r.scores.lines;
        m.hits += Number(r.positive);
        m.product += Number(r.product);
        if (r.positive) (r.inQueue ??= new Set()).add(k);
      }
    }
    const expected = summary.overall.methods[k].budgets[10];
    for (const field of ["hits", "n", "lines"]) assert.equal(m[field] - before[field], expected[field]);
    assert.equal(m.product - before.product, summary.subsets.product.methods[k].budgets[10].hits);
  }
  for (const r of rows)
    if (r.positive) cases.push({ repo: r.repo, time: r.time, inQueue: r.inQueue ?? new Set() });
}
const contrasts = [];
for (const [method, controls] of [
  ["intent", ["intentChars", "intentCount", "detectors", "baseline"]],
  ["combined", ["combinedChars", "intent"]],
  ["patterns", ["areaTokens", "areaCharacters", "detectors"]],
]) {
  for (const base of controls) {
    const rows = cases.map(({ repo, time, inQueue }) => ({
      repo,
      time,
      first: inQueue.has(method),
      second: inQueue.has(base),
    }));
    const weeks = compare(rows, method, base),
      repositories = compare(
        rows.map((r) => ({ ...r, time: 0 })),
        method,
        base,
      );
    contrasts.push({ weeks, repositories });
  }
}
const result = {
  studies: panels,
  projects: projects.size,
  total: observed.size,
  cases: cases.length,
  totals,
  contrasts,
};
writeFileSync(join(directory, "pooled-summary.json"), JSON.stringify(result, null, 2) + "\n");
console.log(result.total, "changes,", result.cases, "cases,", result.projects, "projects", totals);
