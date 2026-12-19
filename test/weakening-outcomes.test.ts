import assert from "node:assert/strict";
import test from "node:test";
import { weakeningKinds } from "../src/audit/calibration.js";
import { iso } from "../src/audit/history.js";
import { outcomeOptions, trackOutcomes } from "../src/audit/outcomes.js";
import { blockingGroup, compareWeakening } from "../src/audit/weakening.js";

const weak = { kind: "assertion-removed", severity: "blocking" };
const other = { kind: "suppression", severity: "blocking" };
const info = { kind: "matcher-widened", severity: "info" };

test("only an individual blocking weakening outranks the other blockers", () => {
  assert.equal(blockingGroup([]), "noBlocking");
  assert.equal(blockingGroup([info]), "noBlocking");
  assert.equal(blockingGroup([other, info]), "otherBlocking");
  for (const kind of weakeningKinds) {
    assert.equal(blockingGroup([other, { ...weak, kind }]), "weakening");
    assert.equal(blockingGroup([{ ...weak, kind }, other]), "weakening");
  }
});

test("every mature landing belongs to one group for each outcome, overall and by publisher", () => {
  const from = 1800000000,
    day = 86400;
  const landing = (n: number, findings: (typeof weak)[], id = "first") => ({
    commit: n.toString(16).padStart(40, "0"),
    committedAt: iso(from + n),
    factory: { id, source: "github-author" as const, scope: "publisher" as const, version: null },
    work: "source",
    skipped: [] as string[],
    findings,
  });
  const rows = [
    landing(1, [other, weak, weak]),
    landing(2, [other, info]),
    landing(3, []),
    landing(4, [], "second"),
    { ...landing(5, [weak]), skipped: ["binary"] },
    { ...landing(6, [weak]), work: "" },
    landing(day + 1, [weak]),
  ];
  const event = (n: number, kind: string, confidence = "confirmed") => ({
    commit: landing(n, []).commit,
    at: iso(from + 2 * day),
    source: kind,
    kind,
    confidence,
  });
  const result = trackOutcomes(
    "",
    "",
    { from, to: from + 2 * day },
    rows,
    outcomeOptions("30", false, {
      through: iso(from + 31 * day),
      events: [
        event(1, "fix"),
        event(1, "incident"),
        event(2, "revert"),
        event(3, "regression", "probable"),
        event(4, "rework"),
        event(day + 1, "fix"),
      ],
    }),
  );
  const { overall, groups } = result;
  assert.equal(overall.total, 4);
  assert.equal(overall.complete, false);
  for (const g of [overall, ...groups]) {
    for (const { id } of result.endpoints) {
      const w = g.weakening[id]!;
      const parts = [w.weakening, w.otherBlocking, w.noBlocking];
      assert.equal(
        parts.reduce((n, v) => n + v.total, 0),
        g.total,
      );
      assert.equal(
        parts.reduce((n, v) => n + v.positive, 0),
        g.baseline.counts[id]! + g.recent.counts[id]!,
      );
    }
  }
  const w = overall.weakening;
  assert.deepEqual(w.defect!.weakening, { positive: 1, total: 1, rate: 1 });
  assert.equal(w.defect!.otherBlocking.positive, 0);
  assert.deepEqual(w.reported!.noBlocking, { positive: 1, total: 2, rate: 0.5 });
  assert.equal(w.reported!.vsNoBlocking.weakening.relativeRisk, 2);
  assert.equal(w.revert!.otherBlocking.positive, 1);
  assert.equal(groups[0]!.weakening.reported!.noBlocking.rate, 1);
  assert.equal(groups[1]!.weakening.rework!.noBlocking.positive, 1);
  // Existing individual-signal comparisons still include other blockers in
  // the group without that particular signal.
  assert.equal(
    overall.comparisons.defect!.find((p) => p.metric === "assertion-removed")!.unflagged.total,
    3,
  );
  assert.equal(overall.comparisons.defect!.find((p) => p.metric === "suppression")!.flagged.total, 2);
});

function sample(blocking: ReturnType<typeof blockingGroup>, positives: number, stratum = "src") {
  return Array.from({ length: 100 }, (_, i) => ({
    blocking,
    stratum,
    observed: i < positives ? ["fix"] : [],
  }));
}

test("both comparisons use only no-blocker controls and independently match work and estimate intervals", () => {
  const rows = [
    ...sample("weakening", 20),
    ...sample("otherBlocking", 40, "tests"),
    ...sample("noBlocking", 10),
  ];
  const w = compareWeakening(rows, ["fix"]).fix!;
  const a = w.vsNoBlocking.weakening,
    b = w.vsNoBlocking.otherBlocking;
  assert.equal(a.relativeRisk, 2);
  assert.equal(a.adjusted.relativeRisk, 2);
  assert.equal(a.delta, 0.1);
  assert.equal(b.relativeRisk, 4);
  assert.equal(b.adjusted.status, "incomparable");
  assert.equal(b.adjusted.relativeRisk, null);
  assert.ok(a.interval95 && a.interval95.low < 2 && a.interval95.high > 2);
  assert.ok(b.interval95 && b.interval95.low < 4 && b.interval95.high > 4);
  assert.deepEqual(compareWeakening(rows.reverse(), ["fix"]).fix, w);
});

test("missing, zero and sparse observations stay distinct", () => {
  const empty = compareWeakening([], ["fix"]).fix!;
  assert.equal(empty.noBlocking.rate, null);
  assert.equal(empty.vsNoBlocking.weakening.delta, null);
  assert.equal(empty.vsNoBlocking.otherBlocking.adjusted.status, "insufficient");
  const zero = compareWeakening([...sample("weakening", 1), ...sample("noBlocking", 0)], ["fix"]).fix!;
  assert.equal(zero.noBlocking.rate, 0);
  assert.equal(zero.vsNoBlocking.weakening.relativeRisk, null);
  assert.equal(zero.vsNoBlocking.weakening.interval95, null);
  const sparse = compareWeakening(
    [...sample("otherBlocking", 1), ...sample("noBlocking", 10)],
    ["fix"],
  ).fix!;
  assert.equal(sparse.vsNoBlocking.otherBlocking.interval95, null);
  assert.equal(sparse.vsNoBlocking.otherBlocking.delta, 0.01 - 0.1);
  assert.equal(sparse.vsNoBlocking.weakening.relativeRisk, null);
});
