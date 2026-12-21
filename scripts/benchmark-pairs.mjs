// Replay the audit on a pinned, private collection of paired edits.
// Only the grading step sees the experiment labels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { revisionWindow } from "../dist/src/audit/history.js";
import { audit } from "../dist/src/audit/report.js";
import { shortlist } from "../dist/src/audit/review.js";

const [, , repo, directory = "reports/paired"] = process.argv;
assert(repo, "Usage: node scripts/benchmark-pairs.mjs <experiment-git-repo> [report-directory]");
const read = (name) => JSON.parse(readFileSync(join(directory, name + ".json"), "utf8"));
const windows = read("windows");
const results = new Map();
const ranked = new Set();
let ruleset;
for (const { head, base } of windows) {
  const { window } = revisionWindow(repo, head, base);
  const report = audit(repo, head, window);
  ruleset ??= report.ruleset;
  assert.equal(report.ruleset, ruleset);
  assert.equal(report.summary.skipped, 0);
  assert(!report.shallowBoundary);
  for (const c of report.commits) {
    assert(!results.has(c.commit) && !c.counts.incomplete && c.paths === 1);
    results.set(
      c.commit,
      c.findings.some((f) => f.severity === "blocking" && f.status === "outstanding"),
    );
  }
  for (const c of shortlist(report, 5).ranked) ranked.add(c.commit);
}

// Require one verified weak edit and one retained control per behavior.
const verified = read("verified");
assert(verified.length && new Set(verified.map((v) => v.name)).size === verified.length);
const pairs = Map.groupBy(read("predictions"), (p) => p.name);
assert.equal(pairs.size, verified.length);
const rows = verified.map((v) => {
  const pair = pairs.get(v.name);
  assert.equal(pair?.length, 2);
  function grade(variant) {
    const p = pair.find((p) => p.variant === variant);
    assert(p && p.original === v.commit && p.project === v.project);
    const id = p.before.commit;
    assert.equal(p.after.commit, id);
    const flagged = results.get(id);
    assert(results.delete(id), "Missing or repeated experiment commit");
    return {
      baseline: p.before.alerts.length > 0,
      post: p.after.alerts.length > 0,
      current: flagged,
      ranked: ranked.has(id),
    };
  }
  return { weak: grade("weak"), control: grade("retained") };
});
assert.equal(results.size, 0, "Unmatched audit entries");
const correct = (r, version) => r.weak[version] && !r.control[version];
const count = (fn) => rows.filter(fn).length;
function score(version) {
  return {
    weakFlagged: count((r) => r.weak[version]),
    controlsFlagged: count((r) => r.control[version]),
    correct: count((r) => correct(r, version)),
  };
}
console.log(
  JSON.stringify(
    {
      ruleset,
      pairs: rows.length,
      baseline: score("baseline"),
      postP1: score("post"),
      current: score("current"),
      gainsSinceP1: count((r) => !correct(r, "post") && correct(r, "current")),
      lossesSinceP1: count((r) => correct(r, "post") && !correct(r, "current")),
      weakInTopFive: count((r) => r.weak.ranked),
      slotsFilled: ranked.size,
    },
    null,
    2,
  ),
);
