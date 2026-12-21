import assert from "node:assert/strict";
import test from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { iso, revisionWindow } from "../src/audit/history.js";
import { outcomeOptions } from "../src/audit/outcomes.js";
import { audit } from "../src/audit/report.js";
import { changeSizes, sizeBand, sizeBaseline } from "../src/audit/size.js";
import { git } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const split = 1800000000;
const day = 86400;
const size = (lines: number) => ({ added: lines, deleted: 0, lines, band: sizeBand(lines) });
const row = (time: number, marked: boolean, positive: boolean, lines = 3) => ({
  time,
  signals: marked ? ["test"] : [],
  observed: positive ? ["issue"] : [],
  size: size(lines),
});
const metrics = ["test", "absent"],
  outcomes = ["issue"];
function cohort(time: number, reverse = false) {
  return Array.from({ length: 40 }, (_, i) => row(time, i % 2 === 0, (i % 2 === 0) !== reverse));
}

test("a true extra signal improves held-out Brier score and a reversed signal makes it worse", () => {
  const training = cohort(split - day - 1);
  const overlap = cohort(split - day, true);
  const run = (reverse: boolean) =>
    sizeBaseline([...training, ...overlap, ...cohort(split, reverse)], metrics, outcomes, split, 1);
  const good = run(false);
  assert.equal(good.training, 40);
  assert.equal(good.heldOut, 40);
  assert.equal(good.embargoed, 40);
  const result = good.outcomes.issue!;
  assert.equal(result.sizeBrier, 0.25);
  assert.equal(result.signals.test!.brier, 0);
  assert.equal(result.signals.test!.lift, 0.25);
  assert.equal(result.signals.test!.supported, 40);
  assert.equal(result.signals.absent!.lift, null);
  assert.equal(run(true).outcomes.issue!.signals.test!.lift, -0.75);
  const few = sizeBaseline([...training, ...cohort(split).slice(0, 10)], metrics, outcomes, split, 1);
  assert.equal(few.outcomes.issue!.sizeBrier, null);
  assert.equal(few.outcomes.issue!.signals.test!.lift, null);
  const none = sizeBaseline([{ ...training[0]!, size: undefined }], metrics, outcomes, split, 1);
  assert.equal(none.unmeasured, 1);
  assert.equal(none.measured, 0);
  assert.equal(none.outcomes.issue!.signals.test!.sizeAdjusted.status, "insufficient");
});

test("matching by size removes an association caused by size alone", () => {
  const group = (time: number, flag: boolean, n: number, hits: number, lines: number) =>
    Array.from({ length: n }, (_, i) => row(time, flag, i < hits, lines));
  const window = (time: number) => [
    ...group(time, true, 80, 32, 300),
    ...group(time, false, 20, 8, 300),
    ...group(time, true, 20, 2, 3),
    ...group(time, false, 80, 8, 3),
  ];
  const samples = [...window(split - day - 1), ...window(split)];
  const summary = sizeBaseline(samples, metrics, outcomes, split, 1);
  assert.deepEqual(
    summary.bands.map((b) => [b.band, b.total, b.counts.issue]),
    [
      ["0–10", 200, 20],
      ["201–1000", 200, 80],
    ],
  );
  const sizeOnly = summary.outcomes.issue!.signals.test!;
  assert.equal(sizeOnly.lift, 0);
  assert.equal(sizeOnly.sizeAdjusted.relativeRisk, 1);
  assert.equal(sizeOnly.validationAdjusted, undefined);
  // Same size for everybody, but the same imbalance in validation failures.
  const withChecks = sizeBaseline(
    samples.map((r) => ({
      ...r,
      size: size(5),
      validation: r.size.lines === 300 ? ("failed" as const) : ("passed" as const),
    })),
    metrics,
    outcomes,
    split,
    1,
  );
  const adjusted = withChecks.outcomes.issue!.signals.test!;
  assert.equal(adjusted.sizeAdjusted.relativeRisk, 2.125);
  assert.equal(adjusted.validationAdjusted?.relativeRisk, 1);
  assert.equal(adjusted.validationAdjusted?.delta, 0);
});

test("actual line churn, validation-only records and factory attribution stay independent", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["root", { "a.ts": "old\nsecond\n", "delete.txt": "remove\n" }],
    ["edit", { "a.ts": "new\nsecond\nthird\n", "delete.txt": null }],
    ["add", { "new.ts": "first\nsecond\n" }],
    ["untouched", {}],
    ["binary", { "binary.dat": "a\0b" }],
    ["last", { "new.ts": "first\n" }],
  ]);
  const ids = git(repo, ["rev-list", "--reverse", "HEAD"]).toString().trim().split("\n");
  const stats = changeSizes(repo, ids);
  assert.deepEqual(stats.get(base), size(3));
  assert.deepEqual(stats.get(ids[1]!), { ...size(4), added: 2, deleted: 2 });
  assert.deepEqual(stats.get(ids[2]!), size(2));
  assert.deepEqual(stats.get(ids[3]!), size(0));
  assert.equal(stats.has(ids[4]!), false);
  assert.deepEqual(stats.get(ids[5]!), { ...size(1), added: 0, deleted: 1 });
  assert.deepEqual(
    changeSizes(repo, [ids[1]!, ids[5]!]),
    new Map([
      [ids[1]!, stats.get(ids[1]!)],
      [ids[5]!, stats.get(ids[5]!)],
    ]),
  );
  const ci = [
    { commit: ids[1], validation: "passed" },
    { commit: ids[2], validation: "failed", factory: "build" },
    { commit: ids[3], factory: "other" },
    { commit: ids[4], validation: "passed" },
    { commit: ids[5], validation: "missing" },
  ];
  const attribution = parseAttribution({}, { ci });
  const outcomes = outcomeOptions("1", false, { through: iso(split + 2 * day), events: [] });
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window, [], { attribution, outcomes });
  assert.deepEqual(
    report.commits.map((c) => [c.factory?.id, c.validation]),
    [
      [null, "passed"],
      ["build", "failed"],
      ["other", "unknown"],
      [null, "passed"],
      [null, "missing"],
    ],
  );
  assert.equal(report.factories!.monitor.baseline.counts["validation:passed"], 1);
  assert.equal(report.outcomes!.overall.sizeBaseline.measured, 3);
  assert.equal(report.outcomes!.overall.sizeBaseline.byValidation.length, 3);
  assert.equal(
    report.outcomes!.groups.find((g) => g.id === "build")?.sizeBaseline.byValidation[0]?.result,
    "failed",
  );
  assert.equal(report.outcomes!.records[0]!.size?.lines, 4);
  assert.equal(report.outcomes!.records[1]!.validation, "failed");
  assert.equal(report.summary.blocking.introduced, 0);
  assert.throws(() => parseAttribution({}, { ci: [...ci, ci[0]] }), /duplicate-attribution/);
  for (const bad of ["ok", false, null, ""])
    assert.throws(() => parseAttribution({ ci: [{ commit: ids[1], validation: bad }] }));
});
