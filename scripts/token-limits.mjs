// Compare fixed amounts of work with the same whole-PR allocation policy
// for every score. The first pass preserves the original order. The second
// uses the existing line-price search to fill as many slots as possible.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allocate } from "../dist/src/defect-model/effort.js";
import { interval } from "../dist/src/defect-model/paired.js";
import { scored, edits, compare, bases } from "./token-edits.mjs";

const methods = [
  "tokenEdits",
  "tokenPast",
  "tokenRules",
  "tokenBaseline",
  "tokenRisk",
  "tokenVolume",
  "tokenControl",
  "tokenCombined",
  "rawBpe",
  "bpeCount",
  "bpeChars",
  "lines",
  "tokenContext",
  "tokenWithoutPatch",
  ...edits.slice(1),
];
const targets = ["tokenEdits", "tokenPast"];
const lines = (r) => r.scores.lines;
function choose(sorted, key, policy) {
  if (
    policy === "slots" ||
    policy === "blocked" ||
    policy === "calibrated" ||
    policy === "growth" ||
    policy === "weakened"
  ) {
    const flagged = policy === "slots" ? null : sorted.filter((r) => r.scores[policy]);
    const slots = flagged?.length ?? Math.ceil(sorted.length / 10);
    const chosen = key === policy ? flagged : sorted.slice(0, slots);
    return { slots, chosen, used: chosen.reduce((s, r) => s + lines(r), 0), available: null, skipped: 0 };
  }
  return allocate(sorted, policy === "balanced" ? 10 : policy, policy === "balanced" ? key : undefined);
}
export function budgets(rows, trace) {
  const matched = new Set(trace.matches.map((v) => v.commit));
  const repairs = new Set(trace.repairs.map((v) => v.commit));
  const outcomes = (group) => ({
    product: group.filter((r) => r.product).length,
    linked: group.filter((r) => matched.has(r.commit)).length,
    repair: group.filter((r) => repairs.has(r.commit)).length,
  });
  const policies = ["slots", 10, 25, 50, "balanced", "blocked", "calibrated", "growth", "weakened"];
  const projects = [];
  for (const [repo, group] of Map.groupBy(rows, (r) => r.repo)) {
    const cases = group.filter((r) => r.positive);
    for (const r of group)
      for (const k of methods) assert(Number.isFinite(r.scores[k]), "Missing score " + k);
    const ranked = new Map(
      methods.map((key) => [
        key,
        group.toSorted((a, b) => b.scores[key] - a.scores[key] || (a.commit < b.commit ? -1 : 1)),
      ]),
    );
    const plans = {};
    for (const policy of policies) {
      const compareFlag = ["blocked", "calibrated", "growth", "weakened"].includes(policy);
      const keys = compareFlag ? [...targets, policy] : methods;
      const results = {};
      let capacity, available;
      for (const key of keys) {
        const a = choose(ranked.get(key) ?? group, key, policy);
        assert(a.chosen.length <= a.slots);
        if (a.available !== null) assert(a.used <= a.available);
        if (capacity !== undefined) {
          assert.equal(capacity, a.slots);
          assert.equal(available, a.available);
        }
        capacity = a.slots;
        available = a.available;
        const selected = new Set(a.chosen.filter((r) => r.positive).map((r) => r.commit));
        results[key] = {
          hits: selected.size,
          ...outcomes(a.chosen),
          opened: a.chosen.length,
          lines: a.used,
          skipped: a.skipped,
          selected,
        };
      }
      if (policy === "balanced") assert.equal(new Set(Object.values(results).map((r) => r.opened)).size, 1);
      const contrasts = {};
      for (const key of targets) {
        const target = results[key];
        for (const [base, r] of Object.entries(results)) {
          if (base === key) continue;
          const gained = target.selected.difference(r.selected).size;
          const lost = r.selected.difference(target.selected).size;
          assert.equal(gained - lost, target.hits - r.hits);
          contrasts[key + "-" + base] = { key, base, gained, lost };
        }
      }
      for (const r of Object.values(results)) delete r.selected;
      plans[policy] = { capacity, available, results, contrasts };
    }
    projects.push({ repo, total: group.length, cases: cases.length, ...outcomes(group), plans });
  }
  const report = {};
  const count = projects.reduce((s, r) => s + r.cases, 0);
  for (const policy of policies) {
    const plan = projects.map((p) => p.plans[policy]);
    const sum = (fn) => plan.reduce((s, p) => s + fn(p), 0);
    const stats = {},
      comparisons = {};
    for (const k of Object.keys(plan[0].results)) {
      stats[k] = Object.fromEntries(
        Object.keys(plan[0].results[k]).map((f) => [f, sum((p) => p.results[k][f])]),
      );
    }
    for (const [k, { key, base }] of Object.entries(plan[0].contrasts)) {
      const gained = sum((p) => p.contrasts[k].gained),
        lost = sum((p) => p.contrasts[k].lost);
      const recall = projects.flatMap(({ cases, plans }) =>
        cases ? [[plans[policy].results[key].hits - plans[policy].results[base].hits, cases]] : [],
      );
      const extra = {};
      if (["slots", "balanced"].includes(policy)) {
        for (const label of ["product", "linked", "repair"]) {
          const pairs = projects.flatMap((p) =>
            p[label]
              ? [[p.plans[policy].results[key][label] - p.plans[policy].results[base][label], p[label]]]
              : [],
          );
          extra[label] = interval(pairs, 4000);
        }
      }
      // Relative line savings use the comparator's total. Keep projects
      // without cases in this denominator. Omit no-spend comparisons.
      const savings = plan.map((p) => [
        p.results[base].lines - p.results[key].lines,
        p.results[base].lines,
      ]);
      comparisons[k] = {
        key,
        base,
        gained,
        lost,
        recall: interval(recall, 4000),
        ...extra,
        fewerLines: interval(
          savings.map(([d]) => [d, 1]),
          4000,
        ),
        savings: savings.every(([, v]) => v > 0) ? interval(savings, 4000) : null,
      };
    }
    report[policy] = {
      cases: count,
      ...outcomes(rows),
      slots: sum((p) => p.capacity),
      available: plan[0].available === null ? null : sum((p) => p.available),
      stats,
      comparisons,
    };
  }
  return { report, projects };
}

