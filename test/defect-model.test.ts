import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY } from "../src/core.js";
import { horizon } from "../src/defect-model/cohort.js";
import { evaluate, forward, split, type Prediction, type Sample } from "../src/defect-model/evaluate.js";
import { fitChannels, vector } from "../src/defect-model/model.js";
import { rank, summarize } from "../src/defect-model/metrics.js";
import { paired } from "../src/defect-model/paired.js";
import { logistic } from "../src/defect-model/logistic.js";
import { tokenize } from "../src/defect-model/tokens.js";
import { testProject } from "../src/defect-model/studies.js";
import { experiment } from "../src/defect-model/benchmark.js";
import { summaries } from "../src/defect-model/summary.js";
import { repairReport } from "../src/defect-model/secondary.js";
import { operationProfile } from "../src/defect-model/operations.js";
import { intent } from "../src/defect-model/review.js";
import { contextProfile } from "../src/defect-model/context.js";
const sha = (i: number) => i.toString(16).padStart(40, "0");

function sample(i: number, text: string, time = i): Sample {
  const commit = sha(i);
  return {
    label: {
      commit,
      repo: "a/b",
      time,
      cohort: "reviewed",
      defect: i % 2 === 0,
      product: false,
      sources: [],
    },
    evidence: {
      commit,
      kinds: [],
      flags: [],
      blocking: 0,
      total: 0,
      incomplete: false,
      partialImports: false,
    },
    tokens: tokenize([{ path: "lib.ts", added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+" + text + "\n" }]),
  };
}

test("folds require completed follow-up, purge duplicate code and reject project or commit leakage", () => {
  const train = [sample(1, "reuse()", DAY - 1), sample(2, "unique()", DAY), sample(3, "before()", DAY - 2)];
  const test = [sample(4, "reuse()", DAY + horizon), sample(5, "later()", 9 * DAY + horizon)];
  const folds = [...forward(train, test, DAY + horizon, 10 * DAY + horizon)];
  assert.equal(folds.length, 2);
  assert.deepEqual(folds[0]!.train, [train[0], train[2]]);
  assert.deepEqual(split(folds[0]!), [train[2]]);
  assert.throws(() => split({ ...folds[0]!, train }), /overlap/);
  assert.throws(() => split({ name: "test", train, test: train }), /Duplicate/);
  assert.throws(() => testProject(train, test, "bad"), /test project/);
  const noCode = [sample(6, ""), sample(7, "")];
  for (const row of noCode) row.tokens = tokenize([]);
  assert.equal(split({ name: "ok", train: [noCode[0]!], test: [noCode[1]!] }).length, 1);
});

test("edit transfer learns from mature prior projects and never uses labels or offsets from the test project", () => {
  const cutoff = Date.parse("2026-01-01");
  function change(i: number, repo: string, time: number) {
    const text = (i % 2 ? "run" : "wait") + i + "(obj.a)";
    const r = sample(i, text, time);
    r.label.repo = repo;
    r.review = {
      profile: operationProfile([
        { path: "a.ts", added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+" + text + "\n" },
      ]),
      title: intent(i % 2 ? "feat: release" : "fix: range"),
      context: contextProfile(
        [{ path: "a.ts", added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+" + text + "\n" }],
        new Map(),
      ),
    };
    return r;
  }
  const train = Array.from({ length: 10 }, (_, i) =>
    change(i, i < 4 ? "a/r" : "b/r", cutoff - horizon - 10 + i),
  );
  train.push(change(10, "a/r", cutoff - horizon));
  const test = [change(15, "c/r", cutoff - 1), change(16, "c/r", cutoff)];
  const compute = () => [...experiment("confirmation2026", train, [], test)][0]!;
  const first = compute();
  const panel = () => [...experiment("panel2026", train, [], test)][0]!;
  const original = panel();
  assert.equal(original.training, 10);
  assert.equal(original.rows.length, 1);
  assert.equal(original.features.changeSurroundings, 7);
  assert.equal(original.features.changeEnvironment, 6);
  assert.equal(original.rows[0]!.scores.changeModel, first.rows[0]!.scores.changeModel);
  assert(Number.isFinite(original.rows[0]!.scores.contextModel));
  assert.equal(summaries("panel2026", [original]).panel2026!.overall.reference, "contextBase");
  assert.equal(first.training, 10);
  assert.equal(first.rows.length, 1);
  const probe = test[1]!;
  probe.label.defect = !probe.label.defect;
  probe.label.sources = ["pull/8"];
  probe.label.repo = "d/r";
  const second = compute();
  const replay = panel();
  assert.deepEqual(original.model, replay.model);
  assert.deepEqual(original.rows[0]!.scores, replay.rows[0]!.scores);
  assert.deepEqual(first.rows[0]!.scores, second.rows[0]!.scores);
  assert.equal(first.features.changeContent, 19);
  assert.equal(first.features.changeSize, 11);
  assert.equal(first.features.changeTitle, 6);
  assert.ok(Number.isFinite(first.rows[0]!.scores.changeModel));
  assert.equal(summaries("confirmation2026", [first]).confirmation2026!.overall.reference, "changeContext");
  assert.throws(() => testProject(train, [train[0]!], "duplicate"), /test project/);
});

test("test rows cannot set a training vocabulary, IDF or classification weights", () => {
  const train = Array.from({ length: 6 }, (_, i) => sample(i, "return run();"));
  const probe = sample(10, "object.close(foo)");
  train[0]!.tokens.bpe = Uint32Array.of(11, 1, 22, 1000);
  for (const row of train.slice(1)) row.tokens.bpe = Uint32Array.of(11, 1);
  probe.tokens.bpe = Uint32Array.of(22, 1, 33, 99);
  const { encoder, block } = fitChannels(train, ["bpe"]).get("bpe")!;
  assert.equal(block.width, 1);
  assert.equal(vector(probe, encoder).index.length, 0);
  const test = [probe];
  const fold = { name: "check", train, test };
  const first = evaluate(fold, "defect", ["bpe", "baseline"]);
  probe.label.defect = !probe.label.defect;
  probe.label.sources = ["issues/3"];
  const second = evaluate(fold, "defect", ["bpe", "baseline"]);
  assert.deepEqual(first.rows[0]!.scores, second.rows[0]!.scores);
  assert.ok(Math.abs(first.rows[0]!.scores.bpe! - 0.5) < 1e-6);
  assert.throws(() => evaluate({ ...fold, train: train.slice(0, 1) }), /No training contrast/);
});

test("mixed-language validation excludes shared patches, future training rows and immature outcomes", () => {
  const start = Date.parse("2026-01-01");
  const train = [
    sample(1, "a", start - horizon - 1),
    sample(2, "b", start - horizon - 5),
    sample(3, "c", start - horizon),
    sample(4, "d", start),
  ];
  const copy = sample(5, "x", start - horizon - 12);
  const extra = sample(8, "y", start - horizon - 2);
  extra.label.repo = "other/repo";
  const probe = sample(6, "z", start);
  const previous = sample(7, "p", start - 1);
  probe.label.repo = previous.label.repo = "held/out";
  for (const r of [copy, probe])
    r.tokens = tokenize([{ path: "sample.go", added: 1, removed: 0, diff: "@@ -0,0 +1 @@\n+fn call()\n" }]);
  const evaluateValidation = () =>
    [...experiment("validation2026", train, [copy], [previous, probe], [extra])][0]!;
  const r = evaluateValidation();
  assert.equal(r.training, 3);
  assert.equal(r.events, 2);
  assert.equal(r.duplicatePatches, 1);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0]!.supported, true);
  assert.equal(r.rows[0]!.code, false);
  assert.ok(r.rows[0]!.scores.patterns! > 0);
  assert.equal(r.rows[0]!.scores.repetition, undefined);
  assert.ok(Number.isFinite(r.rows[0]!.scores.patternBase));
  const study = summaries("validation2026", [r]).validation2026!;
  assert.equal(study.coverage.supported, 1);
  assert.equal(study.overall.reference, "patternBase");
  assert.equal(study.subsets.matchedSize!.groups, 1);
  probe.label.defect = false;
  assert.deepEqual(evaluateValidation().rows[0]!.scores, r.rows[0]!.scores);
});

test("ridge fit agrees with a one-dimensional analytic gradient and leaves the intercept free", () => {
  const block = {
    width: 1,
    rows: [-1, 1].map((x) => ({ index: Uint32Array.of(0), value: Float64Array.of(x) })),
  };
  const {
    weights: [intercept, w],
  } = logistic([block], [0, 1]);
  assert.ok(Math.abs(intercept!) < 1e-8);
  assert.ok(Math.abs(w! - 1 / (1 + Math.exp(w!))) < 1e-5);
  assert.ok(Math.abs(logistic([], [0, 0, 0, 1]).weights[0]! + Math.log(3)) < 1e-6);
  assert.throws(() => logistic([], [0, 0]), /both outcomes/);
});

function row(i: number, positive: boolean, value: number): Prediction {
  return {
    commit: sha(i),
    time: i * 7 * DAY,
    cohort: "reviewed",
    repo: "a/b",
    positive,
    product: false,
    clipped: false,
    incomplete: false,
    code: true,
    scores: { a: value, b: -value, lines: i, blocked: Number(i <= 2) },
  };
}

test("tied scores enter AP together, share ROC credit and use reproducible SHA ties at review limits", () => {
  const rows = [row(2, true, 1), row(3, false, 0), row(1, false, 1)];
  const r = rank(rows, "a");
  assert.equal(r.ap, 0.5);
  assert.equal(r.auc, 0.75);
  assert.equal(r.review(1).hits, 0);
  assert.equal(r.review(1).expected, 0.5);
  assert.equal(r.review(0).expected, 0);
  assert.equal(r.review(2).lines, 3);
  assert.throws(() => rank(rows, "missing"), /Missing score/);
  assert.throws(() => r.review(4), /review count/);
  assert.equal(rank([rows[1]!], "a").ap, null);
  assert.equal(rank([rows[1]!], "a").auc, null);
});

test("budgets round by project including empty-case groups and paired blocks count real swaps", () => {
  const a = [row(1, true, 1), row(2, false, 0)],
    b = [row(3, true, 1), row(4, false, 0)],
    c = [row(5, false, 100)];
  const groups = [a, b, c];
  const metrics = summarize(groups, "b");
  assert.deepEqual(metrics.methods.a!.budgets["10"], { n: 3, hits: 2, expected: 2, lines: 9 });
  assert.equal(metrics.methods.a!.budgets.blocked!.n, 2);
  assert.equal(metrics.methods.a!.ap, 1);
  assert.equal(metrics.methods.a!.gained, 2);
  assert.deepEqual(paired(groups, "a", "b", 50), {
    key: "a",
    base: "b",
    gained: 2,
    lost: 0,
    total: 2,
    blocks: 2,
    difference: 1,
    low: 1,
    high: 1,
  });
  assert.throws(() => summarize([a, a], "b"), /Repeated/);
});

test("line repair analysis changes only the endpoint and checks its dates and exposure", () => {
  const rows = [row(1, true, 7), row(2, true, 8), row(3, false, 10)];
  const at = new Date(rows[2]!.time + horizon).toISOString();
  const event = { commit: sha(3), repair: sha(4), at, lines: 2 };
  const data = { exposed: [sha(1), sha(3)], events: [event] };
  const report = repairReport(rows, data, "a");
  assert.equal(report.overall.cases, 1);
  assert.equal(report.exposedOnly!.total, 2);
  assert.equal(report.documentedExposed, 1);
  assert.equal(report.overlap, 0);
  assert.equal(report.overall.methods.a!.budgets["10"]!.hits, 1);
  assert.equal(report.matchedSize!.groups, 2);
  assert.equal(rows[2]!.positive, false);
  assert.throws(() => repairReport(rows, { ...data, exposed: [sha(1)] }, "a"), /Invalid repair link/);
  assert.throws(
    () => repairReport(rows, { ...data, events: [{ ...event, at: "invalid" }] }, "a"),
    /Invalid repair link/,
  );
});
