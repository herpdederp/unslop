import assert from "node:assert/strict";
import { test } from "node:test";

// Exercise the public replay code. A custom URL points from dist/test
// to the original ES modules, just as the benchmark command does.
const script = (name: string) =>
  import(new URL("../../scripts/token-" + name + ".mjs", import.meta.url).href);
const { compareQueues } = await script("compare");
const { primary, methods, positions, focus } = await script("renew-report");
const { fixedLists } = await script("corroborate");
const { changeScores } = await script("regions");

function group(repo: string, positive: number) {
  return Array.from({ length: 10 }, (_, i) => {
    const scores: Record<string, number> = Object.fromEntries((methods as string[]).map((k) => [k, i]));
    scores.lines = 10;
    scores.tokenChanges = -i;
    return {
      commit: repo + "-" + i,
      repo,
      positive: i === positive,
      product: i === positive && positive === 0,
      scores,
    };
  });
}
const pair = ["tokenChanges", "tokenBaseline"];

test("budget comparisons keep every project and count the cases gained and lost", () => {
  const groups = [group("a", 0), group("b", 9), group("c", -1)];
  const { summary: s } = compareQueues(groups, pair, ["tokenChanges"]);
  assert.equal(s.repositories, 3);
  assert.equal(s.cases, 2);
  assert.equal(s.opened, 3);
  assert.equal(s.budget, 30);
  assert.equal(s.stats.tokenChanges.hits, 1);
  assert.equal(s.stats.tokenBaseline.hits, 1);
  assert.equal(s.stats.tokenChanges.product, 1);
  assert.equal(s.stats.tokenBaseline.product, 0);
  const diff = s.comparisons["tokenChanges-tokenBaseline"];
  assert.equal(diff.gained, 1);
  assert.equal(diff.lost, 1);
  assert.equal(diff.wins, 1);
  assert.equal(diff.losses, 1);
  assert.equal(diff.recall.blocks, 2);
  assert.deepEqual(diff.leaveOneOut, [-1, 1]);
  assert.equal(diff.recall.difference, 0);
});

test("changing every outcome cannot change the selected reviews or line costs", () => {
  const before = group("x", 2);
  before[0]!.scores.lines = 1500;
  const after = before.map((r) => ({ ...r, positive: !r.positive, product: false }));
  const a = compareQueues([before], pair, ["tokenChanges"]).summary;
  const b = compareQueues([after], pair, ["tokenChanges"]).summary;
  assert.equal(a.opened, 1);
  assert.equal(a.stats.tokenChanges.lines, 10);
  for (const key of pair) {
    assert.equal(a.stats[key].selectedSha256, b.stats[key].selectedSha256);
    assert.equal(a.stats[key].lines, b.stats[key].lines);
    assert.equal(a.stats[key].hits + b.stats[key].hits, 1);
  }
  const mixed = group("a", 5);
  mixed[0]!.repo = "other";
  assert.throws(() => compareQueues([mixed], pair, ["tokenChanges"]));
  assert.throws(() => compareQueues([before], [...pair, "tokenBaseline"], ["tokenChanges"]));
});

test("report direct window contrasts separately from the change tokenizer decision", () => {
  const a = group("a", 0);
  for (const [i, r] of a.entries()) {
    r.scores.rawBpe = -i;
    r.scores.tfidfHistory = -i;
  }
  const result = primary([a]);
  for (const key of ["rawBpe-bpeCount", "rawBpe-bpeChars", "tfidfHistory-frequencyTfIdf"]) {
    const delta = result.comparisons[key];
    assert.equal(delta.gained, 1);
    assert.equal(delta.lost, 0);
    assert.equal(delta.recall.difference, 1);
  }
  assert(result.decision.every((s: { bases: string[] }) => !s.bases.includes("rawBpe")));
});

test("zero at the lower endpoint fails and prevents a later claim", () => {
  const samples = [group("a", 0), group("b", 0)];
  const first = primary(samples);
  assert.equal(first.decision[0].decision, "pass");
  assert.equal(first.decision[4].decision, "pass");
  for (const item of samples[0]!) item.scores.tokenBaseline = item.scores.tokenChanges!;
  const updated = primary(samples);
  assert.equal(updated.comparisons["tokenChanges-tokenBaseline"].recall.low, 0);
  assert.equal(updated.decision[0].decision, "failed");
  assert.equal(updated.decision[1].decision, "descriptive");
  assert.equal(updated.decision[4].decision, "descriptive");
  assert.equal(updated.comparisons["tokenChanges-changeAny"].recall.low, 1);
  assert.equal(positions(samples).position.values.tokenChanges, 0.1);
});

