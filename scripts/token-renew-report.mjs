// The predeclared, project-paired backlog decision is separate from all
// diagnostic reports. No tuning or fitting is done on these projects.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { interval } from "../dist/src/defect-model/paired.js";
import { rank } from "../dist/src/defect-model/metrics.js";
import { boundary } from "./token-data.mjs";
import { checkLocks, frozen, readProject, sha256 } from "./token-renew.mjs";
import { compareQueues } from "./token-compare.mjs";
import { arrivalReport, checkAvailability, firstReport } from "./token-arrivals.mjs";
import { matched, referenceChecks } from "./token-matched.mjs";

export const gates = [
  ["tokenRules", "tokenBaseline"],
  ["changeSizeWords", "changeSizeLength"],
  ["changeWords", "changeLength"],
  ["changeRepeatWords", "changeRepeatLength", "changeTestWords"],
  ["changeAny", "changeNoRegion"],
];
const featured = "tokenChanges";
export const focus = [featured, "bpeHistory"];
export const compact = [
  featured,
  "tokenRules",
  "tokenBaseline",
  "tokenEdits",
  "changeWords",
  "changeLength",
  "changeSizeWords",
  "changeSizeLength",
  "changeTestWords",
  "tokenRisk",
  "tokenCombined",
  "tokenContext",
  "tokenPast",
  "tokenWithoutPatch",
  "bpeHistory",
  "frequencyHistory",
  "rawBpe",
  "bpeCount",
  "lines",
];
export const methods = [
  ...compact,
  ...gates.flat().filter((k) => !compact.includes(k)),
  "changeFresh",
  "changeCodeOnly",
  "tokenEditCount",
  "tokenEditLength",
  "tokenEditTests",
  "tokenEditOnly",
  "tokenCode",
  "tokenLexical",
  "tokenVolume",
  "tokenSize",
  "tokenControl",
  "tokenWithoutHistoryCode",
  "tokenWithSizes",
  "bpePresence",
  "bpeTfIdf",
  "syntaxPresence",
  "bpeMeta",
  "tfidfHistory",
  "frequencyTfIdf",
  "syntaxHistory",
  "pairHistory",
  "bpeChars",
  "areaTokens",
  "areaCharacters",
  "patterns",
  "blocked",
  "calibrated",
  "growth",
  "weakened",
  "unranked",
];
export function decide(summary) {
  let open = true;
  return gates.map((bases, i) => {
    const lower = bases.map((k) => summary.comparisons[featured + "-" + k].recall.low);
    const positive = lower.every((n) => n !== null && n > 0);
    const decision = !open ? "descriptive" : positive ? "pass" : "failed";
    open &&= positive;
    return { step: i + 1, bases, lower, decision };
  });
}
const sum = (rows, f) => rows.reduce((n, r) => n + Number(f(r)), 0);

export function fromDisk(dir) {
  const pins = checkLocks(),
    n = frozen("renew-outcomes").counts;
  const selected = frozen("renew-lock").projects;
  const times = firstReport("renew");
  const seen = new Set();
  let cases = 0,
    product = 0;
  const groups = pins.map((pin) => {
    const rows = readProject(dir, pin);
    assert.equal(rows.length, selected[pin.repo].eligible);
    for (const [i, r] of rows.entries()) {
      assert.equal(r.repo, pin.repo);
      assert.equal(r.depth, Math.min(i, 128));
      assert.match(r.commit, /^[0-9a-f]{40}$/);
      assert(!seen.has(r.commit));
      seen.add(r.commit);
      assert.equal(times.has(r.commit), r.positive);
      assert(!r.product || r.positive);
      if (r.positive) cases++;
      if (r.product) product++;
    }
    return rows;
  });
  assert.equal(cases, n.cases);
  assert.equal(product, n.product);
  assert.equal(times.size, cases);
  assert.equal(seen.size, n.eligible);
  return { groups, times };
}
export function primary(groups) {
  // Include the two BPE comparisons against their own count controls.
  // These intervals are descriptive and are absent from the decision steps.
  const report = compareQueues(groups, methods, [...focus, "rawBpe", "tfidfHistory"]);
  const coverage = {};
  const rows = groups.flat();
  for (const k of [
    "supported",
    "clipped",
    "regionClipped",
    "historyClipped",
    "windowClipped",
    "duplicate",
    "incomplete",
    "regionHits",
    "actionHits",
    "windows",
    "covered",
  ]) {
    const subset = rows.filter((r) => r[k]);
    coverage[k] = { changes: subset.length, cases: sum(subset, (r) => r.positive) };
  }
  return { ...report.summary, coverage, decision: decide(report.summary), projects: report.projects };
}

