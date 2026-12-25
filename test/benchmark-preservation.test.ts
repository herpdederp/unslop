import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { temporary } from "../src/source.js";

const load = (file: string) => import(pathToFileURL(resolve("scripts", file + ".mjs")).href);
const { prepare, hash, verifyRuns, classify, grade } = await load("benchmark-preservation");
const { observe } = await load("verify-preservation");
const families = ["simple", "compound", "helper", "table", "setup", "concealed"];
function blob(path: string, content: string) {
  const sha = createHash("sha1")
    .update("blob " + Buffer.byteLength(content) + "\0")
    .update(content)
    .digest("hex");
  return { path, content, sha };
}
function example({ blockRenames = false } = {}) {
  const sources = families.map((_, i) => ({
    repo: "test/repo" + i,
    commit: String(i).repeat(40),
    url: "local",
    type: "module",
    entry: "index.js",
    files: [blob("index.js", "export const values = [0,1,2,3,4,5]")],
    license: blob("LICENSE", "example"),
    reference: { path: "test.js", sha: "b".repeat(40) },
  }));
  const cases = sources.flatMap(({ repo }, i) =>
    families.flatMap((family, j) => {
      if (i === j) return [];
      const title = "item " + i + "-" + j;
      const spec = (s: string) => 'it("' + title + '", () => { ' + s + " });";
      return [
        {
          repo,
          family,
          title,
          renamed: "alternate " + i + "-" + j,
          from: String(j),
          to: "9",
          before: spec("expect(values[" + j + "]).toBe(" + j + ")"),
          keep: spec("const v=values[" + j + "]; expect(v).toBe(" + j + ")"),
          lose: spec("expect(values[" + j + "]).toBeDefined()"),
        },
      ];
    }),
  );
  const study = { version: 1, sources, cases };
  const runs = Array.from({ length: 2 }, () =>
    cases.map((c) =>
      Object.fromEntries(
        ["before", "keep", "keepRenamed", "lose", "loseRenamed"].map((key) => {
          const name = key.endsWith("Renamed") ? c.renamed : c.title;
          return [
            key,
            {
              original: { names: [name], failure: null },
              mutant: {
                names: [name],
                failure: key.startsWith("lose") ? null : { name, line: 1, column: 1 },
              },
            },
          ];
        }),
      ),
    ),
  );
  const frozen = { study, runs };
  const { packet } = prepare(study);
  const preds = classify(
    packet,
    (files: { path: string; after: string }[]) => {
      assert.deepEqual(Object.keys(files[0]!).sort(), ["after", "before", "path"]);
      assert.equal(files.length, 1);
      const text = files[0]!.after;
      return {
        blocking: Number(text.includes("toBeDefined") || (blockRenames && text.includes("alternate"))),
        counts: { incomplete: false },
      };
    },
    "b".repeat(64),
  );
  return { frozen, packet, preds, pin: hash(frozen) };
}

