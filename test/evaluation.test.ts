import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { proposedTargets, sample, score } from "../src/audit/evaluation.js";
import { temporary } from "../src/source.js";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const kind = "assertion-removed";
const targets: ReturnType<typeof proposedTargets> = {
  ...proposedTargets(),
  seed: "fixed",
  rules: [kind],
  minDenominator: 1,
};
function audit(total = 4, flagged = 2) {
  const commits = Array.from({ length: total }, (_, i) => ({
    commit: sha(i + 1),
    paths: 1,
    skipped: [] as string[],
    counts: { incomplete: false },
    findings: i < flagged ? [{ kind }, { kind }] : [],
  }));
  const eligible = commits
    .slice(0, flagged)
    .map((c) => c.commit)
    .reverse();
  return {
    head: sha(total),
    ruleset: "a".repeat(64),
    profileDigest: "b".repeat(64),
    commits,
    review: { ranked: [{ commit: sha(1) }], contextual: [{ commit: sha(2) }], eligible },
  };
}
type Labels = ReturnType<typeof sample>;
// All data in this suite are synthetic. No reviewer judgments are inferred from Git.
function decide(blank: Labels, reviewer: string, positive = [sha(1), sha(3)]): Labels {
  return {
    ...blank,
    reviewer,
    rows: blank.rows.map(({ commit }) => {
      const hit = positive.includes(commit);
      return {
        commit,
        classification: hit ? "weakening" : commit === sha(2) ? "cleanup" : "preserved",
        actionable: hit,
        seconds: 10,
        basis: "fixture " + commit,
        rules: hit ? [kind] : [],
      };
    }),
  };
}
function evaluate(report: ReturnType<typeof audit>, spec = targets, positive?: string[]) {
  const blank = sample(report, spec);
  return score(report, spec, decide(blank, "first", positive), decide(blank, "second", positive));
}

test("sampling and scoring require an unfiltered review", () => {
  const report = audit();
  const filtered = { ...report, review: { ...report.review, netLossOnly: true } };
  const blank = sample(report, targets);
  assert.throws(() => sample(filtered, targets), /use-unfiltered-review/);
  const scoped = { ...report, review: { ...report.review, exclusions: { paths: ["examples/**"] } } };
  assert.throws(() => sample(scoped, targets), /use-unfiltered-review/);
  assert.throws(
    () => score(scoped, targets, decide(blank, "first"), decide(blank, "second")),
    /use-unfiltered-review/,
  );
  assert.throws(
    () => score(filtered, targets, decide(blank, "first"), decide(blank, "second")),
    /use-unfiltered-review/,
  );
});

test("the blind worksheet is deterministic, includes unflagged changes and excludes incomplete scans", () => {
  const report = audit(50, 20);
  report.commits[30]!.paths = 0;
  report.commits[31]!.skipped.push("binary");
  report.commits[32]!.counts.incomplete = true;
  const spec = { ...targets, samplePerGroup: 2 };
  const blank = sample(report, spec);
  assert.deepEqual(blank, sample(report, spec));
  assert.ok(blank.rows.every((r) => r.classification === null && r.rules === null && r.seconds === null));
  assert.doesNotMatch(JSON.stringify(blank), /ranked|flagged|eligible|contextual|findings/);
  const result = evaluate(report, spec);
  const rows = new Set(blank.rows.map((r) => r.commit));
  assert.equal(result.coverage.excluded, 3);
  assert.equal(result.coverage.population, 47);
  assert.equal(rows.size, blank.rows.length);
  assert.ok([31, 32, 33].every((n) => !rows.has(sha(n))));
  assert.equal(result.overall.sample.unflagged.length, 2);
  assert.equal(result.overall.sample.flagged.length, 13);
  assert.deepEqual(result.review.recent.order, report.review.eligible.slice(0, 10));
  assert.ok(result.review.recent.order.every((commit) => rows.has(commit)));
  assert.ok(rows.has(sha(1)));
});