export function positions(groups, keys = compact) {
  // Case-weighted AP and ROC area within projects. The latter excludes
  // projects with no negatives. Rank percentile breaks ties by Git ID.
  const table = groups
    .filter((rows) => rows.some((r) => r.positive))
    .map((rows) => {
      const n = sum(rows, (r) => r.positive);
      const measures = {};
      for (const k of keys) {
        const { ap, auc } = rank(rows, k);
        const ordered = rows.toSorted(
          (a, b) => b.scores[k] - a.scores[k] || (a.commit < b.commit ? -1 : 1),
        );
        const position = ordered.reduce((s, r, i) => s + (r.positive ? i + 1 : 0), 0) / (rows.length * n);
        measures[k] = { ap, auc, position };
      }
      return { n, measures };
    });
  const result = {};
  for (const stat of ["ap", "auc", "position"]) {
    const eligible = table.filter((t) => t.measures[featured][stat] !== null);
    const denominator = sum(eligible, (t) => t.n);
    const values = {},
      contrasts = {};
    for (const k of keys) {
      values[k] = denominator ? sum(eligible, (t) => t.measures[k][stat] * t.n) / denominator : null;
      for (const target of focus)
        if (k !== target)
          contrasts[target + "-" + k] = interval(
            eligible.map((t) => [(t.measures[target][stat] - t.measures[k][stat]) * t.n, t.n]),
          );
    }
    result[stat] = { cases: denominator, values, contrasts };
  }
  return result;
}

export function sensitivities(groups, frame) {
  const compare = (panels, opts, keys = compact, targets = focus) =>
    compareQueues(panels, keys, targets, opts).summary;
  const split = (group) => groups.filter((g) => frame[g[0].repo].group === group);
  const subset = (f) => groups.map((g) => g.filter(f)).filter((g) => g.length);
  const other = split("older"),
    recent = split("newer");
  assert.equal(other.length + recent.length, groups.length);
  const early = [
    featured,
    "tokenRulesEarly",
    "tokenBaselineEarly",
    "tokenRiskEarly",
    "tokenContextEarly",
    "tokenCombinedEarly",
    "tokenPastEarly",
    "changeWords",
    "changeLength",
    "changeSizeWords",
    "changeSizeLength",
    "changeTestWords",
    "tokenEdits",
  ];
  return {
    older: compare(other),
    newer: compare(recent),
    slots: compare(groups, { linePercent: 100 }),
    five: compare(groups, { percent: 5, linePercent: 5 }),
    twenty: compare(groups, { percent: 20, linePercent: 20 }),
    product: compare(groups.map((g) => g.map((r) => ({ ...r, positive: r.product })))),
    source: compare(subset((r) => r.supported)),
    complete: compare(subset((r) => !r.incomplete && !r.duplicate)),
    after2025: compare(
      subset((r) => r.time >= boundary),
      undefined,
      early,
      [featured],
    ),
    positions: positions(groups),
  };
}
export function flags(groups) {
  const result = {};
  for (const flag of ["blocked", "calibrated", "weakened", "growth"]) {
    const keys = [flag, ...compact, "bpeChars", "tfidfHistory", "frequencyTfIdf"];
    const targets = [...focus, "rawBpe", "tfidfHistory"];
    const { summary, projects } = compareQueues(groups, keys, targets, { flag });
    assert.equal(summary.opened, summary.slots);
    assert.equal(summary.stats[flag].lines, summary.budget);
    const active = projects.filter((p) => p.slots > 0);
    result[flag] = {
      ...summary,
      flaggingProjects: active.length,
      reachableCases: sum(active, (p) => p.cases),
    };
  }
  return result;
}
export function arrivalChecks(groups, times, sample) {
  const keys = [...compact, "blocked", "unranked"];
  const results = {};
  for (const mode of ["live", "passing", "passingLive"])
    results[mode] = arrivalReport(groups, times, keys, focus, mode);
  const checked = checkAvailability(groups, times, sample, keys, focus, results);
  return { ...results, checked };
}
export function matching(groups, sample) {
  const rows = groups.flat();
  const run = (exact, product = false) => matched(rows, exact, product, compact, focus);
  return {
    exact: run(true),
    recent: run(false),
    product: run(false, true),
    references: referenceChecks(sample, rows, compact, focus),
  };
}
if (import.meta.main) {
  const [dir = "reports/token-defects", ...parts] = process.argv.slice(2);
  const { groups, times } = fromDisk(dir);
  const tasks = {
    primary: () => primary(groups),
    flags: () => flags(groups),
    checks: () => sensitivities(groups, frozen("renew-frame").projects),
    arrivals: () => arrivalChecks(groups, times, "renew"),
    matched: () => matching(groups, "renew"),
  };
  for (const task of parts.length ? parts : Object.keys(tasks)) {
    assert(Object.hasOwn(tasks, task), "Unknown comparison");
    const data = tasks[task]();
    const text = JSON.stringify(data) + "\n";
    writeFileSync(join(dir, "renew-" + task + ".json"), text);
    console.log(task, sha256(text));
    if (task === "primary") {
      console.log(data.changes, data.cases, data.opened);
      for (const k of methods) console.log(k, data.stats[k].hits, data.stats[k].lines);
      console.log(data.decision);
    }
  }
}