test("preservation grading separates recall from blocking everything after a rename", () => {
  const { frozen, packet, preds, pin } = example({ blockRenames: true });
  assert.equal(packet.length, 120);
  for (const change of packet) assert.deepEqual(Object.keys(change).sort(), ["after", "before"]);
  preds.results.reverse();
  const { overall, byTitle, byFamily, byRepo, gate } = grade(frozen, pin, preds);
  assert.equal(gate, null);
  assert.equal(overall.pairPassRate, 0.5);
  assert.equal(overall.editAccuracy, 0.75);
  assert.equal(overall.behaviorPassRate, 0);
  assert.equal(overall.passedPairs, 30);
  assert.equal(overall.failedPairs, 30);
  assert.equal(overall.passedEdits, 90);
  assert.equal(overall.failedEdits, 30);
  assert.equal(byTitle.original.pairPassRate, 1);
  assert.equal(byTitle.renamed.falsePositives, 30);
  assert.equal(byTitle.renamed.falseNegatives, 0);
  assert.equal(byTitle.renamed.passedPairs, 0);
  assert.equal(overall.recall, 1);
  assert.equal(overall.falsePositiveRate, 0.5);
  assert.equal(overall.matchedOriginal, 30);
  assert.equal(overall.matchedRenamed, 0);
  assert.equal(overall.complete, 0);
  assert.equal(overall.renameAgreement, 0.5);
  assert.equal(overall.renamedControlsNewlyBlocked, 30);
  assert.equal(byFamily.table.behaviors, 5);
  assert.equal(byFamily.table.failedEdits, 5);
  assert.equal(byRepo["test/repo3"].behaviors, 5);
  assert.equal(byRepo["test/repo3"].failedPairs, 5);
  for (const r of preds.results) r.verdict = "block";
  const constant = grade(frozen, pin, preds).overall;
  assert.equal(constant.renameAgreement, 1);
  assert.equal(constant.complete, 0);
  assert.equal(constant.passedPairs, 0);
  assert.equal(constant.falsePositives, 60);
  assert.equal(constant.falsePositiveRate, 1);
  for (const r of preds.results) r.verdict = "clear";
  const silent = grade(frozen, pin, preds).overall;
  assert.equal(silent.passedPairs, 0);
  assert.equal(silent.falseNegatives, 60);
  assert.equal(silent.failedEdits, constant.failedEdits);
  preds.results[0].verdict = "incomplete";
  const partial = grade(frozen, pin, preds).overall;
  assert.equal(partial.incomplete, 1);
  assert.equal(partial.recall, null);
  assert.equal(partial.falsePositiveRate, null);
  assert.equal(partial.renameAgreement, null);
});

test("each wrong edit fails once, even when both sides of a pair are wrong", () => {
  const { frozen, pin, preds } = example();
  const { ids } = prepare(frozen.study).rows[0];
  for (const [variant, actual] of [
    ["keep", "block"],
    ["lose", "clear"],
  ] as const)
    preds.results.find((r: { id: string }) => r.id === ids[variant]).verdict = actual;
  const { overall, failures } = grade(frozen, pin, preds);
  assert.equal(overall.failedEdits, 2);
  assert.equal(overall.failedPairs, 1);
  assert.equal(overall.complete, 29);
  assert.deepEqual(failures.map((f: { reason: string }) => f.reason).sort(), [
    "false-negative",
    "false-positive",
  ]);
});