test("alternate case definitions score the identical backlog", () => {
  const rows = [group("a", 0), group("b", 9)];
  const summary = primary(rows);
  const sets = { accepted: new Set(["a-0", "b-9"]), repair: new Set(["b-9"]), none: new Set() };
  const alt = fixedLists(rows, sets, summary);
  assert.equal(alt.repair.hits.tokenChanges, 0);
  assert.equal(alt.repair.hits.tokenBaseline, 1);
  assert.equal(alt.repair.pairs["tokenChanges-tokenBaseline"].recall.difference, -1);
  assert.equal(alt.none.pairs["tokenChanges-tokenBaseline"].recall.difference, null);
  summary.stats[focus[0]].selectedSha256 = "mismatch";
  assert.throws(() => fixedLists(rows, sets, summary));
});

test("the count substitutions remove the intended token signals", () => {
  const area = {
    regions: 2,
    actionRegions: 1,
    repeatedActionRegions: 1,
    repeatedRegions: 2,
    clipped: false,
  };
  const input = { counts: { "edit.words": 200, "edit.source": 2, "tests.lines": 18 } };
  const a = changeScores(input, area);
  const b = changeScores(
    {
      counts: {
        ...input.counts,
        "edit.task": 3,
        "add.sub": 4,
        "tests.distinct": 8,
        "past.op.nearest": 0.3,
      },
    },
    area,
  );
  assert.notEqual(a.tokenChanges, b.tokenChanges);
  assert.equal(a.changeWords, b.changeWords);
  assert.equal(a.changeLength, b.changeLength);
  assert.notEqual(a.changeTestWords, b.changeTestWords);
  const c = changeScores(input, { ...area, repeatedActionRegions: 0 });
  assert.equal(a.changeAny, c.changeAny);
  assert.notEqual(a.tokenChanges, c.tokenChanges);
  const d = changeScores({ counts: { ...input.counts, "past.title.nearest": 0.75 } }, area);
  assert.notEqual(a.changeWords, d.changeWords);
  assert.equal(a.changeSizeWords, d.changeSizeWords);
});

test("queue combinations are project-local, use midranks and ignore every label", async () => {
  const { midranks, combine, augment } = await script("augment");
  assert.deepEqual([...midranks([4, -2, 4, 0])], [0.75, 0.125, 0.75, 0.375]);
  assert.deepEqual([...midranks([9, 9, 9])], [0.5, 0.5, 0.5]);
  assert.throws(() => midranks([0, NaN]));
  const rows = group("a", 0);
  const first = combine(rows, "tokenRules");
  const second = combine(
    rows.map((r) => ({ ...r, positive: false, product: false })),
    "tokenRules",
  );
  for (const [i, r] of first.entries()) {
    assert.equal(r.scores["plus-tokenChanges"], 0.5);
    assert.equal(r.scores["plus-changeWords"], r.scores.reference);
    assert.deepEqual(r.scores, second[i].scores);
  }
  const panels = [rows, group("b", 9)];
  const result = augment(panels);
  const original = primary(panels);
  for (const [name, value] of Object.entries(result) as [
    string,
    { stats: Record<string, { selectedSha256: string }> },
  ][]) {
    assert.deepEqual(value.stats.original, original.stats[name]);
    assert.equal(value.stats.reference!.selectedSha256, value.stats["plus-changeWords"]!.selectedSha256);
  }
});

test("match actual detector alerts, including projects with none and expensive top scores", async () => {
  const { flags } = await script("renew-report");
  const a = group("a", 0),
    b = group("b", 9);
  for (const r of [...a, ...b])
    for (const k of ["blocked", "calibrated", "weakened", "growth"]) r.scores[k] = 0;
  a[9]!.scores.blocked = 1;
  a[8]!.scores.blocked = 1;
  a[1]!.scores.lines = 1000;
  a[7]!.scores.weakened = 1;
  const { blocked, calibrated, weakened } = flags([a, b]);
  assert.equal(blocked.flaggingProjects, 1);
  assert.equal(blocked.reachableCases, 1);
  assert.equal(blocked.cases, 2);
  assert.equal(blocked.opened, 2);
  assert.equal(blocked.budget, 20);
  assert(blocked.comparisons["rawBpe-blocked"]);
  assert(blocked.comparisons["tfidfHistory-frequencyTfIdf"]);
  assert.equal(blocked.stats.blocked.hits, 0);
  assert.equal(blocked.stats.tokenChanges.hits, 1);
  assert.equal(blocked.stats.tokenChanges.lines, 20);
  assert.equal(weakened.opened, 1);
  assert.equal(calibrated.opened, 0);
  assert.equal(calibrated.stats.tokenChanges.lines, 0);
  a[0]!.scores.growth = 2;
  assert.throws(() => flags([a, b]));
});

