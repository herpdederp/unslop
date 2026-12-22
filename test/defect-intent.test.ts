import assert from "node:assert/strict";
import { test } from "node:test";
import { editIntent, intentScores, messageFeatures, topics } from "../src/defect-model/intent.js";
import { operationProfile } from "../src/defect-model/operations.js";
import type { Patch } from "../src/defect-model/diff.js";
import { roleLimit } from "../src/defect-model/roles.js";

function patch(path: string, added: string, removed = ""): Patch {
  return {
    path,
    added: 1,
    removed: Number(!!removed),
    diff:
      "a/" +
      path +
      " b/" +
      path +
      "\n@@ -1 +1 @@\n" +
      (removed ? "-" + removed + "\n" : "") +
      "+" +
      added +
      "\n",
  };
}
test("topic words align compound names, drop filler and skip attribution trailers", () => {
  const title = "Fix HTTPServer route_cache when offline (#319)";
  const a = messageFeatures(
    title,
    title + "\n\nCo-authored-by: Correct Regression <example@example.invalid>",
  );
  assert.equal(a.corrective, 0);
  assert.equal(a.conditional, 1);
  assert.deepEqual(a.title, topics("HTTP server route cache offline"));
  const header = "Merge pull request #1 from repo/feature";
  const b = messageFeatures(header, header + "\n\n" + title + "\n\nRestore compatibility");
  assert.deepEqual(b.title, a.title);
  assert.equal(b.corrective, 1);
  assert.equal(messageFeatures("short", "a".repeat(32001)).clipped, true);
});

test("operation patterns generalize argument names and count repeats once across files", () => {
  const m = messageFeatures("route cache", "route cache");
  const first = patch("src/a.ts", "refresh(routeCache);");
  const second = patch("src/b.ts", "refresh(key);");
  const one = editIntent([first], m),
    both = editIntent([first, second], m);
  assert.equal(one.incoming, 1);
  assert.deepEqual(one, both);
  assert.equal(both.introduced, 2);
  assert.equal(both.matches, 2);
  const rename = editIntent([patch("src/a.ts", "refresh(routeCache);", "refresh(key);")], m);
  assert.equal(rename.incoming, 0);
  assert.equal(rename.introduced, 2);
  const move = editIntent([first, patch("src/b.ts", "// moved", "refresh(routeCache);")], m);
  assert.equal(move.incoming, 0);
  assert.equal(move.introduced, 0);
});

test("tests and release notes are separate from incoming source operations", () => {
  const m = messageFeatures("route cache", "route cache");
  const cases = patch("src/a.test.ts", "expect(routeCache()).toBe(true)");
  const release = patch(".changeset/store.md", "cache routing");
  const data = editIntent([cases, release, patch("docs/api.md", "refresh(routeCache);")], m);
  assert.equal(data.release, 1);
  assert.equal(data.introduced, 0);
  assert.equal(data.matches, 2);
  assert.equal(data.incoming, 0);
  const skip = { ...patch("src/other.js", "cache()"), binary: true as const };
  const empty = editIntent([], m);
  assert.deepEqual(editIntent([skip, patch("docs/index.md", "cache()")], m), empty);
  assert.equal(editIntent([patch("src/a.ts", "a".repeat(roleLimit + 1))], m).clipped, true);
  assert.equal(editIntent([patch("CHANGELOG.md", "x".repeat(16_001))], m).clipped, true);
});

test("standalone scoring ignores all alerts, while combined scoring uses two binary signals", () => {
  const files = [patch("src/key.ts", "if (missing) return cache();")];
  const profile = operationProfile(files);
  const row = editIntent(files, messageFeatures("missing", "missing"));
  const alone = intentScores(row, profile, []);
  const combined = intentScores(row, profile, ["new-conditional", "protected", "protected", "growth"]);
  assert.equal(combined.combined, alone.intent + 0.6);
  assert.equal(combined.intent, alone.intent);
  assert.equal(combined.combinedChars, alone.intentChars + 0.6);
  assert.equal(combined.intentPlain, alone.intentPlain);
  assert.equal(combined.intentCount, alone.intentCount);
  assert.equal(
    intentScores({ ...row, incoming: row.incoming + 1 }, profile, []).intentChars,
    alone.intentChars,
  );
  assert.equal(intentScores({ ...row, corrective: 1 }, profile, []).intent, alone.intent + 0.25);
});

test("long capital runs and digits in generated identifiers have bounded parsing cost", () => {
  const name = "route" + "HTTP".repeat(6000) + "2_ID";
  const t = topics(name);
  assert(t.has("route"));
  const files = [patch("a.ts", name + "()")];
  const row = editIntent(files, messageFeatures("route", "route"));
  assert.equal(row.incoming, 1);
  assert.equal(row.matches, 1);
});