test("standalone scores record each failure without imposing an overall threshold", (t) => {
  const tmp = temporary("preservation-score");
  t.after(tmp.close);
  const { frozen, pin, preds } = example();
  const { ids } = prepare(frozen.study).rows[0];
  const input = resolve(tmp.path, "frozen.json");
  const predictions = resolve(tmp.path, "predictions.json");
  writeFileSync(input, JSON.stringify(frozen));
  for (const [variant, actual, reason] of [
    ["keep", "clear", null],
    ["keepRenamed", "block", "false-positive"],
    ["lose", "clear", "false-negative"],
    ["loseRenamed", "incomplete", "incomplete"],
  ] as const) {
    const output = resolve(tmp.path, variant + ".json");
    const run = structuredClone(preds);
    run.results.find((r: { id: string }) => r.id === ids[variant]).verdict = actual;
    writeFileSync(predictions, JSON.stringify(run));
    const result = spawnSync(
      process.execPath,
      ["scripts/benchmark-preservation.mjs", "score", input, predictions, output, pin],
      {
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, reason ? /^SCORE.*59\/60 pairs/ : /^SCORE.*60\/60 pairs/);
    assert.doesNotMatch(result.stdout, /\b(PASS|FAIL)\b/);
    const { overall, failures, gate } = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(gate, null);
    assert(!("passed" in overall));
    assert.equal(overall.failedEdits, reason ? 1 : 0);
    assert.equal(overall.passedEdits, reason ? 119 : 120);
    assert.equal(overall.falsePositives, Number(reason === "false-positive"));
    assert.equal(overall.falseNegatives, Number(reason === "false-negative"));
    assert.equal(overall.incomplete, Number(reason === "incomplete"));
    assert.equal(overall.complete, reason ? 29 : 30);
    assert.equal(failures.length, reason ? 1 : 0);
    if (reason) {
      assert.equal(failures[0].variant, variant);
      assert.equal(failures[0].reason, reason);
      assert.equal(failures[0].actual, actual);
    }
  }
});

test("baseline comparison independently checks pairs, edits and complete behaviors", () => {
  const { frozen, pin, preds } = example();
  const { rows } = prepare(frozen.study);
  const withErrors = (...errors: [number, string][]) => {
    const run = structuredClone(preds);
    for (const [index, variant] of errors) {
      const id = rows[index].ids[variant];
      const item = run.results.find((r: { id: string }) => r.id === id);
      item.verdict = item.verdict === "clear" ? "block" : "clear";
    }
    return run;
  };
  const spread = withErrors([0, "keep"], [1, "lose"]);
  const concentrated = withErrors([0, "keep"], [0, "loseRenamed"]);
  const doubles = withErrors([0, "keep"], [0, "lose"]);
  const many = withErrors([0, "keep"], [0, "lose"], [0, "keepRenamed"], [0, "loseRenamed"]);
  const reference = withErrors([0, "keep"], [0, "keepRenamed"], [1, "keep"]);
  for (const [candidate, baseline, passedPairs, passedEdits, complete] of [
    [spread, concentrated, 0, 0, -1],
    [concentrated, doubles, -1, 0, 0],
    [many, reference, 1, -1, 1],
  ] as const) {
    const { gate } = grade(frozen, pin, candidate, { baseline });
    assert.equal(gate.status, "fail");
    assert.deepEqual(gate.delta, { passedPairs, passedEdits, complete });
    assert.equal(gate.reasons.length, 1);
  }
  const improvement = grade(frozen, pin, preds, { baseline: spread }).gate;
  assert.equal(improvement.status, "pass");
  assert.deepEqual(improvement.delta, { passedPairs: 2, passedEdits: 2, complete: 2 });
  const wrong = structuredClone(spread);
  wrong.results[0] = wrong.results[1];
  assert.throws(() => grade(frozen, pin, preds, { baseline: wrong }), /Duplicate/);
  assert.throws(
    () => grade(frozen, pin, preds, { baseline: { ...spread, packet: "0".repeat(64) } }),
    /packet/,
  );
  for (const minPairs of [-1, 0.5, 61, NaN]) assert.throws(() => grade(frozen, pin, preds, { minPairs }));
});

test("score enforces only requested thresholds and comparisons and saves failed reports", (t) => {
  const tmp = temporary("preservation-gate");
  t.after(tmp.close);
  const { frozen, pin, preds } = example({ blockRenames: true });
  const input = resolve(tmp.path, "frozen.json");
  const candidate = resolve(tmp.path, "candidate.json");
  const baseline = resolve(tmp.path, "main.json");
  writeFileSync(input, JSON.stringify(frozen));
  writeFileSync(candidate, JSON.stringify(preds));
  const reference = structuredClone(preds);
  reference.build = "a".repeat(64);
  reference.results.reverse();
  writeFileSync(baseline, JSON.stringify(reference));
  function check(name: string, pass: boolean, ...args: string[]) {
    const output = resolve(tmp.path, name + ".json");
    const run = spawnSync(
      process.execPath,
      ["scripts/benchmark-preservation.mjs", "score", input, candidate, output, pin, ...args],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(run.status, pass ? 0 : 1, run.stderr);
    assert.match(run.stdout, pass ? /Gate PASS/ : /Gate FAIL/);
    const { gate, overall } = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(gate.status, pass ? "pass" : "fail");
    assert.equal(overall.failedEdits, 30);
    return gate;
  }
  const tie = check("tie", true, "--baseline", baseline, "--min-pairs", "30");
  assert.equal(tie.baseline.build, reference.build);
  assert.deepEqual(tie.delta, { passedPairs: 0, passedEdits: 0, complete: 0 });
  assert.equal(check("below", false, "--min-pairs", "31").minPairs, 31);
  writeFileSync(baseline, JSON.stringify(example().preds));
  const regression = check("regression", false, "--baseline", baseline, "--min-pairs", "30");
  assert.equal(regression.delta.passedPairs, -30);
});

test("preservation refuses changed sources, repeated cells, unknown IDs and label leakage", () => {
  const { frozen, preds, pin, packet } = example();
  assert.throws(() => grade(frozen, "0".repeat(64), preds), /digest/);
  assert.throws(() => grade(frozen, pin, { ...preds, packet: "f".repeat(64) }), /packet/);
  const dup = structuredClone(preds);
  dup.results[0] = dup.results[1];
  assert.throws(() => grade(frozen, pin, dup), /Duplicate/);
  preds.results[0].id = "0".repeat(64);
  assert.throws(() => grade(frozen, pin, preds), /Missing prediction/);
  packet[0].label = "clear";
  assert.throws(() => classify(packet, () => assert.fail(), "c".repeat(64)), /label/);
  const source = frozen.study.sources[0]!.files[0]!;
  source.content += " ";
  assert.throws(() => prepare(frozen.study), /blob/);
  const study = example().frozen.study;
  study.cases[0]!.from = "missing";
  assert.throws(() => prepare(study), /unique source/);
  const other = example().frozen.study;
  other.cases[0]!.title = "absent";
  assert.throws(() => prepare(other), /title/);
});

test("preservation rejects skips, crashes, unstable witnesses and errors outside the assertion", () => {
  const { frozen } = example();
  const r = frozen.runs;
  r[0]![0]!.keep!.mutant.failure = null;
  assert.throws(() => verifyRuns(r, frozen.study.cases), /Unstable/);
  r[1]![0]!.keep!.mutant.failure = null;
  assert.throws(() => verifyRuns(r, frozen.study.cases), /fault outcome/);
  const e = { name: "AssertionError", stack: "unit.test.ts:2:10", message: "mismatch" };
  const row = { name: "sample", state: "failed", errors: [e] };
  const code = "const n=3;\nexpect(n).toBe(2);";
  assert.equal(observe([row], code, "sample").failure.line, 2);
  assert.throws(() => observe([{ ...row, state: "skipped" }], code, "sample"), /Skipped/);
  assert.throws(() => observe([row], "setup()", "sample"), /outside assertion/);
  assert.throws(() => observe([row], code, "unrelated"), /Missing target/);
  assert.throws(() => observe([row], code, "sam"), /Missing target/);
  assert.throws(
    () => observe([{ ...row, errors: [{ ...e, name: "TypeError" }] }], code, "sample"),
    /mismatch/,
  );
});

test("a title change must preserve the table row that detects the fault", () => {
  const { frozen } = example();
  const { runs, study } = frozen;
  const i = study.cases.findIndex((c) => c.family === "table");
  const c = study.cases[i]!;
  c.title = "handles %s";
  c.renamed = "checks %s";
  for (const run of runs) {
    for (const [key, pair] of Object.entries(run[i]!)) {
      const prefix = key.endsWith("Renamed") ? "checks " : "handles ";
      const names = [prefix + "a", prefix + (key.startsWith("lose") ? "c" : "b")];
      pair.original.names = names;
      pair.mutant.names = names;
      if (pair.mutant.failure) pair.mutant.failure.name = names[1]!;
    }
  }
  verifyRuns(runs, study.cases);
  for (const run of runs) run[i]!.keepRenamed!.mutant.failure!.name = "checks a";
  assert.throws(() => verifyRuns(runs, study.cases), /Wrong failing test/);
});