test("informational occurrences of a blocking kind stay out of the flagged cohort", () => {
  const report = audit();
  const config = { ...targets, rules: ["runtime-skip" as const] };
  const annotated = {
    ...report,
    commits: report.commits.map((c, i) => ({
      ...c,
      findings: [{ kind: "runtime-skip", severity: i < 2 ? "blocking" : "info" }],
    })),
  };
  const blank = sample(annotated, config);
  const negative = score(annotated, config, decide(blank, "a", []), decide(blank, "b", []));
  assert.equal(negative.overall.sample.flagged.length, 2);
  assert.equal(negative.overall.sample.unflagged.length, 2);
});

test("a complete census counts commits once, identifies misses and separates the reviewed rules", () => {
  const report = audit();
  const result = evaluate(report, { ...targets, rules: [kind, "test-deletion"] });
  const rule = result.rules[0]!;
  assert.deepEqual(rule.observed, { tp: 1, fp: 1, fn: 1, tn: 1 });
  assert.deepEqual(rule.misses, [sha(3)]);
  assert.equal(rule.precision.value, 0.5);
  assert.equal(rule.falsePositiveRate.value, 0.5);
  assert.equal(rule.recall.value, 0.5);
  assert.deepEqual(rule.recall.interval95, [0.5, 0.5]);
  assert.equal(rule.recall.status, "missed");
  assert.equal(result.rules[1]!.precision.value, null);
  assert.equal(result.rules[1]!.recall.value, null);
  assert.equal(result.rules[1]!.falsePositiveRate.value, 0);
  assert.deepEqual(result.coverage.byStatus.cleanup, [sha(2)]);
  assert.deepEqual(result.coverage.byStatus.preserved, [sha(4)]);
  assert.deepEqual(result.review.overlap, [sha(1)]);
  assert.equal(result.coverage.recordedSeconds, 80);
  assert.equal(
    evaluate(report, { ...targets, minDenominator: 3 }).rules[0]!.precision.status,
    "insufficient",
  );
});

test("sampled estimates respect unequal group sizes and count both timed lists exactly", () => {
  const report = audit(100, 20);
  report.review.ranked = [{ commit: sha(20) }];
  const spec = { ...targets, samplePerGroup: 2 };
  const draw = evaluate(report, spec).rules[0]!.sample;
  const randomFlagged = draw.flagged.filter(
    (commit) => !report.review.eligible.slice(0, 10).includes(commit),
  );
  assert.equal(randomFlagged.length, 2);
  const result = evaluate(report, spec, [sha(20), ...randomFlagged, draw.unflagged[0]!]);
  const rule = result.rules[0]!;
  assert.deepEqual(rule.observed, { tp: 3, fp: 9, fn: 1, tn: 1 });
  assert.equal(rule.precision.value, 11 / 20);
  assert.equal(rule.falsePositiveRate.value, 9 / 49);
  assert.equal(rule.recall.value, 11 / 51);
  assert.equal(rule.recall.observed, 4);
  assert.equal(rule.recall.denominator, 51);
  for (const rate of [rule.precision, rule.falsePositiveRate, rule.recall]) {
    assert.ok(rate.interval95![0]! < rate.value! && rate.interval95![1]! >= rate.value!);
  }
});

test("unresolved, unavailable and conflicting labels cannot silently become negatives", () => {
  const report = audit();
  const empty = sample(report, targets);
  const a = decide(empty, "first"),
    b = decide(empty, "second");
  b.rows.find((r) => r.commit === sha(1))!.actionable = false;
  Object.assign(
    b.rows.find((r) => r.commit === sha(2))!,
    { classification: "unresolved", rules: null, actionable: null },
  );
  b.rows = b.rows.filter((r) => r.commit !== sha(3));
  const result = score(report, targets, a, b);
  assert.deepEqual(result.coverage.byStatus.disagreement, [sha(1)]);
  assert.deepEqual(result.coverage.byStatus.unresolved, [sha(2)]);
  assert.deepEqual(result.coverage.byStatus.missing, [sha(3)]);
  assert.deepEqual(result.rules[0]!.observed, { tp: 0, fp: 0, fn: 0, tn: 1 });
  assert.equal(result.rules[0]!.recall.value, null);
  assert.equal(result.rules[0]!.precision.status, "insufficient");
  assert.equal(result.review.ranked.actionableRate, null);
  assert.equal(result.review.secondsSaved, null);
  assert.equal(result.review.status, "insufficient");
});

