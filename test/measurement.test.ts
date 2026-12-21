import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { digest } from "../src/core.js";
import { revisionWindow, type Window } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { reviewScope, weeklyReview, type ReviewScope } from "../src/audit/review.js";
import { compareTrends } from "../src/audit/trends.js";
import { git, temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const previous = [sha(1), sha(2)],
  current = [sha(3), sha(4), sha(5)];
const period = (ids: string[]) => ({
  commits: ids.length,
  cohortDigest: digest([...ids].sort()),
  partial: false,
  gaps: false,
  tests: 2,
  suppressions: { eslint: 1 },
  units: { tests: "net-static-declarations", suppressions: "introduced-directives" },
});
const report = {
  ruleset: digest("r"),
  profileDigest: digest("p"),
  firstParent: true,
  review: { previous: period(previous), current: period(current) },
};
function measure(unit: string, value: number, definition = "v1", basis = "total") {
  return { unit, value, definition, basis };
}
const input = {
  version: 1,
  previous: previous.toReversed(),
  current,
  series: [
    { id: "types", previous: measure("errors", 12), current: measure("errors", 10, "v2") },
    {
      id: "bundle",
      previous: measure("gzip-bytes", 100, "initial"),
      current: measure("gzip-bytes", 104, "all"),
    },
    { id: "suite", previous: measure("static-declarations", 20), current: measure("executed-cases", 200) },
    {
      id: "directives",
      previous: measure("suppression-inventory", 2),
      current: measure("introduced-directives", 3),
    },
    {
      id: "rate",
      previous: measure("edits", 6, "v1", "per-landing"),
      current: measure("edits", 6, "v1", "per-landing"),
    },
    { id: "recounted", previous: measure("errors", 9, "v2"), current: measure("errors", 10, "v2") },
  ],
};
test("changed definitions and units break trends until both periods are recounted consistently", () => {
  const r = compareTrends(report, input);
  assert.ok(r.cohortsMatch);
  assert.deepEqual(
    r.series.map((s) => s.delta),
    [null, null, null, null, -1, 1],
  );
  assert.deepEqual(
    r.series.map((s) => s.direction),
    [null, null, null, null, "falling", "rising"],
  );
  assert.deepEqual(
    r.series.slice(0, 4).map((s) => s.reasons),
    [["definition-changed"], ["definition-changed"], ["unit-changed"], ["unit-changed"]],
  );
  assert.equal(r.auditPeriods[0]!.netStaticDeclarations, 2);
  assert.deepEqual(r.auditPeriods[1]!.introducedDirectives, { eslint: 1 });
  const mixed = compareTrends(report, {
    ...input,
    series: [
      { id: "rate", previous: measure("edits", 6), current: measure("edits", 6, "v1", "per-landing") },
    ],
  });
  assert.deepEqual(mixed.series[0]!.reasons, ["basis-changed"]);
  assert.equal(mixed.series[0]!.delta, null);
});

test("only identical landing sets count, with no trend for empty, partial, missing or duplicate evidence", () => {
  const mismatch = compareTrends(report, { ...input, current: [sha(3), sha(4), sha(9)] });
  assert.equal(mismatch.cohortsMatch, false);
  assert.ok(
    mismatch.series.every((s) => s.delta === null && s.reasons.includes("current-cohort-mismatch")),
  );
  assert.throws(() => compareTrends(report, { ...input, current: [sha(3), sha(3), sha(4)] }));
  assert.throws(
    () => compareTrends(report, { ...input, series: input.series.concat(input.series) }),
    /duplicate-metric/,
  );
  for (const gap of [{ partial: true }, { gaps: true }]) {
    const partial = compareTrends(
      { ...report, review: { ...report.review, previous: { ...report.review.previous, ...gap } } },
      input,
    );
    assert.ok(partial.series.every((s) => s.delta === null));
  }
  const empty = compareTrends(
    { ...report, review: { ...report.review, previous: period([]) } },
    { ...input, previous: [] },
  );
  assert.deepEqual(empty.series[4]!.reasons, ["empty-cohort"]);
  const missing = compareTrends(report, { ...input, series: [{ ...input.series[0], previous: null }] });
  assert.deepEqual(missing.series[0]!.reasons, ["missing-observation"]);
});

test("scoped trends withhold comparisons only for retained incomplete import targets", (t) => {
  const files = (n: number) => ({
    "data.ts": "export const cases = [0," + n + ",3] as const;",
    "README.md": "revision " + n,
  });
  const bill = 'test("total", () => expect(total()).toBe(1));';
  const { repo, base } = reviewRepository(t, [
    // This unchanged binary test cannot be checked for imports of data.ts.
    ["base", { ...files(1), "unreadable.test.ts": "a\0b", "bill.test.ts": bill }],
    ["cleanup", files(2)],
    ["change", { ...files(4), "bill.test.ts": bill.replace("test(", "test.skip(") }],
  ]);
  const after = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const { tip, window } = revisionWindow(repo, "HEAD", after);
  const metrics = {
    version: 1,
    previous: [after],
    current: [tip],
    series: [{ id: "errors", previous: measure("errors", 2), current: measure("errors", 5) }],
  };
  function run(scope: ReviewScope) {
    const scan = (head: string, range: Window) => {
      const result = audit(repo, head, range, [], undefined, { scope });
      if (head === after)
        assert.match(scope!.select(result)[0]!.counts.context.join(" "), /cleanup or migration/);
      return result;
    };
    const full = scan(tip, window);
    const review = weeklyReview(full, repo, window, { top: 10, previousAfter: base, scope }, scan);
    assert.deepEqual(full.commits[0]!.counts.partialImportTargets, ["data.ts"]);
    assert.equal(full.endpoints.incomplete, true);
    const result = compareTrends({ ...full, review }, metrics);
    assert.ok(result.cohortsMatch);
    return { review, trend: result.series[0]! };
  }
  const kept = run(reviewScope([], [], ["*.ts"]));
  assert.ok(kept.review.previous?.partial && kept.review.current.partial);
  assert.match(kept.review.contextual[0]!.notes.join(" "), /test sources were unavailable/);
  assert.deepEqual(kept.trend.reasons, ["previous-incomplete", "current-incomplete"]);
  assert.equal(kept.trend.delta, null);

  const excluded = run(reviewScope([], ["data.ts"]));
  assert.equal(excluded.review.previous?.partial, false);
  assert.equal(excluded.review.current.partial, false);
  assert.equal(excluded.review.ranked[0]!.evidence[0]!.kind, "disabled-test");
  assert.deepEqual(excluded.trend.reasons, []);
  assert.equal(excluded.trend.delta, 3);
});

test("the evaluation CLI returns named trend breaks for a compact report without inspecting source", (t) => {
  const temp = temporary("metrics");
  t.after(() => temp.close());
  const audit = join(temp.path, "audit.json"),
    metrics = join(temp.path, "metrics.json");
  writeFileSync(audit, JSON.stringify({ ...report, summaryOnly: true }));
  writeFileSync(metrics, JSON.stringify(input));
  const r = spawnSync(
    process.execPath,
    ["dist/src/evaluation-cli.js", "trends", "--audit", audit, "--metrics", metrics],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), compareTrends(report, input));
});
