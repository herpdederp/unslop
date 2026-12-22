// Compare review lists under the same policy for every score. Selection
// sees only the PR ID, score and changed lines. Outcomes are joined next.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { balanceQueue } from "../dist/src/defect-model/budget.js";
import { order } from "../dist/src/priority/queue.js";
import { selectEditReviews } from "../dist/src/edit-api.js";
import { interval } from "../dist/src/defect-model/paired.js";

const sum = (list, fn) => list.reduce((total, r) => total + Number(fn(r)), 0);

// Hold a detector's actual number of flags and their total size fixed.
// Use integer caps directly to avoid a one-PR error from rounding a rate.
function atDetectorBudget(candidates, detected) {
  const slots = detected.length,
    lines = sum(detected, (r) => r.scores.lines);
  assert.equal(new Set(candidates.map((r) => r.commit)).size, candidates.length);
  assert(candidates.every((r) => Number.isFinite(r.score)));
  const { chosen, used } = balanceQueue(
    order(candidates),
    slots,
    lines,
    (r) => r.lines,
    (r) => r.score,
  );
  assert.equal(chosen.length, slots);
  return { rows: chosen, opened: slots, changedLines: used, limits: { slots, lines } };
}

export function compareQueues(groups, methods, targets, { percent = 10, linePercent = 10, flag } = {}) {
  if (flag !== undefined) assert(methods.includes(flag));
  assert.equal(new Set(methods).size, methods.length);
  assert.equal(new Set(targets).size, targets.length);
  assert(methods.length && targets.length && targets.every((k) => methods.includes(k)));
  const projects = [];
  const hashes = Object.fromEntries(methods.map((k) => [k, createHash("sha256")]));
  const pairs = targets.flatMap((k) => methods.filter((b) => k !== b).map((b) => [k, b]));
  for (const rows of groups) {
    if (!rows.length) continue;
    const repo = rows[0].repo;
    assert(typeof repo === "string" && repo.length > 0);
    assert(
      rows.every(
        (r) =>
          r.repo === repo &&
          typeof r.positive === "boolean" &&
          typeof r.product === "boolean" &&
          (!r.product || r.positive),
      ),
    );
    const stats = {},
      found = {},
      diff = {};
    const detected =
      flag === undefined
        ? null
        : rows.filter((r) => {
            const value = r.scores[flag];
            assert(value === 0 || value === 1);
            return value === 1;
          });
    let slots, budget, opened;
    for (const method of methods) {
      const candidates = rows.map((r) => ({
        commit: r.commit,
        score: r.scores[method],
        lines: r.scores.lines,
      }));
      const plan =
        detected === null
          ? selectEditReviews(candidates, { percent, linePercent })
          : atDetectorBudget(candidates, detected);
      slots ??= plan.limits.slots;
      budget ??= plan.limits.lines;
      opened ??= plan.opened;
      assert.equal(plan.limits.slots, slots);
      assert.equal(plan.limits.lines, budget);
      assert.equal(plan.opened, opened);
      assert(plan.changedLines <= budget && opened <= slots);
      const choices = new Set(plan.rows.map((r) => r.commit));
      const selected = rows.filter((r) => choices.has(r.commit));
      assert.equal(opened, selected.length);
      if (method === flag)
        assert.deepEqual(
          selected.map((r) => r.commit),
          detected.map((r) => r.commit),
        );
      assert.equal(
        plan.changedLines,
        sum(selected, (r) => r.scores.lines),
      );
      for (const row of selected) hashes[method].update(row.commit);
      const cases = selected.filter((r) => r.positive);
      found[method] = new Set(cases.map((r) => r.commit));
      stats[method] = {
        hits: cases.length,
        product: sum(cases, (r) => r.product),
        lines: plan.changedLines,
      };
    }
    for (const [key, base] of pairs) {
      const a = found[key],
        b = found[base],
        shared = a.intersection(b).size;
      diff[key + "-" + base] = [a.size - shared, b.size - shared];
    }
    const cases = sum(rows, (r) => r.positive);
    projects.push({
      repo,
      changes: rows.length,
      cases,
      product: sum(rows, (r) => r.product),
      lines: sum(rows, (r) => r.scores.lines),
      slots,
      budget,
      opened,
      expected: (cases * opened) / rows.length,
      stats,
      diff,
    });
  }
  assert.equal(new Set(projects.map((q) => q.repo)).size, projects.length);
  const totals = {};
  for (const k of ["changes", "cases", "product", "lines", "slots", "budget", "opened", "expected"])
    totals[k] = sum(projects, (r) => r[k]);
  const stats = {};
  for (const k of methods) {
    const numbers = {};
    for (const m of ["hits", "product", "lines"]) numbers[m] = sum(projects, (r) => r.stats[k][m]);
    stats[k] = { ...numbers, selectedSha256: hashes[k].digest("hex") };
  }
  const comparisons = {};
  const withCases = projects.filter((r) => r.cases);
  for (const [key, base] of pairs) {
    const name = key + "-" + base;
    const gained = sum(withCases, (r) => r.diff[name][0]);
    const lost = sum(withCases, (r) => r.diff[name][1]);
    assert.equal(gained - lost, stats[key].hits - stats[base].hits);
    const buckets = withCases.map((q) => [q.stats[key].hits - q.stats[base].hits, q.cases]);
    const wins = sum(buckets, (r) => r[0] > 0),
      losses = sum(buckets, (r) => r[0] < 0);
    const recall = interval(buckets);
    const others =
      buckets.length < 2 ? [] : buckets.map(([d, n]) => (gained - lost - d) / (totals.cases - n));
    comparisons[name] = {
      gained,
      lost,
      recall,
      wins,
      losses,
      ties: buckets.length - wins - losses,
      leaveOneOut: others.length ? [Math.min(...others), Math.max(...others)] : null,
    };
  }
  const limits = flag === undefined ? { percent, linePercent } : { flag };
  const summary = { repositories: projects.length, ...limits, ...totals, stats, comparisons };
  return { summary, projects };
}
