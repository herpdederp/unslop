import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compare, ledger, worksheet } from "../src/study/compare.js";
import { paired, unit } from "../src/study/paired.js";
import { behavior } from "../src/review/behavior.js";
import { project } from "../src/review/project.js";
import { execution, fixture, spec, suite, weaker } from "./review-fixture.js";

const sample = () => ledger.parse(JSON.parse(readFileSync("examples/review/comparison.json", "utf8")));

test("task comparisons charge all attempts and preserve metric-specific denominators", () => {
  const result = compare(sample());
  const pair = result.pairs[0]!;
  assert.equal(pair.matched, 2);
  const m = pair.measures;
  assert.equal(m.usdPerSuccess!.left.value, 6);
  assert.equal(m.usdPerSuccess!.right.value, 4);
  assert.equal(m.usdPerSuccess!.delta, -2);
  assert.equal(m.reviewMinutes!.left.value, 10);
  assert.equal(m.reviewMinutes!.right.value, 5);
  assert.equal(m.defects30d!.pairs, 1);
  assert.equal(m.defects30d!.delta, -1);
  assert.equal(m.rework30d!.delta, -1);
  assert.equal(m.unnecessaryLines!.delta, -5);
  assert.equal(m.protectionLost!.delta, null);
  assert.equal(m.successRate!.left.value, 0.5);
  assert.equal(m.reviewMinutes!.interval95, null);
  assert.equal(result.summaries[0]!.measures.defects30d!.missing, 1);
  assert.equal(result.summaries[0]!.attempts, 4);
});

test("unobserved follow-up, missing spend and zero successful tasks remain unknown", () => {
  const data = sample();
  data.runs[0]!.followUp!.through = "2026-10-22T00:00:00Z";
  data.runs[0]!.attempts![0]!.usd = null;
  data.runs[2]!.producer = null;
  data.runs[1]!.result = "failed";
  data.runs[3]!.result = "abandoned";
  const r = compare(data);
  assert.equal(r.unattributed, 1);
  assert.equal(r.pairs[0]!.unmatchedRight, 1);
  assert.equal(r.pairs[0]!.measures.defects30d!.pairs, 0);
  assert.equal(r.pairs[0]!.measures.usdPerSuccess!.pairs, 0);
  assert.equal(r.summaries[1]!.measures.usdPerSuccess!.value, null);
});

test("independent reviews and 30 day cutoffs reject invalid labels and count one root once", () => {
  const data = sample();
  const first = data.runs[0]!,
    f = first.followUp!;
  f.defects!.push({ ...f.defects![0]! });
  f.defects!.push({ ...f.defects![0]!, root: "late", at: "2026-10-31T00:00:01Z" });
  f.rework![0]!.at = "2026-10-31T00:00:00Z";
  assert.equal(compare(data).pairs[0]!.measures.defects30d!.left.value, 1);
  assert.equal(compare(data).pairs[0]!.measures.rework30d!.left.value, 1);
  f.rework![0]!.at = "2026-10-31T00:00:01Z";
  assert.equal(compare(data).pairs[0]!.measures.rework30d!.left.value, 0);
  f.by = "A";
  assert.throws(() => compare(data), /independent/);
  f.by = "judge";
  f.through = "2026-12-02T00:00:00Z";
  assert.throws(() => compare(data), /follow-up-window/);
  f.through = "2026-10-10T00:00:00Z";
  assert.throws(() => compare(data), /outside-observation/);
  f.through = "2026-11-01T00:00:00Z";
  first.growth!.by = "B";
  assert.throws(() => compare(data), /growth/);
});

test("producers must be versioned, comparable, and assigned to distinct tasks", () => {
  const data = sample();
  data.runs[1]!.base = "a".repeat(39) + "f";
  assert.throws(() => compare(data), /incomparable/);
  data.match = "matched";
  assert.throws(() => compare(data), /match-block/);
  data.runs.forEach((r) => (r.block = r.task));
  assert.equal(compare(data).pairs[0]!.matched, 2);
  data.runs[0]!.band = "large";
  assert.throws(() => compare(data), /incomparable/);
  data.runs[0]!.band = "small";
  data.runs.push({ ...data.runs[1]!, block: "more" });
  assert.throws(() => compare(data), /duplicate-task/);
  data.runs.pop();
  data.producers[0]!.version = "";
  assert.throws(() => compare(data));
});

test("regression loss requires the same fault set, baseline tests, execution context and actual commits", (t) => {
  const f = fixture(t);
  const data = sample();
  const reports = data.runs.slice(0, 2).map((r, i) => {
    f.write(spec, i === 0 ? weaker : suite.replace("toBe", "toEqual"));
    r.head = f.commit();
    r.base = f.base;
    const report = behavior(project(f.repo, f.base, r.head), { execution: execution() });
    r.behavior = report.fingerprint;
    return report;
  });
  const metric = compare(data, reports).pairs[0]!.measures.protectionLost!;
  assert.equal(metric.pairs, 1);
  assert.equal(metric.left.value, 1);
  assert.equal(metric.right.value, 0);
  assert.throws(() => compare(data), /missing-behavior/);
  const row = data.runs[1]!;
  const alternate = behavior(project(f.repo, f.base, row.head!), {
    execution: execution(),
    faults: [{ path: "src/policy.ts", from: "18", to: "17" }],
    limit: 1,
  });
  row.behavior = alternate.fingerprint;
  assert.equal(compare(data, [reports[0], alternate]).pairs[0]!.measures.protectionLost!.pairs, 0);
  row.head = f.base;
  assert.throws(() => compare(data, [reports[0], alternate]), /commit-mismatch/);
});

test("a template imports only direct versioned attribution and invents no missing measurements", () => {
  const commits = ["direct", "inferred", "direct", "direct"].map((factoryConfidence, i) => ({
    commit: String(i).repeat(40),
    parent: "f".repeat(40),
    factoryConfidence,
    committedAt: "2026-01-01T00:00:00Z",
    factory: { id: "worker", version: i === 2 ? null : "v1", scope: i === 3 ? "publisher" : "factory" },
  }));
  const data = worksheet({ commits }, "sample/repo", "2026-03-01T00:00:00Z");
  assert.throws(() => worksheet({ commits }, "sample/repo", "2025-12-31T23:59:59Z"), /task-after-cutoff/);
  assert.equal(data.producers.length, 1);
  assert.equal(compare(data).unattributed, 3);
  assert.ok(data.runs.every((r) => !r.attempts && !r.followUp && !r.growth && !r.result));
});

test("paired intervals resample both arms together at repository level and are reproducible", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    repository: "r" + (i % 5),
    left: unit(i),
    right: unit(i + 3),
  }));
  const r = paired(rows);
  assert.equal(r.delta, 3);
  assert.deepEqual(r.interval95, [3, 3]);
  assert.deepEqual(paired(rows), r);
  assert.equal(paired(rows.slice(0, 19)).interval95, null);
  assert.equal(paired(rows.map((row) => ({ ...row, repository: "same" }))).interval95, null);
});
