import assert from "node:assert/strict";
import { test } from "node:test";
import { editTokens } from "../src/edit-tokens.js";
import { reviewTokens } from "../src/priority/tokenizer.js";
import { recurrence } from "../src/recurrence.js";

const source = {
  path: "src/main.ts",
  removed: 1,
  added: 2,
  diff: "@@ -1 +1,2 @@\n-  return readCache(oldValue);\n+  if (staleCache) return retryCache(nextValue);\n+  return retryCache(nextValue);\n",
};
const spec = {
  path: "src/main.test.ts",
  removed: 0,
  added: 1,
  diff: "@@ -0,0 +1 @@\n+expect(staleCache).toBeTruthy();\n",
};

test("count newly added name parts once, subtract the deleted vocabulary and isolate tests", () => {
  const r = editTokens(reviewTokens([source, spec], "", ""));
  // stale, retry, next. Cache and Value already occurred on the removed side.
  assert.deepEqual(r.units, { actionHunks: 1, newNameParts: 3, testTerms: 6 });
  assert.equal(r.effects.actions, Math.log(2) / 2);
  assert.equal(r.effects.names, Math.log(4) / 2);
  assert.equal(r.effects.tests, Math.log(7) / 4);
  assert.equal(
    r.score,
    Object.values(r.effects).reduce((a, b) => a + b, 0),
  );
  assert.deepEqual(editTokens(reviewTokens([spec], "", "")).units, {
    actionHunks: 0,
    newNameParts: 0,
    testTerms: 6,
  });
  const twice = editTokens(reviewTokens([source, { ...source, path: "src/second.ts" }], "", ""));
  assert.deepEqual(twice.units, { actionHunks: 2, newNameParts: 3, testTerms: 0 });
  assert.doesNotMatch(JSON.stringify(r), /retryCache|stale|main\.ts/);
});

test("the rule discounts repetition of earlier changes, including code in a different file", () => {
  const history = recurrence();
  function score(path: string) {
    const files = [{ ...source, path }];
    const observed = reviewTokens(files, "Adjust cache", "Adjust cache\n\nHandle stale values");
    Object.assign(observed.counts, history(files, observed.terms).counts);
    return editTokens(observed);
  }
  const a = score("src/main.ts");
  const b = score("src/peer.ts");
  assert.deepEqual(a.units, b.units);
  assert.equal(a.effects.repeatedCode + 0, 0);
  assert.ok(b.effects.repeatedContext < 0 && b.effects.repeatedCode < 0 && b.score < a.score);
});

test("line credit is capped independently of the vocabulary and score components use fixed units", () => {
  const score = (counts: Record<string, number>) => editTokens({ counts }).score;
  assert.equal(score({}), 0);
  assert.equal(score({ added: 64 }), score({ added: 9000 }));
  assert.equal(score({ added: 64 }), Math.log1p(64) / 4);
  assert.equal(
    score({
      "past.title.nearest": 0.75,
      "past.body.weighted": 0.5,
      "past.path.nearest": 0.25,
      "past.file.rHot": 0.25,
    }),
    -2.375,
  );
  assert.equal(score({ "subject.infra": 1, "subject.maintenance": 1, "subject.bound": 1 }), 0.25);
  assert.equal(score({ "past.op.nearest": 0.25, "past.pair.nearest": 0.75 }), -0.5);
  assert.throws(() => score({ "add.sub": NaN }), /Invalid edit/);
  assert.throws(() => score({ "tests.distinct": -1 }), /Invalid edit/);
  assert.equal(score(Object.create({ "add.sub": 25 })), 0);
});
