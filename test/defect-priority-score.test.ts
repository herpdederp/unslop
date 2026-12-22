import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prediction } from "../src/defect-model/evaluate.js";
import { DAY } from "../src/core.js";
import { comparison } from "../src/priority/comparison.js";
import { batches, order, spend } from "../src/priority/queue.js";
import { recipes } from "../src/priority/recipe.js";
import { byEffort, scorer, setupLines, transform, type Model } from "../src/priority/scorer.js";
import { train } from "../src/priority/train.js";
import { reviewTokens } from "../src/priority/tokenizer.js";

test("the same messages keep the same weight across files, and exported effects sum to the score", () => {
  const sample = reviewTokens([], "cache cache", "cache cache\n\nhandle errors");
  const model: Model = {
    training: 200,
    projects: 10,
    cases: 9,
    version: 1,
    intercept: -2,
    fields: [
      ["change", "files", 1, 2, 2],
      ["code", "deltaShapes", 1, 1, -1],
    ],
    terms: [
      ["title", "cache", 0.75],
      ["path", "cache", 1],
      ["body", "errors", 0.25],
    ],
  };
  const { score, effects } = scorer(model)(sample);
  assert.equal(score, -1);
  assert.equal(effects.code, 1);
  assert.equal(effects.path, 0);
  assert.equal(effects.title, 0.75);
  assert.equal(
    score,
    Object.values(effects).reduce((s, n) => s + n, 0),
  );
  assert.throws(() => scorer({ ...model, terms: [...model.terms, ...model.terms] }), /Repeated/);
  assert.throws(() => scorer({ ...model, fields: [...model.fields, ...model.fields] }), /Repeated/);
  assert.throws(() => scorer({ ...model, cases: 200 }), /contrast/);
  assert.throws(() => scorer({ ...model, weights: [] }));
  assert.throws(() => transform(-1, 0, 1));
  assert.equal(transform(1e9, 0, 1), 5);
  assert.equal(transform(0, 10, 1), -5);
});

test("fit limits terms to common cross-project words and never exports training project IDs", () => {
  const rows = Array.from({ length: 160 }, (_, i) => {
    const high = i % 2 === 1;
    return {
      counts: { files: high ? 5 : 1 },
      clipped: false,
      skippedFiles: 0,
      project: "project-" + Math.floor(i / 8),
      positive: high,
      terms: {
        title: ["common", high ? "cache" : "fix", i < 30 ? "local" : "other", ...(i === 5 ? ["rare"] : [])],
        body: [],
        path: [],
      },
    };
  });
  const fit = train(rows, { fields: [["change", "files"]], words: true });
  assert.deepEqual(
    fit.model.terms.map((t) => t[1]),
    ["cache", "fix", "other"],
  );
  const data = JSON.stringify(fit.model);
  assert(!data.includes("project-"));
  const predict = scorer(JSON.parse(data));
  assert(predict(rows[1]!).score > predict(rows[0]!).score);
  assert.deepEqual(train(rows, { fields: [["change", "files"]], words: false }).model.terms, []);
  assert.throws(
    () =>
      train(
        rows.map((r) => ({ ...r, positive: true })),
        { fields: [], words: false },
      ),
    /both outcomes/,
  );
});

test("the control models keep the same context and remove only the intended inputs", () => {
  const all = recipes(["rule.blocked", "rule.weak"]);
  const fields = (k: keyof typeof all) => new Set(all[k].fields.map((a) => a[1]));
  for (const recipe of Object.values(all)) {
    assert.equal(recipe.fields.length, new Set(recipe.fields.map((a) => a[1])).size);
  }
  assert([...fields("tokenSize")].every((k) => fields("tokenVolume").has(k)));
  assert([...fields("tokenVolume")].every((k) => fields("tokenContext").has(k)));
  assert([...fields("tokenContext")].every((k) => fields("tokenLexical").has(k)));
  assert([...fields("tokenLexical")].every((k) => fields("tokenRisk").has(k)));
  assert.deepEqual(new Set([...fields("tokenRisk"), ...fields("tokenRules")]), fields("tokenCombined"));
  assert.deepEqual(new Set([...fields("tokenContext"), ...fields("tokenRules")]), fields("tokenControl"));
  assert(!fields("tokenLexical").has("deltaOps") && fields("tokenLexical").has("deltaAtoms"));
  assert(!fields("tokenCode").has("prod.title") && !all.tokenCode.words);
  assert(fields("tokenContext").has("existing.tokens") && !fields("tokenContext").has("test.edge"));
  assert(!fields("tokenSize").has("existing.tokens") && !all.tokenSize.words);
});

