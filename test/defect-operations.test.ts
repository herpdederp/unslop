import assert from "node:assert/strict";
import { test } from "node:test";
import { operationProfile, operationTokens } from "../src/defect-model/operations.js";
import { activity, editPriority, intent, measurements } from "../src/defect-model/review.js";
import { contextProfile } from "../src/defect-model/context.js";
import { roleLimit } from "../src/defect-model/roles.js";
import type { Patch } from "../src/defect-model/diff.js";

function file(path: string, after: string, before?: string): Patch {
  return {
    path,
    added: 1,
    removed: Number(before !== undefined),
    diff: "@@ -1 +1 @@\n" + (before !== undefined ? "-" + before + "\n" : "") + "+" + after + "\n",
  };
}
test("token roles keep calls, property access, empty defaults and control flow separate", () => {
  const row = operationTokens('if (object?.flag ?? false) return await save("throw"); // ignore()');
  assert.deepEqual(row.kinds, [
    "branch",
    "punct",
    "id",
    "check",
    "prop",
    "check",
    "empty",
    "punct",
    "exit",
    "async",
    "call",
    "punct",
    "string",
    "punct",
    "punct",
  ]);
  assert.deepEqual(operationTokens("/* skip() */ obj.value = obj.method();").kinds, [
    "id",
    "punct",
    "prop",
    "write",
    "id",
    "punct",
    "call",
    "punct",
    "punct",
    "punct",
  ]);
  assert.deepEqual(operationTokens("π(値)").words, ["π", "(", "値", ")"]);
});

test("changed operation contexts cancel across hunks in the same file and keep directions distinct", () => {
  const moved = file("lib.ts", "if (ready) run();", "if(ready)run();");
  moved.diff = moved.diff.replace("\n+if", "\n@@ -9,0 +9 @@\n+if");
  const a = operationProfile([moved]);
  assert.equal(a.changes.raw, 2);
  assert.equal(a.changes.byFile, 0);
  assert.equal(a.changes.removed, 0);
  const b = operationProfile([file("lib.ts", "if (ready) apply();", "if (ready) run();")]);
  assert.equal(b.changes.added, 1);
  assert.equal(b.changes.removed, 1);
  assert.equal(b.changes.replaced, 1);
  assert.deepEqual(b.kinds, { call: 1 });
  const removed = operationProfile([file("lib.ts", "// gone", "if (ready) run();")]);
  assert.equal(removed.changes.removed, 2);
  assert.equal(removed.changes.added, 0);
});
test("activity counts operation categories per file, and unique test names across the change", () => {
  const items = [
    file("a.ts", "run();run();someCall();"),
    file("b.ts", "run();obj.name;"),
    file("a.test.ts", "run();run();"),
    file("docs/a.ts", "doIt();"),
    file("generated/b.ts", "doIt();"),
    file("src/config.json", "any()"),
  ];
  const p = operationProfile(items);
  assert.deepEqual(p.kinds, { call: 2, prop: 1 });
  assert.equal(p.changes.testNames, 1);
  assert.equal(p.changes.shared, 1);
  assert.equal(p.changes.crossFile, 1);
  assert.equal(p.size.primaryFiles, 2);
  assert.equal(p.size.files, 6);
  assert.equal(activity(p).activity, Math.log1p(3) + 0.25 * Math.log1p(1));
  assert.equal(activity(p).activityLines, Math.log1p(2) + 0.25 * Math.log1p(1));
  assert.deepEqual(activity(operationProfile(items.toReversed())), activity(p));
});

