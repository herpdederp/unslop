import { deepEqual, equal, ok, throws } from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const { analyze, discordance } = await import(pathToFileURL(resolve("scripts/match-weakening.mjs")).href);

const pr = (n: number, block = true, lines = 100, observed: string[] = []) => ({
  repo: "org/project",
  commit: n.toString(16).padStart(40, "0"),
  pr: n,
  blocking: block ? "weakening" : "noBlocking",
  files: 4,
  lines,
  testFiles: 1,
  testLines: 10,
  sourceFiles: 2,
  sourceLines: 20,
  addedTestFiles: 0,
  observed,
  publisher: null,
});

test("maximum pairing precedes proximity and never uses labels, input order or a control twice", () => {
  const rows = [pr(1, true, 100), pr(2, true, 190), pr(3, false, 110), pr(4, false, 52)];
  const r = analyze(rows);
  equal(r.primary.pairs, 2);
  equal(
    r.pairs.find((x: { weakening: string }) => x.weakening === rows[0]!.commit).control,
    rows[3]!.commit,
  );
  deepEqual(
    analyze(rows.toReversed().map((x) => ({ ...x, observed: ["product", "defect"] }))).pairs,
    r.pairs,
  );
  equal(analyze(rows.slice(0, 3)).primary.pairs, 1);
  const best = analyze([pr(1), pr(2, false, 98), pr(3, false, 100)]);
  equal(best.pairs[0].control, pr(3).commit);
});

test("match on repo, source and existing-test scope, files and churn before counting reviewed outcomes", () => {
  const a = pr(1, true, 100, ["product", "defect"]),
    b = pr(2, false, 200, ["defect"]);
  const r = analyze([a, b]);
  equal(r.primary.product.weakOnly, 1);
  equal(r.primary.defect.both, 1);
  equal(r.sensitivity.tighter.pairs, 0);
  for (const change of [
    { repo: "other/repo" },
    { sourceFiles: 0, sourceLines: 0 },
    { testFiles: 3, sourceFiles: 1 },
    { testLines: 21 },
    { files: 9 },
    { lines: 201 },
    { blocking: "otherBlocking" },
    { addedTestFiles: 1 },
    { testFiles: 0, testLines: 0 },
  ]) {
    equal(analyze([a, { ...b, ...change }]).primary.pairs, 0);
  }
  equal(analyze([a, { ...b, addedTestFiles: 1 }]).sensitivity.allowNewTests.pairs, 1);
  equal(analyze([a, { ...b, publisher: "agent" }]).sensitivity.samePublisher.pairs, 0);
  equal(analyze([a, { ...b, lines: 2300 }]).sensitivity.sourceAndTestLines.pairs, 1);
  equal(analyze([{ ...a, testLines: 0 }, b]).primary.pairs, 0);
  equal(analyze([]).primary.defect.difference, null);
  throws(() => analyze([a, a]));
  throws(() => analyze([a, { ...b, commit: a.commit }]));
  throws(() => analyze([{ ...b, observed: ["product"] }]));
});

test("paired exact inference handles ties, zero cells and both asymmetric tails", () => {
  deepEqual(discordance(0, 0), { p: null, odds: null, interval95: null });
  const v = discordance(6, 0);
  ok(Math.abs(v.p - 0.03125) < 1e-10);
  equal(v.interval95.high, null);
  const low = Math.pow(0.025, 1 / 6);
  ok(Math.abs(v.interval95.low - low / (1 - low)) < 1e-10);
  equal(discordance(0, 6).interval95.low, 0);
  ok(Math.abs(discordance(0, 6).interval95.high - 1 / v.interval95.low) < 1e-10);
  ok(Math.abs(discordance(7, 1).p - 18 / 256) < 1e-10);
  equal(discordance(2, 2).odds, 1);
  ok(Math.abs(discordance(900, 900).p - 1) < 1e-8);
});
