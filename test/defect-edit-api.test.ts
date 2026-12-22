import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { addGrams } from "../src/defect-model/tokens.js";
import {
  createEditTokenizer,
  ngrams,
  selectEditReviews,
  splitIdentifier,
  testPath,
  tokenizeCode,
  tokenizeDiff,
} from "../src/edit-api.js";

const cache = {
  path: "src/main.ts",
  diff: "@@ -1 +1 @@\n-return parseStatus(data);\n+return parseHTTPStatus(data);\n",
};
test("a caller can inspect the real lexer without a Git checkout", () => {
  const a = tokenizeCode("if (!valid) retryRequest(); // oldName");
  assert.deepEqual(a.words, ["if", "(", "!", "valid", ")", "retryRequest", "(", ")", ";"]);
  assert.deepEqual(a.kinds, ["branch", "punct", "check", "id", "punct", "call", "punct", "punct", "punct"]);
  const run = createEditTokenizer();
  const first = run({ files: [cache], message: "Check cache\n\nRefresh an existing value" });
  assert.deepEqual(first.units, { actionHunks: 1, newNameParts: 1, testTerms: 0 });
  assert.equal(first.counts.lines, 2);
  assert.equal(first.lines, 2);
  assert.equal(first.previousChanges, 0);
  assert.doesNotMatch(JSON.stringify(first), /src\/main|parseHTTP|Refresh an existing/);
  const next = run({ files: [cache] });
  assert.equal(next.previousChanges, 1);
  assert(next.effects.repeatedCode < 0);
  assert.equal(createEditTokenizer()({ files: [cache] }).previousChanges, 0);
});
test("hunk counts and warnings describe only the supplied changes", () => {
  const run = createEditTokenizer();
  const a = run({
    files: [
      {
        path: "src/main.ts",
        diff: "@@ -1,2 +1,2 @@ edit\r\n keep\r\n-old\r\n+new\r\n@@ -14,0 +15 @@\r\n++line\r\n\\ No newline at end of file\r\n",
      },
      { path: "a.bin", diff: "", binary: true },
    ],
  });
  assert.equal(a.counts.lines, 3);
  assert.equal(a.counts.added, 2);
  assert.equal(a.skippedFiles, 1);
  for (let i = 0; i < 130; i++) run({ files: [] });
  assert.equal(run({ files: [cache] }).previousChanges, 128);
});
test("incomplete or unsupported input cannot modify the history", () => {
  const run = createEditTokenizer();
  for (const diff of [
    "not a patch",
    "@@ bad\n+partial",
    "@@ -1 +1 @@\n+partial\n",
    cache.diff + "+extra\n",
    "GIT binary patch",
    "a\0b",
    "diff --git a b\ndiff --git c d\n" + cache.diff,
  ])
    assert.throws(() => run({ files: [cache, { path: "src/peer.ts", diff }] }));
  assert.throws(() => run({ files: [{ ...cache, added: 2 }] }), /disagree/);
  assert.deepEqual(run({ files: [cache] }), createEditTokenizer()({ files: [cache] }));
});

test("a mode-only Git diff is a file change with no line cost", () => {
  const file = {
    path: "lib/tool.js",
    diff: "a/lib/tool.js b/lib/tool.js\nold mode 100644\nnew mode 100755\n",
  };
  const run = createEditTokenizer();
  assert.throws(() => run({ files: [file] }), /hunk headers/);
  const r = run({ files: [{ ...file, added: 0, removed: 0 }] });
  assert.equal(r.previousChanges, 0);
  assert.equal(r.counts.lines, 0);
  assert.equal(r.counts.files, 1);
});
test("a product integration path is flagged as ambiguous while retaining frozen counts", () => {
  assert.equal(testPath("sdk/src/integration/client/types.ts"), "ambiguous");
  assert.equal(testPath("src/unit/value.js"), "ambiguous");
  assert.equal(testPath("src/integration/value.test.ts"), "test-like");
  assert.equal(testPath("src/community.ts"), "none");
  const x = createEditTokenizer()({
    files: [
      { ...cache, path: "src/integration/value.ts" },
      { ...cache, path: "src/value.test.ts" },
    ],
  });
  assert.equal(x.testLikeFiles, 2);
  assert.equal(x.ambiguousTestPaths, 1);
  assert(x.units.testTerms > 0);
  assert.equal(x.units.actionHunks, 0);
});

test("the review allocation preserves whole changes and uses stable ties", () => {
  const candidates = [
    { commit: "b", score: 2, lines: 2 },
    { commit: "a", score: 2, lines: 2 },
    { commit: "c", score: 3, lines: 26 },
  ];
  const plan = selectEditReviews(candidates);
  assert.deepEqual(plan.limits, { slots: 1, lines: 3 });
  assert.equal(plan.rows[0]!.commit, "a");
  assert.equal(plan.changedLines, 2);
  assert.equal(plan.totalLines, 30);
  assert.deepEqual(selectEditReviews(candidates.toReversed()), plan);
  assert.equal(candidates[0]!.commit, "b");
  assert.equal(selectEditReviews([]).opened, 0);
  assert.equal(selectEditReviews(candidates, { linePercent: 0 }).opened, 0);
  assert.equal(selectEditReviews(candidates, { percent: 50, linePercent: 100 }).opened, 2);
  assert.throws(() => selectEditReviews([...candidates, candidates[0]!]), /unique/);
  for (const invalid of [-1, NaN, Infinity]) {
    assert.throws(() => selectEditReviews(candidates, { percent: invalid }), /percentage/);
    assert.throws(() => selectEditReviews(candidates, { linePercent: invalid }), /percentage/);
    assert.throws(() => selectEditReviews([{ commit: "a", score: 1, lines: invalid }]), /line count/);
  }
  assert.throws(() => selectEditReviews([{ commit: "a", score: NaN, lines: 1 }]), /score/);
});