test("timed lists respect the same budget, compare equal yield and avoid reusing incomplete times", () => {
  const report = audit(12, 12);
  report.review.ranked = [{ commit: sha(1) }, { commit: sha(3) }];
  const spec = { ...targets, budgetSeconds: 40 };
  const positives = [sha(1), sha(3), sha(11)];
  const { review } = evaluate(report, spec, positives);
  assert.deepEqual(review.recent.reviewed, [sha(12), sha(11)]);
  assert.deepEqual(review.ranked.reviewed, [sha(1), sha(3)]);
  assert.equal(review.extraActions, 1);
  assert.equal(review.ranked.seconds, 40);
  assert.equal(review.recent.seconds, 40);
  assert.equal(review.secondsSaved, 20);
  assert.equal(review.equalActions, 1);
  assert.equal(review.status, "met");
  const empty = sample(report, spec),
    a = decide(empty, "first", positives),
    b = decide(empty, "second", positives);
  b.rows.find((r) => r.commit === sha(12))!.seconds = null;
  const missing = score(report, spec, a, b);
  assert.equal(missing.review.status, "insufficient");
  assert.equal(missing.review.extraActions, null);
  assert.equal(missing.rules[0]!.recall.value, 1);
  assert.equal(evaluate(report, { ...spec, budgetSeconds: 19 }, positives).review.status, "insufficient");
});

test("scores bind to exact inputs and distinct reviewers with unique in-sample commits", () => {
  const report = audit();
  const empty = sample(report, targets);
  const a = decide(empty, "first"),
    b = decide(empty, "second");
  assert.throws(() => score(report, targets, a, { ...b, reviewer: "First" }), /distinct-reviewers/);
  assert.throws(() => score({ ...report, head: sha(55) }, targets, a, b), /different-evaluation/);
  assert.throws(() => score(report, { ...targets, budgetSeconds: 1 }, a, b), /different-evaluation/);
  assert.throws(
    () => score(report, targets, a, { ...b, rows: [...b.rows, b.rows[0]] }),
    /invalid-label-commit/,
  );
  const row = b.rows[0]!;
  assert.throws(
    () => score(report, targets, a, { ...b, rows: [{ ...row, commit: sha(42) }] }),
    /invalid-label-commit/,
  );
  assert.throws(
    () => score(report, targets, a, { ...b, rows: [{ ...row, rules: ["protected"] }] }),
    /invalid-judgment/,
  );
  report.review.eligible.push(sha(1));
  assert.throws(() => sample(report, targets), /invalid-review-membership/);
});