test("operation clipping and unavailable files do not silently alter the size controls", () => {
  const large = "/*" + "x".repeat(roleLimit) + "*/action()";
  const p = operationProfile([
    file("a.ts", large),
    file("b.ts", "run()"),
    { ...file("z.ts", "stale()"), binary: true },
  ]);
  assert.equal(p.clipped, true);
  assert.equal(p.changes.added, 0);
  assert.equal(p.size.primary, 2);
  assert.equal(p.groups.existing.chars, large.length + 7);
  assert.equal(p.groups.existing.tokens, 0);
});
test("title features preserve only broad intent and stay out of the standalone score", () => {
  const a = intent("fix(parser): correct missing range (#555)");
  assert.deepEqual(a, intent("fix(ui): wrong padding for input (#888)"));
  assert.equal(a.fix, 1);
  assert.equal(intent("docs: test examples").documentation, 1);
  const details = { profile: operationProfile([file("a.ts", "run()")]), title: a };
  const flags = {
    commit: "",
    blocking: 1,
    total: 2,
    kinds: [],
    flags: ["growth"],
    partialImports: false,
    incomplete: false,
  };
  assert.equal(measurements("changeAlerts", details, flags).growth, 1);
  assert.equal(measurements("changeCounts", details, flags).main, 3);
  assert.equal(measurements("changeContent", details, flags).byFile, 1);
  assert.equal(measurements("changeTitle", details, flags).fix, 1);
  assert.equal(measurements("changeSize", details, flags).primary, 1);
});

test("surrounding tokens distinguish a partial edit, an existing pattern and a fresh call", () => {
  const patch = file("lib.ts", "nextCall();", "former();");
  const prior = new Map([["lib.ts", "former();\nformer();\nnextCall();\nnextCall();\n"]]);
  const info = contextProfile([patch], prior);
  assert.equal(info.size.lines, 3);
  assert.equal(info.size.hunks, 1);
  assert.deepEqual(info.counts.operations, { partial: 1, known: 1, unseen: 0 });
  assert.equal(info.usage, Math.log1p(2));
  const other = contextProfile(
    [patch],
    new Map([
      ["lib.ts", "former();\n"],
      ["a.ts", "nextCall();"],
    ]),
  );
  assert.deepEqual(other.counts.operations, { partial: 0, known: 0, unseen: 1 });
  assert.equal(other.size.lines, 0);
  assert.equal(other.usage, 0);
  assert.equal(JSON.stringify(info).includes("nextCall"), false);
});

test("source matches exclude all removed lines, test data and unchanged moves", () => {
  const patch = {
    ...file("lib.ts", "fresh();", "old();"),
    removed: 2,
    added: 2,
    diff: "@@ -1 +1 @@\n-old();\n+fresh();\n@@ -3 +3 @@\n-old();\n+fresh();\n",
  };
  const prior = new Map([["lib.ts", "old();\nuntouched();\nold();\n"]]);
  const info = contextProfile(
    [patch, file("lib.test.ts", "skip();"), file("docs/guide.ts", "omit();")],
    prior,
  );
  assert.equal(info.size.hunks, 2);
  assert.equal(info.size.lines, 1);
  assert.deepEqual(info.counts.operations, { partial: 0, known: 0, unseen: 1 });
  const move = { ...patch, diff: patch.diff.replaceAll("fresh", "old") };
  assert.deepEqual(contextProfile([move], prior).counts.operations, { partial: 0, known: 0, unseen: 0 });
  assert.throws(() => contextProfile([{ ...patch, removed: 1 }], prior), /Incomplete/);
  assert.throws(() => contextProfile([{ ...patch, diff: "@@ invalid" }], prior), /Invalid/);
});

test("explicit context limits and line cost also apply to the matching controls", () => {
  const patch = file("a.js", "run();", "quit();");
  const info = contextProfile([patch], new Map([["a.js", "quit();\n" + " ".repeat(121000)]]));
  assert.equal(info.size.capped, 1);
  assert.equal(contextProfile([file("b.ts", "x".repeat(5000))], new Map()).size.clipped, 1);
  const profile = operationProfile([patch, file("a.test.ts", "check();")]);
  const cheap = editPriority(profile, 0),
    costly = editPriority(profile, 100);
  assert.equal(
    cheap.editPriority,
    Math.log1p(profile.changes.added + profile.changes.replaced) +
      0.35 * Math.log1p(profile.changes.testNames),
  );
  for (const key of Object.keys(cheap) as (keyof typeof cheap)[])
    assert(Math.abs(cheap[key] - costly[key] - 0.3 * Math.log(2)) < 1e-10);
});
