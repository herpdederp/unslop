import assert from "node:assert/strict";
import test from "node:test";
import { holdout, type Validation } from "../src/audit/holdout.js";
import { iso } from "../src/audit/history.js";
import { outcomeOptions, trackOutcomes } from "../src/audit/outcomes.js";

const day = 86400,
  from = 1_800_000_000,
  split = from + 10 * day,
  through = iso(split + 3 * day);
const sha = (i: number) => i.toString(16).padStart(40, "0");
function landing(i: number, time = from + i) {
  return {
    commit: sha(i),
    committedAt: iso(time),
    work: "tests",
    paths: 1,
    skipped: [] as string[],
    findings: i % 2 ? [{ kind: "matcher-widened", severity: "blocking" }] : [],
  };
}
const window = { from, to: split + 2 * day };
function event(i: number, kind: string, at = from + 1000) {
  return { commit: sha(i), kind, source: "entry-" + i, at: iso(at), confidence: "confirmed" };
}
function run(rows: ReturnType<typeof landing>[], feed: object) {
  return trackOutcomes(
    "",
    "",
    window,
    rows,
    outcomeOptions("1", false, { through, events: [], ...feed }),
    split,
  );
}

test("a confirmed CI failure cannot count as a defect, incident, or defect assessment", () => {
  const rows = [landing(1), landing(2)];
  const events = [
    event(1, "ci-failure"),
    { ...event(1, "ci-failure"), source: "another" },
    event(2, "incident"),
  ];
  const result = run(rows, { events });
  assert.deepEqual(result.records[0]!.observed, ["ci-failure"]);
  assert.equal(result.records[0]!.daysToDefect, undefined);
  assert.equal(result.overall.baseline.counts["ci-failure"], 1);
  for (const name of ["defect", "reported", "incident"])
    assert.equal(result.overall.baseline.counts[name], 1);
  assert.equal(result.overall.assessed, 1);
  assert.equal(result.overall.comparisons.defect![0]!.flagged.positive, 0);
  const labelled = run(rows, { events, noDefect: [{ commit: sha(1), through, source: "checked" }] });
  assert.ok(labelled.overall.complete);
  assert.equal(labelled.overall.comparisons["ci-failure"]![0]!.precision, null);
  assert.equal(
    run(rows, { events: [{ ...event(1, "ci-failure"), confidence: "probable" }] }).overall.baseline.counts[
      "ci-failure"
    ],
    0,
  );
});

test("pre-merge checks match by SHA, preserve missing status and reject duplicates and later results", () => {
  const validation = [
    { commit: sha(2), status: "not-run" },
    { commit: sha(1), status: "passed", at: iso(from) },
  ];
  const rows = [landing(1), landing(2), landing(3)];
  const report = run(rows, { validation });
  assert.deepEqual(
    report.records.map((r) => r.validation),
    ["passed", "not-run", "unknown"],
  );
  assert.deepEqual(report.holdout.train.validation, { passed: 1, failed: 0, "not-run": 1, unknown: 1 });
  assert.throws(() => run(rows, { validation: validation.concat(validation) }), /invalid-pre-merge/);
  assert.throws(
    () => run(rows, { validation: [{ ...validation[1], at: iso(from + 2) }] }),
    /invalid-pre-merge/,
  );
  assert.throws(
    () => run(rows, { validation: [{ ...validation[1], status: "greenish" }] }),
    /invalid-outcome-feed/,
  );
});

test("pre-merge checks reconcile both sources and reject conflicting known results", () => {
  const rows = [
    { ...landing(1), validation: "passed" as const },
    { ...landing(2), validation: "unknown" as const },
    { ...landing(3), validation: "missing" as const },
    { ...landing(4), validation: "missing" as const },
  ];
  const validation = [
    { commit: sha(1), status: "unknown" },
    { commit: sha(2), status: "failed" },
    { commit: sha(3), status: "not-run" },
  ];
  const report = run(rows, { validation });
  assert.deepEqual(
    report.records.map((r) => r.validation),
    ["passed", "failed", "not-run", "not-run"],
  );
  assert.deepEqual(report.holdout.train.validation, { passed: 1, failed: 1, "not-run": 2, unknown: 0 });
  for (const i of [1, 3])
    assert.throws(
      () => run(rows, { validation: [{ commit: sha(i), status: "failed" }] }),
      /conflicting-pre-merge-validation/,
    );
});

