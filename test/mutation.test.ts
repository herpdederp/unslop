import test from "node:test";
import assert from "node:assert/strict";
import { digest, type Tree } from "../src/core.js";
import {
  changedRanges,
  investigateTest,
  mutationSummary,
  readMutation,
  scopeMutation,
  strykerConfig,
  type CleanupRun,
} from "../src/analysis/mutation.js";
import { confirmTest, nomination, readSample } from "../src/inspection/cleanup.js";
import { decide, evidencePurpose } from "../src/line/verdict.js";
import { evaluateCase } from "../src/worker/verify.js";
import { candidate, enrolled, doc, approve } from "./decisions.js";
import { key } from "./fixtures.js";

const production = "src/add.ts",
  testPath = "test/add.test.ts",
  name = testPath + " > adds";
const source: Tree = {
  [production]: "export const add = (a:number, b:number)=>a+b;\n",
  [testPath]:
    'import {test,expect} from "vitest";import {add} from "../src/add.js";test("adds",()=>{ expect(add(1,1)).toBe(2) })',
};
const sha = "c".repeat(40);
const scope = scopeMutation(source, [testPath], [], sha);
function measured(statuses: string[], attribution = true, covered = true) {
  return {
    files: {
      [production]: {
        mutants: statuses.map((status, i) => ({
          id: "m" + i,
          status,
          mutatorName: "ArithmeticOperator",
          replacement: "a-" + i,
          location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
          testsCompleted: 2,
          ...(attribution
            ? { coveredBy: covered ? ["1"] : [], killedBy: status === "Killed" ? ["1"] : [] }
            : {}),
        })),
      },
    },
    testFiles: { [testPath]: { tests: [{ name: "adds", id: "1" }] } },
  };
}
test("T4.scope · Git ranges, repeatable tree-seeded sample and full imported targets over budget", () => {
  const ranges = changedRanges("src/many.ts", "@@ -0,0 +1,31 @@\n@@ -44,3 +44,0 @@\n@@ -49 +47 @@");
  assert.deepEqual(ranges, [
    { path: "src/many.ts", first: 1, last: 31 },
    { path: "src/many.ts", first: 47, last: 47 },
  ]);
  const many = {
    ...source,
    "src/many.ts": "return 1;\n".repeat(50),
    [production]: source[production]!.repeat(36),
  };
  const mandatory = scopeMutation(many, [testPath, "src/many.ts"], ranges, sha);
  assert.equal(mandatory.mandatory[0]?.path, production);
  assert.ok(mandatory.mandatory[0]!.last > 25);
  assert.deepEqual(mandatory.chosen, mandatory.mandatory);
  const options = Array.from({ length: 50 }, (_, i) => ({
    path: "src/many.ts",
    first: i + 1,
    last: i + 1,
  }));
  const sample = scopeMutation(many, ["src/many.ts"], options, sha);
  assert.equal(sample.chosen.length, 25);
  assert.deepEqual(sample.chosen, scopeMutation(many, ["src/many.ts"], [...options].reverse(), sha).chosen);
  assert.notDeepEqual(sample.chosen, scopeMutation(many, ["src/many.ts"], options, "e".repeat(40)).chosen);
  const config = strykerConfig(mandatory);
  assert.equal(config.incremental, false);
  assert.equal(config.disableBail, true);
  assert.equal(config.coverageAnalysis, "perTest");
  const summary = mutationSummary(
    readMutation(mandatory, measured(Array(36).fill("Killed")), "batch"),
    sha,
    "High",
    [name],
  );
  assert.equal(summary.executions, 36);
  assert.equal(summary.overrun, 11);
  assert.equal(summary.testExecutions, 72);
});
test("T4.fresh · snapshot-only, dependency-only, replayed and interrupted runs cannot earn evidence", () => {
  const previous = readMutation(scope, measured(["Killed"]), "old");
  for (const path of ["test/add.snap", "package.json"]) {
    const tree = digest([source, path]).slice(0, 40);
    assert.equal(scopeMutation({ ...source, [path]: "{}" }, [path], [], tree).mutate.length, 0);
    assert.throws(() => mutationSummary(previous, tree, "Low", [name]), /stale/);
  }
  assert.throws(() => mutationSummary({ ...previous, incremental: true }, sha, "High", [name]), /stale/);
  assert.throws(
    () =>
      mutationSummary(previous, sha, "High", [name], [], {
        diff: "a",
        spec: "b",
        authors: [],
        execution: "new",
      }),
    /stale/,
  );
  const empty = mutationSummary(readMutation(scope, { files: {} }, "empty"), sha, "Low", [name]);
  assert.equal(empty.score, null);
  assert.equal(empty.reference, null);
  const interrupted = mutationSummary(
    readMutation(scope, measured(Array(6).fill("Killed")), "partial", false),
    sha,
    "High",
    [name],
  );
  assert.equal(interrupted.score, null);
  assert.equal(interrupted.attribution[0]?.reason, "incomplete run");
  const missing = mutationSummary(
    readMutation(scope, measured(Array(6).fill("Killed"), false), "test"),
    sha,
    "Low",
    [name],
  );
  assert.equal(missing.attribution[0]?.reason, "missing attribution");
  for (const n of [4, 5]) {
    const result = mutationSummary(
      readMutation(scope, measured(Array(n).fill("Survived")), "run"),
      sha,
      "Medium",
      [name],
    );
    assert.equal(result.attribution[0]?.outcome, n === 4 ? "unmeasured" : "zero-kill");
  }
});
test("T4.waivers · denominator includes timeouts and uncovered mutants, every exception is bound and independent", () => {
  const run = readMutation(
    scope,
    measured(["Killed", "Survived", "NoCoverage", "Timeout", "Killed", "CompileError", "Ignored"]),
    "test",
  );
  const binding = { diff: digest("diff"), spec: digest("spec"), authors: ["10"] };
  const waiver = (i: number) => ({
    id: run.mutants[i]!.id,
    diff: binding.diff,
    spec: binding.spec,
    reason: "equivalent behavior",
    reviewer: "20",
  });
  const one = mutationSummary(run, sha, "High", [name], [waiver(1)], binding);
  assert.equal(one.reference, 0.8);
  assert.equal(one.selected, 6);
  assert.equal(one.valid, 5);
  assert.deepEqual(one.counts, {
    killed: 2,
    survived: 0,
    uncovered: 1,
    timedOut: 1,
    invalid: 1,
    waived: 1,
    pending: 0,
  });
  assert.equal(one.denominator, 4);
  assert.equal(one.score, 0.5);
  assert.equal(one.requestReview, false);
  const two = mutationSummary(run, sha, "Medium", [name], [waiver(1), waiver(0)], binding);
  assert.equal(two.score, 1 / 3);
  assert.equal(two.reference, 0.6);
  assert.equal(two.requestReview, true);
  for (const changed of [
    { reviewer: "10" },
    { spec: "wrong" },
    { diff: "wrong" },
    { reason: " " },
    { id: waiver(5).id },
  ]) {
    assert.throws(
      () => mutationSummary(run, sha, "Low", [name], [{ ...waiver(1), ...changed }], binding),
      /waiver/,
    );
  }
});
test("T3/T4.mock · a test with no attributable production behavior requires separate evidence", async () => {
  const s = enrolled(2);
  const body =
    'import {vi,test,expect} from "vitest";import {add} from "../src/add.js";vi.mock("../src/add.js");test("adds",()=>expect(add(1,1)).toBe(2));';
  const after = { ...source, [testPath]: body },
    before = { [production]: source[production]! };
  const { ctx, b } = await candidate(s, before, after, { ...doc, declared_class: "test-addition" });
  const mutation = ctx.records.build!.checks.find((c) => c.check === "mutation")!;
  const mapped = scopeMutation(after, [testPath], [], b.tree);
  mutation.detail = readMutation(
    mapped,
    measured(Array(8).fill("Survived"), true, false),
    ctx.execution.id,
  );
  const assessment = decide(s, ctx, key);
  assert.equal(assessment.behavior.mutation!.attribution[0]?.outcome, "unmeasured");
  assert.ok(assessment.waiting.includes("separate-evidence/DOC-1"));
  const note = {
    criterion: "DOC-1",
    check: "adds",
    procedure: "Call the deployed interface",
    observation: "Returns two",
    reviewer: "20",
    tree: b.tree,
    passed: true,
  };
  ctx.extra.manual = [note];
  ctx.extra.declared = assessment.edits.map((e) => ({
    edit: e.id,
    reason: "Use fixture for test isolation",
  }));
  const approval = approve(s, b, "20", "human/" + digest(note));
  approval.body +=
    "\n" + ctx.extra.declared.map((e) => approve(s, b, "20", evidencePurpose(e)).body).join("\n");
  ctx.reviews = [approval];
  const reviewed = decide(s, ctx, key);
  assert.equal(reviewed.proposed, "would-merge", JSON.stringify([reviewed.waiting, reviewed.blocked]));
  assert.ok(reviewed.limits.includes("human-only/DOC-1"));
  assert.equal(reviewed.eligible, false);
});
test("T4.cleanup · thirty distinct attributable mutants, five runs, exhaustive confirmation and lifetime kill veto", () => {
  const history: CleanupRun[] = Array.from({ length: 5 }, (_, i) => ({
    primary: production,
    tree: digest(i).slice(0, 40),
    ids: Array.from({ length: 6 }, (_, k) => digest([i, k])),
    kills: [],
    attributed: true,
    disableBail: true,
    exhaustive: i === 4,
  }));
  assert.equal(investigateTest(history.slice(1), production).nominate, false);
  assert.deepEqual(investigateTest(history, production), {
    nominate: true,
    investigate: true,
    delete: false,
  });
  assert.equal(
    investigateTest([...history, { ...history[0]!, primary: "other", kills: ["k"] }], production).nominate,
    false,
  );
  history[4]!.exhaustive = false;
  assert.equal(investigateTest(history, production).investigate, false);
  history[3]!.attributed = false;
  assert.equal(investigateTest(history, production).nominate, false);
});
test("T4.recheck · operate on five different receipts and confirm the entire target before human investigation", async () => {
  const p = enrolled().policy;
  const samples = Array.from({ length: 5 }, (_, i) => {
    const mock = measured(Array(6).fill("Survived"));
    for (const m of mock.files[production].mutants) m.replacement += "-" + i;
    return readSample(readMutation(scope, mock, "execution-" + i), name, production)!;
  });
  const ticket = nomination(name, production, samples, digest(p));
  assert.equal(ticket.nominate, true);
  assert.equal(ticket.investigate, false);
  assert.throws(
    () => nomination(name, production, [...samples, samples[0]!], digest(p)),
    /invalid-test-history/,
  );
  for (const kill of [true, false]) {
    const report = await confirmTest(ticket, p, source, sha, {
      image: p.worker,
      run: async (task) => {
        assert.equal(task.action, "mutation");
        if (task.action === "mutation") {
          assert.deepEqual(task.scope.mutate, ["src/add.ts:1-2"]);
          assert.equal(strykerConfig(task.scope).disableBail, true);
        }
        return measured([kill ? "Killed" : "Survived", ...Array(8).fill("Survived")]);
      },
    });
    assert.equal(report.investigate, !kill);
    assert.equal(report.delete, false);
  }
  await assert.rejects(
    confirmTest({ ...ticket, primary: "x.ts" }, p, source, sha, {
      image: p.worker,
      run: async () => {
        throw Error();
      },
    }),
  );
});
test("T3.csv · exact IDs with multiplicity, inclusive start, exclusive next day and integer cents per ID", () => {
  const expected = [
      { id: "start", cents: 100 },
      { id: "last", cents: 2 },
    ],
    input = {};
  for (const match of ["csv-membership", "csv-cents"] as const) {
    const check = { match, expected, input };
    assert.ok(evaluateCase(check, "id,cents\r\nlast,2\r\nstart,100\r\n"));
    for (const text of ["last,2", "last,2\nlast,2", "last,2\nstart,100\nlate,1", "start,1.01\nlast,2"])
      assert.equal(evaluateCase(check, "id,cents\n" + text), false);
    assert.equal(evaluateCase(check, "id,cents\nstart,101\nlast,2"), match === "csv-membership");
  }
});