test("effort charges for opening a PR, never splits or skips it, and breaks ties by SHA", () => {
  const queue = [
    { commit: "b", score: 2, lines: 90 },
    { commit: "a", score: 2, lines: 100 },
    { commit: "c", score: 1.8, lines: 1 },
  ];
  assert.deepEqual(
    order(queue).map((r) => r.commit),
    ["a", "b", "c"],
  );
  assert.equal(spend(order(queue), 10).length, 1);
  assert.equal(spend(order(queue), 20, 1).length, 0);
  assert.equal(spend(order(queue), 0).length, 0);
  assert.equal(order(queue, 100)[0]!.commit, "c");
  assert.equal(setupLines([0, 0]), 1);
  assert.equal(byEffort(2, 100, 100), 2 - Math.log(2));
  const long = Array.from({ length: 4099 }, (_, i) => queue[i % 3]!);
  assert.equal(spend(long, 100, setupLines(long.map((r) => r.lines))).length, long.length);
  assert.throws(() => spend(queue, 104));
  assert.throws(() => byEffort(1, 0, 0));
  assert.throws(() => setupLines([1, -5]));
});

function row(index: number, lines: number, score: number, positive: boolean, repo = "x"): Prediction {
  return {
    repo,
    time: index * DAY,
    cohort: "test",
    commit: repo + "-" + index,
    positive,
    product: positive,
    clipped: false,
    code: true,
    incomplete: false,
    scores: { lines, tokenRisk: score, tokenContext: 0, smallest: -lines },
  };
}

test("rank savings pair the same cases, include the case cost, and retain zero-case projects", () => {
  const a = [
    row(0, 1, 0, false),
    row(1, 1, 1, true),
    row(2, 1, 3, true, "y"),
    row(3, 1, 0, false, "y"),
    row(4, 1, 1, false, "z"),
  ];
  const out = comparison(a, ["tokenRisk", "tokenContext"], "slots", false, 100);
  assert.equal(out.methods.tokenRisk!.mean, 0.5);
  assert.equal(out.methods.tokenRisk!.hits, 2);
  assert.equal(out.methods.tokenRisk!.visits, 3);
  assert.equal(out.methods.tokenContext!.mean, 0.75);
  const d = out.differences.tokenContext!;
  assert.equal(d.earlier.project.difference, 0.25);
  assert.deepEqual(d.earlier.leaveOneOut, [0, 0.5]);
  assert.equal(d.top10.gained, 1);
  assert.equal(d.top10.project.difference, 0.5);
  assert.throws(() => comparison([...a, a[0]!], ["tokenRisk"], "slots"), /duplicate/);
});

test("weekly comparison recomputes the setup from each queue and uses a hard effort ceiling", () => {
  const rows = [row(1, 90, 1, false), row(2, 10, 0.8, true), row(9, 10000, -1, false)];
  const keys = ["tokenRisk", "tokenContext", "smallest"];
  const weekly = comparison(rows, keys, "mixed", true, 100);
  const global = comparison(rows, keys, "mixed", false, 100);
  assert.equal(weekly.groups, 2);
  assert.equal(weekly.methods.tokenRisk!.mean, 0.3);
  assert.equal(weekly.methods.tokenRisk!.hits, 0);
  assert.equal(weekly.methods.tokenContext!.mean, 0.3);
  assert((global.methods.tokenRisk!.mean ?? 0) > 0.3);
  assert.equal(comparison(rows, keys, "fixed", true, 100).methods.tokenRisk!.mean, 110 / 300);
});
test("large Git reads keep every file together and preserve first-parent order", () => {
  const rows = [1, 4095, 5, 5300, 0, 1].map((n, i) => ({ commit: String(i), files: Array(n) }));
  const chunks = [...batches(rows)];
  assert.deepEqual(
    chunks.map((group) => group.length),
    [2, 1, 1, 2],
  );
  assert.deepEqual(chunks.flat(), rows);
  assert.deepEqual([...batches([])], []);
});