test("unavailable CI cannot create adjusted results or hide actual differences in CI", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...landing(i, i < 60 ? from + i : split + i),
    size: { added: 5, deleted: 0, lines: 5, band: "0–10" },
  }));
  const unknown = { validation: rows.map(({ commit }) => ({ commit, status: "unknown" })) };
  for (const feed of [{}, unknown]) {
    const report = run(rows, feed);
    const size = report.overall.sizeBaseline;
    assert.deepEqual(size.byValidation, []);
    const blocked = size.outcomes.defect!.signals.blocked!;
    assert.equal(blocked.sizeAdjusted.status, "adjusted");
    assert.equal(blocked.validationAdjusted, undefined);
    const { sizeOnly, sizeAndValidation } = report.holdout.endpoints.defect!;
    assert.equal(sizeOnly.signals[0]!.status, "estimated");
    assert.equal(sizeAndValidation.brier, null);
    const joint = sizeAndValidation.signals[0]!;
    assert.equal(joint.status, "insufficient");
    assert.equal(joint.gain, null);
    assert.equal(joint.withSignal, null);
    assert.deepEqual(joint.flagged, { total: 30, supported: 0 });
    assert.deepEqual(joint.unflagged, { total: 30, supported: 0 });
  }
  const checked = rows.map((r, i) => ({
    ...r,
    validation: i % 2 ? ("failed" as const) : ("passed" as const),
  }));
  const result = run(checked, unknown);
  assert.deepEqual(result, run(checked, {}));
  const signal = result.overall.sizeBaseline.outcomes.defect!.signals.blocked!;
  assert.equal(signal.validationAdjusted?.status, "incomparable");
  assert.equal(result.holdout.endpoints.defect!.sizeAndValidation.signals[0]!.status, "incomparable");

  // An unmeasured landing belongs in the CI breakdown, but cannot support a size match.
  const extra = { ...landing(120), validation: "passed" as const };
  const partial = run([...rows, extra], {}).overall.sizeBaseline;
  assert.equal(partial.byValidation.find((v) => v.result === "passed")?.total, 1);
  assert.equal(partial.outcomes.defect!.signals.blocked!.validationAdjusted, undefined);
});

test("later holdout excludes overlapping follow-up, empty, partial and immature rows even after an early hit", () => {
  const rows = [
    landing(1, split - day - 1),
    landing(2, split - day),
    landing(3, split - 10),
    landing(4, split),
    landing(5, split + 2 * day),
    landing(6, split + 2 * day + 1),
    { ...landing(7), work: "" },
    { ...landing(8), skipped: ["x.ts"] },
    { ...landing(9), counts: { incomplete: true } },
  ];
  const r = run(rows, {
    events: [
      event(2, "fix", split - 1),
      event(6, "incident", split + 2 * day + 10),
      event(4, "ci-failure", split + 1),
    ],
  });
  assert.equal(r.excluded.partial, 2);
  assert.equal(r.excluded.pending, 1);
  assert.equal(r.holdout.train.total, 1);
  assert.equal(r.holdout.test.total, 2);
  assert.equal(r.holdout.purged, 2);
  const result = r.holdout.endpoints.defect!;
  assert.equal(result.trainPositive, 0);
  assert.equal(result.testPositive, 0);
  assert.equal(r.holdout.endpoints["ci-failure"]!.testPositive, 1);
  assert.equal(result.sizeOnly.signals[0]!.status, "insufficient");
  assert.equal(result.sizeOnly.signals[0]!.gain, null);
});

