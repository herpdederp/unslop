import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const { retrospective } = await import(pathToFileURL(resolve("scripts/retrospective-size.mjs")).href);
const split = Date.parse("2026-11-09T00:00:00Z");
const boundary = split - 30 * 86400000;
function pr(i: number, at: number, repo = "org/project") {
  return {
    repo,
    commit: i.toString(16).padStart(40, "0"),
    pr: i,
    at: new Date(at).toISOString(),
    files: 2,
    testFiles: 1,
    blocking: i % 2 ? "weakening" : "noBlocking",
    observed: i % 2 ? ["defect", "product"] : ["defect", "buildTest"],
  };
}

test("retrospective purges overlapping follow-up and distinguishes product from build and test outcomes", () => {
  const selected = Array.from({ length: 40 }, (_, i) => pr(i + 1, boundary - 1));
  const original = Array.from({ length: 40 }, (_, i) => pr(i + 41, split, "Org/Project"));
  original.push(pr(81, boundary), pr(82, split - 1));
  const r = retrospective(original, selected);
  const project = r.projects["org/project"];
  const week = project.lastWeek;
  assert.equal(r.validation, "unknown");
  assert.equal(week.train, 40);
  assert.equal(week.trainSelectedByMatching, 40);
  assert.equal(week.purged, 2);
  assert.equal(week.test, 40);
  assert.equal(week.testSelectedByMatching, 0);
  assert.equal(week.scores.product.gain, 0.25);
  assert.equal(week.scores.product.testPositive, 20);
  assert.equal(week.scores.defect.gain, 0);
  assert.equal(week.scores.defect.testPositive, 40);
  assert.equal(project.originalOnly.scores.product.gain, null);
  assert.deepEqual(project.sensitivity.supported, [week]);
  assert.deepEqual(retrospective(original.toReversed(), selected.toReversed()), r);
});

test("small repositories cannot borrow support from one another or from unrelated controls", () => {
  const rows = Array.from({ length: 80 }, (_, i) =>
    pr(i + 1, i < 40 ? boundary - 1 : split, i % 40 < 20 ? "org/a" : "org/b"),
  );
  const r = retrospective(rows, []);
  for (const repo of ["org/a", "org/b"]) {
    assert.equal(r.projects[repo].lastWeek.status, "insufficient");
    assert.equal(r.projects[repo].lastWeek.scores.product.gain, null);
    assert.deepEqual(r.projects[repo].sensitivity.supported, []);
  }
  const mixed = rows.map((row, i) => ({
    ...row,
    repo: "org/mixed",
    observed: [],
    ...(i % 4 === 0 ? { blocking: "otherBlocking" } : i % 4 === 2 ? { testFiles: 0 } : {}),
  }));
  const single = retrospective(mixed, []).projects["org/mixed"];
  assert.equal(single.lastWeek.status, "estimated");
  assert.equal(single.lastWeek.scores.product.gain, 0);
  assert.equal(single.testEditsWithoutOtherBlockers.test, 20);
  assert.equal(single.testEditsWithoutOtherBlockers.scores.product.gain, null);
});

test("retrospective rejects duplicate archive identities, missing outcomes and out-of-window PRs", () => {
  const a = pr(1, split),
    b = pr(2, split);
  for (const duplicate of [
    { ...b, commit: a.commit },
    { ...b, repo: "ORG/PROJECT", pr: a.pr },
  ])
    assert.throws(() => retrospective([a], [duplicate]), /Duplicate PR or commit/);
  for (const change of [
    { files: 0 },
    { testFiles: 3 },
    { observed: undefined },
    { observed: ["product"] },
    { at: "2026-11-16T00:00:00Z" },
  ])
    assert.throws(() => retrospective([{ ...a, ...change }], []));
});
