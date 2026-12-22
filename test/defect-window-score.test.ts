import assert from "node:assert/strict";
import test from "node:test";
import {
  countWindows,
  expectations,
  frequencyControl,
  windowScore,
  windowVocabulary,
} from "../src/defect-model/window-score.js";
import { addGrams } from "../src/defect-model/tokens.js";

const packed = (...pairs: number[]) => new Uint32Array(pairs);
const close = (x: number, y: number) => assert(Math.abs(x - y) < 1e-10, [x, y].join(" != "));

test("windows count documents once and break vocabulary ties by unsigned key", () => {
  const table = windowVocabulary(2, 2);
  table.add(packed(4, 100, 0, 1, 4294967295, 1));
  table.add(packed(4, 1, 3, 1, 4294967295, 1));
  table.add(packed(3, 1, 4294967295, 1));
  assert.deepEqual(table.finish(), [3, 4294967295]);
  assert.throws(() => table.add(packed(1)));
  assert.throws(() => table.add(packed(1, 0)));
  assert.throws(() => windowVocabulary(0));
});

test("the training intercept preserves relative odds within one project", () => {
  const x = [-3, 1, -2, 0, 4];
  const p = expectations(x, 2);
  close(
    p.reduce((a, b) => a + b),
    2,
  );
  const logits = p.map((v) => Math.log(v / (1 - v)));
  for (let i = 1; i < x.length; i++) close(logits[i]! - logits[0]!, x[i]! - x[0]!);
  assert.deepEqual(expectations([], 0), []);
  assert.deepEqual(expectations(x, 0), [0, 0, 0, 0, 0]);
  assert.deepEqual(expectations(x, 5), [1, 1, 1, 1, 1]);
  assert.throws(() => expectations(x, 6));
  assert.throws(() => expectations([Infinity], 0));
});

test("conditional window scores separate presence from within-change TF-IDF", () => {
  const table = countWindows([2, 7, 9, 99]);
  table.add(packed(2, 100, 7, 1, 19, 3), true, 0.5);
  table.add(packed(9, 4, 7, 1), false, 0.5);
  const w = Math.round(Math.log(17 / 16.5) * 1e6),
    v = Math.round(Math.log(16 / 16.5) * 1e6);
  const result = table.finish();
  assert.deepEqual(result, {
    documents: 2,
    cases: 1,
    terms: [
      [2, 1, w],
      [7, 2, 0],
      [9, 1, v],
    ],
  });
  const score = windowScore(result);
  const q = score(packed(2, 5, 8, 1, 7, 1));
  const x = (Math.log(5) + 1) * (Math.log(3 / 2) + 1);
  close(q.presence, w / 1e6 / Math.sqrt(2));
  close(q.tfidf, ((w / 1e6) * x) / Math.sqrt(x * x + 1));
  assert.equal(q.used, 2);
  assert.equal(q.distinct, 3);
  assert.equal(score(packed(7, 1, 2, 1)).presence, q.presence);
  assert(score(packed(9, 8)).presence < 0);
  assert.deepEqual(score(packed(10, 2)), { used: 0, distinct: 1, presence: 0, tfidf: 0 });
  assert.throws(() => score(packed(9, 0)));
  assert.throws(() => countWindows([3, 3]));
  assert.throws(() => table.add(packed(1, 2), true, -0.01));
  assert.throws(() => windowScore({ ...result, terms: [[1, 0, 1]] }));
});

test("identical BPE sequences in different diff channels have independent weights", () => {
  const doc = (channel: number) => {
    const words = new Map<number, number>();
    addGrams(words, [31, 17, 42, 90], channel);
    return packed(...[...words].flat());
  };
  const table = windowVocabulary(20, 1);
  table.add(doc(1));
  const grams = countWindows(table.finish());
  grams.add(doc(1), true, 0.2);
  const predict = windowScore(grams.finish());
  assert.equal(predict(doc(1)).used, 6);
  for (const channel of [0, 2, 3]) assert.equal(predict(doc(channel)).used, 0);
});

test("matching on document frequency removes identity but keeps vocabulary and term counts", () => {
  const trained: Parameters<typeof windowScore>[0] = {
    documents: 32,
    cases: 5,
    terms: [
      [1, 4, 300000],
      [4, 7, -100000],
      [20, 8, 800000],
      [24, 15, 200000],
    ],
  };
  const reduced = frequencyControl(trained);
  assert.deepEqual(reduced.terms, [
    [1, 4, 100000],
    [4, 7, 100000],
    [20, 8, 500000],
    [24, 15, 500000],
  ]);
  const first = packed(1, 1, 20, 3, 21, 1);
  const other = packed(4, 1, 24, 3, 21, 1);
  assert.notEqual(windowScore(trained)(first).presence, windowScore(trained)(other).presence);
  const score = windowScore(reduced);
  assert.equal(score(first).presence, score(other).presence);
  assert.equal(score(first).used, 2);
  assert.equal(score(first).distinct, 3);
  assert.notEqual(score(first).tfidf, score(other).tfidf);
  assert.equal(trained.terms[0]![2], 300000);
});
