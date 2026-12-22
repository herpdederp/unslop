import assert from "node:assert/strict";
import { test } from "node:test";
import type { Patch } from "../src/defect-model/diff.js";
import { codeLimit, pieces, reviewTokens } from "../src/priority/tokenizer.js";

function change(added: string, removed = "", path = "src/router.ts"): Patch {
  const lines = (s: string, prefix: string) =>
    s
      ? s
          .split("\n")
          .map((line) => prefix + line + "\n")
          .join("")
      : "";
  return {
    path,
    added: added ? added.split("\n").length : 0,
    removed: removed ? removed.split("\n").length : 0,
    diff: "a/" + path + " b/" + path + "\n@@ -1 +1 @@\n" + lines(removed, "-") + lines(added, "+"),
  };
}
function count(patches: Patch[], title = "Change routes") {
  return reviewTokens(patches, title, title).counts;
}

test("semantic subwords align the Git merge title with code and remove attribution trailers", () => {
  assert.deepEqual(pieces("parseHTTPResponse/v2_routeCache"), [
    "parse",
    "http",
    "response",
    "route",
    "cache",
  ]);
  const header = "Merge pull request #123 from example/branch";
  const data = reviewTokens(
    [change("refresh(routeCache);")],
    header,
    header +
      "\n\nRefresh route cache (#123)\n\nSee @person https://example.invalid/\nCo-authored-by: Person <name@example.invalid>",
  );
  assert.deepEqual(data.terms.title, ["refresh", "route", "cache"]);
  assert.deepEqual(data.terms.body, ["see"]);
  assert.equal(data.counts.inTitle, 3);
  assert.equal(data.counts["title.distinct"], 3);
});

test("the patch vocabulary cancels unchanged operations and counts repeated changes once", () => {
  const first = change("reload(cache);", "refresh(cache);");
  const both = count([first, { ...first, path: "src/secondary.ts" }]);
  assert.equal(both.deltaShapes, 0);
  assert.equal(both.deltaOps, 1);
  assert.equal(both.deltaAtoms, 1);
  assert.equal(both["existing.incoming"], 2);
  assert.equal(both["existing.dropped"], 2);
  assert.equal(both.lines, 4);
  const same = count([change("refresh(newName);", "refresh(oldName);")]);
  assert.equal(same.deltaOps, 0);
  assert.equal(same.deltaAtoms, 1);
});

test("GitHub comments are not issue IDs and conditional phrasing includes without", () => {
  const header = "Support input without a default";
  const c = reviewTokens([], header, header + "\n\nAddresses GitHub comment").counts;
  assert.equal(c["subject.cond"], 1);
  assert.equal(c["details.issue"], 0);
  assert.equal(reviewTokens([], header, header + "\n\nAddresses #42").counts["details.issue"], 1);
});

test("separate hunks, tests and paths cannot create a synthetic code neighborhood", () => {
  const a = change("wait("),
    b = change("value);");
  const pair = count([{ ...a, added: 2, diff: a.diff + b.diff.slice(b.diff.indexOf("@@")) }]);
  const separate = count([a, { ...b, path: "src/api.ts" }]);
  assert.equal(pair.deltaShapes, separate.deltaShapes);
  assert.equal(pair.deltaOps, separate.deltaOps);
  const tests = count([a, b, change("expect(wait(value));", "", "test/router.test.ts")]);
  assert.equal(tests.deltaShapes, separate.deltaShapes);
  assert.equal(tests["tests.n"], 1);
  assert((tests.inTests ?? 0) > 0);
  const commented = count([change("// clear data\nrefresh(cache);")]);
  assert.equal(commented.deltaAtoms, count([change("refresh(cache);")]).deltaAtoms);
});

test("large or non-text inputs report coverage while preserving review costs", () => {
  const big = change("x".repeat(codeLimit + 1));
  const data = reviewTokens(
    [big, change("return true;"), { ...big, binary: true }, { ...big, nonRegular: true }],
    "title",
    "title",
  );
  assert(data.clipped);
  assert.equal(data.skippedFiles, 2);
  assert.equal(data.counts.lines, 2);
  assert.equal(data.counts.added, 2);
  assert.equal(data.counts["kind.exit"], undefined);
  assert.equal(reviewTokens([], "title", "m".repeat(32001)).clipped, true);
});
