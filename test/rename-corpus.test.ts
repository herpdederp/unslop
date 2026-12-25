import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { parseSource, testName, testScope, visit } from "../src/analysis/syntax.js";
import { landings } from "../src/audit/history.js";
import { checkEvidence } from "../src/evidence/check.js";
import cases from "./fixtures/openclaw-renames.json" with { type: "json" };

const repo = process.env.UNSLOP_OPENCLAW_REPO ?? ".work/openclaw-output.git";
const skip =
  process.env.UNSLOP_OPENCLAW_REPO === undefined && !existsSync(repo)
    ? "Set UNSLOP_OPENCLAW_REPO to a local OpenClaw clone containing the pinned blobs"
    : false;

// Record a floor for improvements without requiring known false alarms to
// persist. Any additional match must still be a reviewed positive pair.
// Cases 19 and 74 insert assertions that call application code before an
// original step. Static analysis cannot show those calls are harmless.
// Case 117 keeps its test body, but the same PR also edits a mock factory shared
// by the whole file. The setup comparison flags that independently.
const recognized = new Set([12, 29, 44, 46, 47, 67, 71, 85, 93, 109]);
type Case = (typeof cases)[number];

function registration(path: string, text: string, line: number) {
  const file = parseSource(path, text);
  const matches: string[] = [];
  visit(file, (n) => {
    if (
      ts.isCallExpression(n) &&
      testName(n)?.group === false &&
      file.getLineAndCharacterOfPosition(n.getStart()).line + 1 === line
    )
      matches.push(testScope(n));
  });
  assert.equal(matches.length, 1, path + " at line " + line);
  return matches[0]!;
}

test("OpenClaw rename review includes all 126 decisions", () => {
  assert.deepEqual(
    cases.map((c) => c.id),
    Array.from({ length: 126 }, (_, i) => i + 1),
  );
  assert.deepEqual(
    ["preserved", "changed", "uncertain"].map((k) => cases.filter((c) => c.review === k).length),
    [103, 15, 8],
  );
  for (const id of recognized) assert.equal(cases[id - 1]?.review, "preserved");
});

test("replay the reviewed OpenClaw file pairs offline", { skip }, async (t) => {
  const rows = cases.map(({ commit, path, before, after }) => ({
    commit,
    parent: null,
    author: "",
    subject: "",
    committedAt: "",
    files: [{ path, before, after, unsupported: false }],
  }));
  let seen = 0,
    matched = 0;
  for (const { changes, skipped, commit } of landings(repo, rows)) {
    const item: Case = cases[seen++]!;
    const { id, pr, path, oldLine, newLine, review, reason } = item;
    assert.equal(commit, item.commit);
    assert.deepEqual(skipped, []);
    await t.test(`case ${id}, PR #${pr}, ${review}`, () => {
      const change = changes[0]!;
      assert.equal(change.path, path);
      const from = registration(path, change.before!, oldLine);
      const to = registration(path, change.after!, newLine);
      const { findings } = checkEvidence(changes);
      const removed = findings.filter((f) => f.output === from && f.severity === "blocking");
      const lost = removed.filter((f) => f.kind === "test-deletion" && f.line === oldLine);
      const rename = findings.filter(
        (f) =>
          f.kind === "test-renamed" && f.line === newLine && f.output === path + " > " + from + " → " + to,
      );
      if (review !== "preserved" || lost.length) {
        assert.equal(lost.length, 1, reason);
        assert.equal(rename.length, 0, reason);
        assert.equal(removed.filter((f) => f.kind === "assertion-removed").length, item.checks, reason);
        assert.ok(!recognized.has(id), reason);
        return;
      }
      assert.equal(rename.length, 1, reason);
      assert.ok(
        !findings.some((f) => f.kind === "assertion-removed" && (f.output === from || f.output === to)),
        reason,
      );
      matched++;
    });
  }
  assert.equal(seen, cases.length);
  t.diagnostic(`Recognized ${matched} of 103 preserved tests. Reviewed 15 changes and 8 uncertain pairs.`);
});