function sample(i: number, when: number, positive: boolean, validation: Validation = "passed", paths = 1) {
  return {
    time: when,
    signals: i % 2 ? ["check", "check"] : [],
    paths,
    known: true,
    validation,
    observed: positive ? ["defect"] : [],
  };
}
function compare(rows: ReturnType<typeof sample>[]) {
  return holdout(rows, split, day, ["defect"], ["check", "absent"]).endpoints.defect!;
}
const pair = (f: (i: number, when: number) => ReturnType<typeof sample>) =>
  [from, split].flatMap((when) => Array.from({ length: 80 }, (_, i) => f(i, when)));

test("the validation holdout needs evidence in both periods and no-run records count as known", () => {
  for (const missing of [from, split]) {
    const rows = pair((i, t) => sample(i, t, !!(i % 2), t === missing ? "unknown" : "passed"));
    const result = compare(rows);
    assert.equal(result.sizeOnly.signals[0]!.gain, 0.25);
    assert.equal(result.sizeAndValidation.brier, null);
    assert.equal(result.sizeAndValidation.signals[0]!.gain, null);
  }
  const mixed = pair((i, t) => sample(i, t, !!(i % 2), i < 60 ? "not-run" : "unknown"));
  const s = compare(mixed).sizeAndValidation.signals[0]!;
  assert.equal(s.status, "estimated");
  assert.deepEqual(s.flagged, { total: 40, supported: 30 });
  assert.deepEqual(s.unflagged, { total: 40, supported: 30 });
  assert.equal(s.gain, 0.1875);
});

test("a useful signal lowers holdout error and a reversed one hurts on identical later landings", () => {
  for (const reversed of [true, false]) {
    const rows = pair((i, t) => sample(i, t, !!(i % 2) !== (reversed && t === split)));
    const result = compare(rows.reverse());
    assert.equal(result.trainPositive, 40);
    assert.equal(result.testPositive, 40);
    for (const model of [result.sizeOnly, result.sizeAndValidation]) {
      assert.equal(model.brier, 0.25);
      const s = model.signals[0]!;
      assert.equal(s.status, "estimated");
      assert.equal(s.withSignal, reversed ? 1 : 0);
      assert.equal(s.gain, reversed ? -0.75 : 0.25);
      assert.deepEqual(s.flagged, { total: 40, supported: 40 });
      assert.equal(model.signals[1]!.gain, null);
    }
  }
});

test("size and validation baselines remove spurious lift while path-only matching stays a sensitivity check", () => {
  const rows = pair((i, t) => sample(i, t, !!(i % 2), i % 2 ? "failed" : "passed"));
  const result = compare(rows);
  assert.equal(result.sizeOnly.signals[0]!.gain, 0.25);
  assert.equal(result.sizeAndValidation.brier, 0);
  assert.equal(result.sizeAndValidation.signals[0]!.status, "incomparable");
  assert.equal(result.sizeAndValidation.signals[0]!.gain, null);
  assert.equal(result.pathOnlySensitivity[0]!.status, "adjusted");
  const sized = compare(pair((i, t) => sample(i, t, i >= 40, "unknown", i >= 40 ? 30 : 2)));
  assert.equal(sized.sizeOnly.brier, 0);
  assert.equal(sized.sizeOnly.signals[0]!.gain, 0);
  const missing = compare(pair((i, t) => sample(i, t, i >= 40, "passed", t === split ? 4 : 1)));
  assert.equal(missing.sizeOnly.unseen, 80);
  assert.equal(missing.sizeOnly.signals[0]!.gain, null);
  assert.equal(missing.pathOnlySensitivity[0]!.status, "adjusted");
});

test("strict matching reports validation imbalance even if the pooled path comparison has support", () => {
  const rows = Array.from({ length: 100 }, (_, i) => landing(i));
  const result = run(rows, {
    validation: rows.map((r, i) => ({ commit: r.commit, status: i % 2 ? "failed" : "passed" })),
  });
  assert.equal(result.overall.comparisons.defect![0]!.adjusted.status, "incomparable");
  assert.equal(result.holdout.endpoints.defect!.pathOnlySensitivity[0]!.status, "adjusted");
  assert.equal(result.holdout.endpoints.defect!.sizeOnly.brier, null);
});
