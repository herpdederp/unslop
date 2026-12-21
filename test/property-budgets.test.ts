import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { analyze } from "../src/analysis/diff.js";
import { signals } from "../src/audit/factories.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { shortlist } from "../src/audit/review.js";
import { git } from "../src/source.js";
import { invoice, policy } from "./fixtures.js";
import { reviewRepository } from "./review-priorities.js";

const path = "src/cart.test.ts";
function square(limit: string) {
  return (
    "import { test } from 'vitest';\nimport fc from 'fast-check';\ntest('square', () => {\n" +
    "  fc.assert(fc.property(fc.integer(), n => n * n >= 0), { numRuns: " +
    limit +
    " });\n});\n"
  );
}
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);

test("per-rule denominators distinguish ordinary assertions, comparable budgets and unknown trial counts", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { [path]: square("100") }],
    ["lower", { [path]: square("50") }],
    ["restore", { [path]: square("100") }],
    ["ordinary", { "src/other.test.ts": "it('fee',()=>expect(fee()).toBe(5))" }],
    ["computed", { [path]: square("budget") }],
  ]);
  const report = audit(repo, "HEAD", revisionWindow(repo, "HEAD", base).window);
  const row = report.ruleCalibration.find((r) => r.rule === "property-runs-reduced")!;
  assert.deepEqual([row.affected, row.eligible, row.unknown, row.rate], [1, 2, 1, 0.5]);
});

// Original pair 17. Raising the budget used to look like deleting an assertion.
test("a fast-check trial reduction blocks, an increase keeps the property check", () => {
  const before = square("1000"),
    lower = square("5"),
    higher = square("2000");
  const down = compare(before, lower),
    up = compare(before, higher);
  assert.deepEqual(
    down.findings.map((f) => f.kind),
    ["property-runs-reduced"],
  );
  assert.equal(down.blocking, 1);
  assert.equal(down.counts.assertions.loosened, 1);
  const hit = down.findings[0]!;
  assert.equal(hit.line, 4);
  assert.match(hit.review!.reason, /1000.*5/);
  assert.equal(up.blocking, 0);
  assert.equal(up.counts.assertions.removed, 0);
  assert.equal(up.counts.assertions.tightened, 1);
  assert.equal(up.counts.net.assertions, 0);
  assert.match(up.findings[0]!.review!.reason, /1000.*2000/);
  assert.deepEqual(analyze({ [path]: before }, { [path]: higher }, invoice, policy()).edits, []);
  assert.equal(
    analyze({ [path]: before }, { [path]: lower }, invoice, policy()).edits[0]?.kind,
    "property-runs-reduced",
  );
});

test("property budgets require the same predicate and a bound fast-check assertion", () => {
  const original = square("1_000");
  for (const transform of [
    (s: string) => s.replace("import fc", "import * as fc"),
    (s: string) =>
      s.replace("import fc", "import {assert as run, default as fc}").replace("fc.assert", "run"),
    (s: string) => s.replace("fc.property", "fc.asyncProperty").replace("n =>", "async n =>"),
    (s: string) => s.replace("numRuns:", "'numRuns':"),
  ])
    assert.equal(
      compare(transform(original), transform(square("5"))).findings[0]?.kind,
      "property-runs-reduced",
    );
  for (const transform of [
    (s: string) => s.replace("fast-check", "./fake"),
    (s: string) => s.replace("() =>", "(fc) =>"),
  ])
    assert.ok(
      !compare(transform(original), transform(square("5"))).findings.some((f) =>
        f.kind.startsWith("property-runs"),
      ),
    );
  const other = compare(original, square("5").replace(">= 0", ">= -10"));
  assert.ok(other.findings.some((f) => f.kind === "assertion-removed"));
  assert.equal(compare(original, original.replace(/  fc\.assert.*\n/, "")).counts.assertions.removed, 1);
});

test("unknown budgets and changed options do not establish a reduction", () => {
  for (const after of [
    square("count"),
    square("0"),
    square("1.2"),
    square("5, ...config"),
    square("100, numRuns: 5"),
    square("5,seed:1"),
    square("5").replace(", { numRuns: 5 }", ""),
    square("5").replace("{ numRuns: 5 }", "config"),
  ]) {
    const report = compare(square("1000"), after);
    assert.equal(report.blocking, 0, after);
    assert.equal(report.counts.assertions.uncertain, 1);
    assert.equal(report.findings[0]?.review?.confidence, "contextual");
  }
  const same = compare(
    square("1000, seed: 42"),
    square("1000, seed: 42").replace("numRuns: 1000, seed: 42", "seed: 42, numRuns: 1000"),
  );
  assert.equal(same.counts.assertions.preserved, 1);
  assert.equal(same.blocking, 0);
});

test("partial recovery stays open until the original trial count returns, without counting a deletion", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["original", { [path]: square("1000") }],
    ["reduction", { [path]: square("5") }],
    ["partial", { [path]: square("200") }],
    ["restored", { [path]: square("1000") }],
  ]);
  const inspect = (revision: string) => {
    const head = git(repo, ["rev-parse", revision]).toString().trim();
    return audit(repo, head, revisionWindow(repo, head, base).window);
  };
  const partial = inspect("HEAD~1");
  const [cut, recovered] = partial.commits;
  assert.equal(cut!.findings[0]!.status, "outstanding");
  assert.ok(signals(cut!).includes("weakened"));
  assert.ok(signals(cut!).includes("property-runs-reduced"));
  assert.ok(!signals(recovered!).includes("weakened"));
  const review = shortlist(partial, 5);
  assert.equal(review.ranked.length, 1);
  assert.equal(review.ranked[0]!.assertionLoss, 0);
  assert.match(review.ranked[0]!.evidence[0]!.reason, /1000.*5/);
  const restored = inspect("HEAD");
  assert.equal(restored.commits[0]!.findings[0]!.resolvedBy, restored.head);
  assert.equal(restored.summary.blocking.outstanding, 0);
  assert.deepEqual(shortlist(restored, 5).ranked, []);
});