function followups(rows, trace) {
  const result = {};
  for (const [name, events] of [
    ["linked", trace.matches],
    ["repair", trace.repairs],
  ]) {
    const positive = new Set(events.map((e) => e.commit)),
      exposed = new Set(trace.exposed);
    const sample = rows.map((r) => ({
      ...r,
      positive: positive.has(r.commit),
      product: positive.has(r.commit) && r.product,
    }));
    const subset = sample.filter((r) => exposed.has(r.commit));
    assert.equal(sample.filter((r) => r.positive).length, subset.filter((r) => r.positive).length);
    for (const key of targets) {
      const controls = bases[key].filter((k) => !k.startsWith("tokenEdit") || k === "tokenEditCount");
      result[name + "-" + key] = {
        full: compare(sample, key, controls),
        source: compare(subset, key, controls),
      };
    }
  }
  return result;
}
if (import.meta.main) {
  const [dir = "reports/token-defects", sample = "field"] = process.argv.slice(2);
  assert(["priority", "external", "field"].includes(sample));
  const trace = JSON.parse(readFileSync(join(dir, sample + "-trace.json")));
  for (const name of [sample, sample + "2026"]) {
    const rows = scored(dir, name);
    const { report, projects } = budgets(rows, trace);
    const details = followups(rows, trace);
    const slots = JSON.parse(readFileSync(join(dir, name + "-edits-summary.json"))).slots;
    const original = JSON.parse(readFileSync(join(dir, name + "-summary.json")));
    for (const flag of ["blocked", "calibrated", "growth", "weakened"]) {
      const actual = report[flag].stats[flag],
        ref = original.overall.methods[flag].budgets[flag];
      assert.deepEqual([actual.opened, actual.hits, actual.lines], [ref.n, ref.hits, ref.lines]);
    }
    for (const [label, source] of [
      ["10", "effort"],
      ["25", "effort"],
      ["50", "effort"],
      ["balanced", "balanced"],
    ]) {
      const prev = original[source][label === "balanced" ? "10" : label];
      for (const k of ["tokenRules", "tokenBaseline", "tokenRisk", "tokenContext"]) {
        const actual = report[label].stats[k],
          ref = prev.methods[k];
        assert.deepEqual([actual.opened, actual.hits, actual.lines], [ref.n, ref.hits, ref.used]);
      }
    }
    for (const key of Object.keys(slots.methods)) {
      const ref = report.slots.stats[key === "tokenStatic" ? "tokenRisk" : key];
      assert.equal(ref.hits, slots.methods[key].hits);
      assert.equal(ref.lines, slots.methods[key].lines);
    }
    const save = (k, v) => writeFileSync(join(dir, name + "-" + k + ".json"), JSON.stringify(v) + "\n");
    save("limits", { report, details });
    save("limits-projects", projects);
    console.log(
      name,
      rows.length,
      slots.cases,
      "slots",
      report.slots.slots,
      "dual limit",
      report[10].available,
    );
  }
}