test("evaluation CLI produces a blank worksheet, accepts two sheets and rejects partial invocation", (t) => {
  const tmp = temporary("evaluation");
  t.after(() => tmp.close());
  const save = (path: string, data: unknown) => {
    const dest = join(tmp.path, path);
    writeFileSync(dest, JSON.stringify(data));
    return dest;
  };
  const cli = fileURLToPath(new URL("../src/evaluation-cli.js", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", windowsHide: true });
  const template = run("targets");
  assert.equal(template.status, 0, template.stderr);
  assert.ok(JSON.parse(template.stdout).rules.includes(kind));
  const args = ["--audit", save("audit.json", audit()), "--targets", save("targets.json", targets)];
  const sampled = run("sample", ...args);
  assert.equal(sampled.status, 0, sampled.stderr);
  const blank = JSON.parse(sampled.stdout);
  const first = save("first.json", decide(blank, "one")),
    second = save("second.json", decide(blank, "two"));
  const scored = run("score", ...args, "--labels", first, "--labels", second);
  assert.equal(scored.status, 0, scored.stderr);
  assert.equal(JSON.parse(scored.stdout).overall.recall.value, 0.5);
  assert.equal(run("score", ...args, "--labels", first).status, 2);
});

test("a pinned blind loss sample separates preserved splits from genuine losses regardless of balance", () => {
  const after = sha(0);
  const base = audit(6, 3);
  const report = {
    ...base,
    after,
    commits: base.commits.map((c, i) => ({
      ...c,
      counts: { ...c.counts, net: { tests: 0, assertions: i === 0 ? -1 : 0 } },
      findings:
        i === 0
          ? [{ kind: "test-deletion", severity: "blocking" }]
          : i === 3
            ? [{ kind, severity: "info" }]
            : c.findings,
    })),
  };
  const spec = {
    ...targets,
    rules: ["test-deletion" as const, kind],
    lossHoldout: { after, sampleSize: 6 },
  };
  const blank = sample(report, spec);
  assert.ok(blank.rows.every((r) => r.loss === null));
  assert.doesNotMatch(JSON.stringify(blank), /balanced|flagged|candidates|ranked/);
  const labels = (name: string) => {
    const s = decide(blank, name, [sha(1), sha(4)]);
    for (const r of s.rows)
      r.loss =
        r.classification === "weakening"
          ? "genuine-loss"
          : [sha(2), sha(5)].includes(r.commit)
            ? "preserved-split"
            : "other";
    return s;
  };
  const a = labels("first"),
    b = labels("second");
  const result = score(report, spec, a, b).lossHoldout!;
  assert.deepEqual(result.balanced, { total: 5, flagged: 2 });
  assert.deepEqual(result.preservedSplits, {
    total: 2,
    flagged: 1,
    falseAlarms: [sha(2)],
    falseAlarmRate: 0.5,
  });
  assert.deepEqual(result.genuineLosses, { total: 2, flagged: 1, misses: [sha(4)], recall: 0.5 });
  assert.equal(result.other, 2);
  const selected = b.rows.find((r) => r.commit === sha(2))!;
  for (const value of ["other", "unresolved", null] as const) {
    selected.loss = value;
    const pending = score(report, spec, a, b).lossHoldout!;
    assert.deepEqual(pending.pending, [sha(2)]);
    assert.equal(pending.genuineLosses.recall, null);
    assert.equal(pending.preservedSplits.falseAlarmRate, null);
  }
  selected.loss = "genuine-loss";
  assert.throws(() => score(report, spec, a, b), /inconsistent-loss-label/);
  assert.throws(() => sample({ ...report, after: sha(8) }, spec), /pinned-range/);
  assert.throws(() => sample(report, { ...spec, rules: [kind] }), /both-loss-rules/);
});

test("holdout membership is independent of the detector flags, shortlist and net counts", () => {
  const spec = {
    ...targets,
    rules: ["test-deletion" as const, kind],
    lossHoldout: { after: sha(0), sampleSize: 9 },
    samplePerGroup: 1,
  };
  function draw(flags: number) {
    const base = audit(60, flags);
    const report = {
      ...base,
      after: sha(0),
      commits: base.commits.map((c) => ({
        ...c,
        counts: { ...c.counts, net: { tests: 0, assertions: flags - 10 } },
      })),
    };
    const blank = sample(report, spec);
    const a = { ...blank, reviewer: "first" },
      b = { ...blank, reviewer: "second" };
    const loss = score(report, spec, a, b).lossHoldout!;
    assert.equal(loss.pending.length, 9);
    assert.equal(loss.sample.length, 9);
    return loss.sample;
  }
  assert.deepEqual(draw(5), draw(40));
});