const { draw, inspectReport } = await script("inspect");

test("blind sample requires the same repair and a test increase, and excludes ambiguous links", () => {
  const id = (n: number) => n.toString(16).padStart(40, "0");
  const owners = new Map(Array.from({ length: 12 }, (_, i) => [id(i), { repo: "a", mentioned: i < 3 }]));
  const fixes = Array.from({ length: 12 }, (_, i) => ({
    repo: "a",
    repair: id(100 + i),
    origins: [id(i)],
    before: i === 3 ? null : 3,
    after: i === 4 ? 2 : 4,
  }));
  const named = [
    { commit: id(0), repair: id(100) },
    { commit: id(1), repair: id(105) },
  ];
  const partial = draw(owners, named, fixes.slice(0, 6));
  assert.deepEqual(partial.map((r: { commit: string }) => r.commit).sort(), [id(0), id(5)]);
  assert.equal(partial.find((r: { commit: string }) => r.commit === id(0)).group, "named");
  const extra = [...fixes, { ...fixes[5]!, repair: id(133) }, { ...fixes[8]!, origins: [id(5)] }];
  const all = draw(owners, named, extra);
  assert.equal(all.length, 5);
  for (const k of ["commit", "repair"])
    assert.equal(new Set(all.map((r: Record<string, string>) => r[k])).size, 5);
  assert.deepEqual(draw(owners, named, extra.toReversed()), all);
});

test("source inspection keeps the original queue and rejects reordered or altered decisions", () => {
  const groups = [group("a", 0), group("b", 9)];
  const main = primary(groups);
  const cases = [
    { repo: "a", commit: "a-0", repair: "fix1", group: "unmentioned" },
    { repo: "b", commit: "b-9", repair: "fix2", group: "named" },
  ];
  const ledger = cases.map((r, i) => ({
    ...r,
    status: i === 0 ? "regression" : "prior",
    reason: "Example test",
  }));
  const counts = inspectReport(groups, main, cases, ledger);
  assert.equal(counts.unmentioned.introduced.hits.tokenChanges, 1);
  assert.equal(counts.named.introduced.total, 0);
  assert.equal(counts.named.prior.hits.tokenBaseline, 1);
  assert.throws(() => inspectReport(groups, main, cases, ledger.toReversed()));
  assert.throws(() => inspectReport(groups, main, cases, [ledger[0], { ...ledger[1], status: "skip" }]));
  main.stats.tokenChanges.selectedSha256 = "wrong";
  assert.throws(() => inspectReport(groups, main, cases, ledger));
});

const { signature, trainingIndex, report: overlapReport } = await script("overlap");

test("the leakage check covers identical BPE input sets even after renaming or repetition", () => {
  const vocabulary = new Set([7, 9, 0xffffffff]);
  const mark = (pairs: number[], source: string | null = null, text: string | null = null) =>
    signature(
      { bpe: new Uint32Array(pairs), fingerprint: source, profile: { fingerprint: text } },
      vocabulary,
    );
  const index = trainingIndex();
  const x = mark([0xffffffff, 1, 7, 2, 5, 1], "source", "other");
  const y = mark([7, 4, 0xffffffff, 2, 6, 1]);
  assert.equal(x.used, 2);
  assert.equal(x.terms, y.terms);
  index.add("s", x);
  index.add("empty", mark([]));
  assert.deepEqual(index.match("n", mark([])), { source: false, text: false, terms: false });
  assert.deepEqual(index.match("n", y), { source: false, text: false, terms: true });
  assert.deepEqual(index.match("n", mark([7, 1], "source")), { source: true, text: false, terms: false });
  assert.deepEqual(index.match("n", mark([9, 1], null, "other")), {
    source: false,
    text: true,
    terms: false,
  });
  assert.throws(() => index.match("s", y));
  assert.throws(() => index.add("s", y));
});
test("recompute budgets after removing repeated patches and earlier feature sets", () => {
  const data = [group("a", 0), group("b", 1)].map((g) =>
    g.map((row, i) => ({
      ...row,
      overlap: { source: false, text: false, terms: i === 0, any: i === 0, unseen: i === 1 },
    })),
  );
  const out = overlapReport(data);
  assert.deepEqual(out.statistics.terms, { changes: 2, cases: 1 });
  assert.equal(out.disjoint.changes, 18);
  assert.equal(out.disjoint.cases, 1);
  assert.equal(out.disjoint.opened, 0); // nine changes per project, ten lines each
  assert.equal(out.covered.changes, 2);
  assert.equal(out.covered.budget, 2);
});