test("the public identifier split matches the edit vocabulary for changed names", () => {
  assert.deepEqual(splitIdentifier("parseHTTPStatus"), ["parse", "http", "status"]);
  assert.deepEqual(splitIdentifier("v2_HTTP_clientID"), ["http", "client", "id"]);
  assert.deepEqual(splitIdentifier("Ñ_foo42_ß"), ["foo"]);
  assert.deepEqual(splitIdentifier("a".repeat(30)), ["a".repeat(26), "aaaa"]);
  for (const [left, right] of [
    ["parseStatus", "parseHTTPStatus"],
    ["fetchUser", "fetch_cache_user"],
    ["fileId", "loadURLId2URL"],
    ["verifyCache", "verifyCache"],
    ["handleItem", "handle" + "a".repeat(29) + "Item"],
  ] as const) {
    const old = new Set(splitIdentifier(left));
    const added = new Set(splitIdentifier(right));
    const r = createEditTokenizer()({
      files: [{ path: "src/main.ts", diff: "@@ -1 +1 @@\n-" + left + "();\n+" + right + "();\n" }],
    });
    assert.equal(r.units.newNameParts, [...added].filter((part) => !old.has(part)).length);
  }
});

test("stateless diff tokenization strips Git markers and keeps each side and hunk separate", () => {
  const file = {
    path: "src/verify.ts",
    diff: "@@ -4,2 +4,2 @@ function example()\r\n keep\r\n-if (!ok) stop();\r\n+if (!ready) retry();\r\n@@ -9 +9,0 @@\r\n---count;\r\n\\ No newline at end of file\r\n",
  };
  const snapshot = structuredClone(file);
  const result = tokenizeDiff(file);
  assert.deepEqual(result, [
    { removed: tokenizeCode("if (!ok) stop();"), added: tokenizeCode("if (!ready) retry();") },
    { removed: tokenizeCode("--count;"), added: tokenizeCode("") },
  ]);
  assert.deepEqual(
    tokenizeDiff(file, (s) => s),
    [
      { removed: "if (!ok) stop();\n", added: "if (!ready) retry();\n" },
      { removed: "--count;\n", added: "" },
    ],
  );
  assert.deepEqual(file, snapshot);
  assert.deepEqual(tokenizeDiff({ ...file, binary: true }), []);
  assert.deepEqual(tokenizeDiff({ ...file, nonRegular: true }), []);
  let calls = 0;
  assert.throws(() => tokenizeDiff({ ...file, removed: 0 }, () => calls++), /disagree/);
  assert.equal(calls, 0);
});

test("token windows overlap without padding, hashing or mixing hunks", () => {
  const numbers = Object.freeze([1, 2, 3, 4]);
  assert.deepEqual(Array.from(ngrams(numbers)), [
    [1, 2],
    [1, 2, 3],
    [1, 2, 3, 4],
    [2, 3],
    [2, 3, 4],
    [3, 4],
  ]);
  const field = { path: "example.ts", diff: "@@ -0,0 +1 @@\n+one\n@@ -3,0 +5 @@\n+two three\n" };
  const pairs = tokenizeDiff(field).flatMap(({ added }) => Array.from(ngrams(added.words)));
  assert.deepEqual(pairs, [["two", "three"]]);
  assert.deepEqual(Array.from(ngrams([])), []);
  assert.deepEqual(Array.from(ngrams(["a", "a", "a"])), [
    ["a", "a"],
    ["a", "a", "a"],
    ["a", "a"],
  ]);
});

test("the optional o200k_base encoder yields the exact windows counted by the BPE study", () => {
  const encodeOrdinary = (s: string) => encode(s, { disallowedSpecial: new Set<string>() });
  const file = {
    path: "src/a.ts",
    diff: "@@ -1 +1 @@\n-return id\n+return parseHTTPStatus(id)\n@@ -6,0 +7 @@\n+// <|endoftext|>\n",
  };
  const streams = tokenizeDiff(file, encodeOrdinary);
  assert.deepEqual(streams[0]?.added, encodeOrdinary("return parseHTTPStatus(id)\n"));
  const observed = new Map<number, number>();
  const expected = new Map<number, number>();
  for (const { added } of streams) {
    addGrams(expected, added, 0);
    for (const window of ngrams(added)) {
      let key = Math.imul(2166136261, 16777619);
      for (const id of window) key = Math.imul(key ^ id, 16777619) >>> 0;
      observed.set(key, (observed.get(key) ?? 0) + 1);
    }
  }
  assert(expected.size > 5);
  assert.deepEqual(observed, expected);
});
