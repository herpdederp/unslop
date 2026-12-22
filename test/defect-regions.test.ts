import assert from "node:assert/strict";
import test from "node:test";
import {
  createChangeTokenizer,
  createEditTokenizer,
  operationWindows,
  tokenizeDiff,
} from "../src/edit-api.js";
import { changeTokens } from "../src/priority/change-score.js";
import { recentRegions } from "../src/priority/regions.js";

const input = {
  path: "src/cache.ts",
  diff: "@@ -8 +8 @@ function readCache() {\n-if (size < 5) return cached;\n+if (size <= 5) return cached;\n",
};

test("comparison windows retain both neighbours and never bridge two hunks", () => {
  assert.deepEqual(operationWindows("size < 5 // size >= 5"), [["size", "<", "5"]]);
  assert.deepEqual(operationWindows("size <= 5"), [["size", "<=", "5"]]);
  assert.deepEqual(operationWindows("return"), [["", "return", ""]]);
  const files = tokenizeDiff(
    { path: input.path, diff: "@@ -1 +1 @@ a\n-x\n+return\n@@ -3 +3 @@ b\n-y\n+value\n" },
    operationWindows,
  );
  assert.deepEqual(files, [
    { removed: [], added: [["", "return", ""]] },
    { removed: [], added: [] },
  ]);
});

test("the current edit must change an operation in the same file and section as a prior edit", () => {
  const scan = createChangeTokenizer();
  const a = scan({ files: [input] });
  assert.deepEqual(a.regions, {
    regions: 1,
    actionRegions: 1,
    repeatedRegions: 0,
    repeatedActionRegions: 0,
    clipped: false,
  });
  assert.equal(scan({ files: [{ ...input, path: "src/other.ts" }] }).regions.repeatedActionRegions, 0);
  assert.equal(
    scan({ files: [{ ...input, diff: input.diff.replace("readCache", "other") }] }).regions
      .repeatedActionRegions,
    0,
  );
  const spaces = scan({ files: [{ ...input, diff: input.diff.replace("size <= 5", "size  < 5") }] });
  assert.equal(spaces.regions.repeatedRegions, 1);
  assert.equal(spaces.regions.actionRegions, 0);
  assert.equal(spaces.effects.revisited, 0);
  const again = scan({ files: [{ ...input, diff: input.diff + input.diff.replace("-8 +8", "-12 +12") }] });
  assert.equal(again.regions.repeatedActionRegions, 1);
  assert.equal(again.effects.revisited, Math.log1p(1) / 4);
  assert.doesNotMatch(JSON.stringify(again), /readCache|cache.ts|size </);
});

test("missing headers, tests and new files cannot produce a regional hit", () => {
  const scan = createChangeTokenizer();
  const change = {
    files: [
      { ...input, diff: input.diff.replace(" function readCache() {", "") },
      { ...input, path: "src/cache.test.ts" },
      { path: "src/new.ts", diff: "new file mode 100644\n@@ -0,0 +1 @@ f\n+return first;\n" },
      { ...input, nonRegular: true as const },
      { ...input, binary: true as const },
    ],
  };
  scan(change);
  const result = scan(change);
  assert.equal(result.regions.regions, 0);
  assert.equal(result.regions.repeatedActionRegions, 0);
  assert.equal(result.skippedFiles, 2);
});

test("invalid patches leave history intact and landing 129 evicts landing 1", () => {
  const scan = createChangeTokenizer();
  assert.throws(() => scan({ files: [input, { ...input, diff: input.diff + "+oops\n" }] }), /Incomplete/);
  assert.throws(() => scan({ files: [{ ...input, path: "bad\0file" }] }), /file path/);
  assert.equal(scan({ files: [input] }).previousChanges, 0);
  for (let i = 0; i < 127; i++) scan({ files: [] });
  const edge = scan({ files: [input] });
  assert.equal(edge.previousChanges, 128);
  assert.equal(edge.regions.repeatedActionRegions, 1);
  for (let i = 0; i < 128; i++) scan({ files: [] });
  assert.equal(scan({ files: [input] }).regions.repeatedActionRegions, 0);
});

test("a separate regional limit is visible to the caller", () => {
  const scan = createChangeTokenizer();
  const x = scan({ files: [{ ...input, diff: input.diff.replace("cached", "x".repeat(68000)) }] });
  assert(x.clipped && x.regions.clipped);
  assert(!scan({ files: [input] }).regions.clipped);
});

test("the edit vocabulary and recent history are shared with the first edition", () => {
  const next = createChangeTokenizer(),
    earlier = createEditTokenizer();
  for (const path of ["src/example.ts", "src/example.ts", "tests/test.ts", "src/queue.ts"]) {
    const change = {
      files: [{ ...input, path }],
      message: "Change cache size limit\n\nGuard against stale entries",
    };
    const a = next(change),
      b = earlier(change);
    assert.deepEqual(a.units, b.units);
    assert.deepEqual(a.counts, b.counts);
    assert.equal(a.effects.repeatedCode, b.effects.repeatedCode);
    assert.equal(
      a.score,
      Object.values(a.effects).reduce((x, y) => x + y, 0),
    );
  }
});

test("the rule caps size independently from other effects", () => {
  const regions = recentRegions()([]);
  const value = (counts: Record<string, number>) => changeTokens({ counts }, regions).score;
  assert.equal(value({}), 0);
  assert.equal(value({ lines: 256, added: 128 }), value({ lines: 1000, added: 500 }));
  assert.equal(
    value({ "past.title.nearest": 0.5, "past.body.weighted": 0.25, "past.path.rMost": 0.5 }),
    -2.75,
  );
  assert.equal(value(Object.create({ "file.ext": 4 })), 0);
  assert.throws(() => value({ lines: -1 }), /measurement/);
  assert.throws(() => value({ "past.title.nearest": NaN }), /measurement/);
  assert.throws(
    () => changeTokens({ counts: {} }, { ...regions, repeatedActionRegions: Infinity }),
    /regional/,
  );
});
