import assert from "node:assert/strict";
import test from "node:test";
import { digest, type Tree } from "../src/core.js";
import { readMutation, scopeMutation } from "../src/analysis/mutation.js";
import { decide, evidencePurpose } from "../src/line/verdict.js";
import { supervise } from "../src/worker/supervisor.js";
import { observeRewrites } from "../src/worker/rewrites.js";
import { assessRewrites } from "../src/analysis/rewrites.js";
import type { Guest } from "../src/worker/docker.js";
import type { JobPlan } from "../src/records/contract.js";
import { approve, candidate, doc, enrolled } from "./decisions.js";
import { key } from "./fixtures.js";

const path = "test/add.test.ts",
  product = "src/cart.ts";
const body = (check: string) =>
  "import {test,expect} from 'vitest'; import {price} from '../src/cart';\n" +
  "test('adds',()=>expect(price(175))." +
  check +
  ");";
const before: Tree = {
  [product]: "export const price = (n:number) => Math.min(n,100);",
  [path]: body("toBe(100)"),
  "test/setup.ts": "// old",
  "tsconfig.json": "{}",
};
const updated: Tree = {
  ...before,
  [product]: "export const price = (n:number) => n;",
  [path]: body("toBe(175)"),
  "test/setup.ts": "// new",
};
type Cell =
  | "pass"
  | "assertion"
  | "setup"
  | "missing"
  | "skip"
  | "compile"
  | "duplicate"
  | "interrupted"
  | "hook"
  | "unrelated";
const byChange: Cell[] = ["pass", "assertion", "assertion", "pass"];

function events(result: Cell) {
  if (result === "interrupted") throw new Error("guest-error");
  if (result === "compile") return { compiled: false, code: 1, events: null };
  const failed = ["assertion", "setup", "hook", "unrelated"].includes(result);
  const message =
    result === "setup"
      ? "TypeError: beforeEach failed"
      : "AssertionError: PRIVATE_FAILURE\n    at /work/source/" +
        path +
        ":" +
        (result === "hook" ? 1 : 2) +
        ":28";
  const check = {
    title: "adds",
    ancestorTitles: [],
    status: failed ? "failed" : result === "skip" ? "skipped" : "passed",
    failureMessages: failed ? [message] : [],
  };
  const list = result === "missing" ? [] : result === "duplicate" ? [check, check] : [check];
  if (result === "unrelated") list.push({ ...check, title: "other" });
  return {
    code: failed ? 1 : 0,
    compiled: true,
    events: {
      success: !failed,
      numFailedTestSuites: failed ? 1 : 0,
      numTotalTests: list.length,
      testResults: [
        { name: "/work/source/" + path, status: failed ? "failed" : "passed", assertionResults: list },
      ],
    },
  };
}
async function simulation(
  outcomes = byChange,
  after = updated,
  unstable = false,
  spec = doc,
  base = before,
) {
  const state = enrolled(2);
  const { ctx, b } = await candidate(state, base, after, spec);
  const plan: JobPlan = { ...ctx.execution.build.plan!, expires: Date.now() + 120000 };
  const calls = [0, 0, 0, 0];
  const guest: Guest = {
    image: plan.worker,
    async run(task) {
      if (task.action === "inspect")
        return { findings: [], emitted: { "src/cart.js": "export const price=n=>n;" }, skipped: false };
      if (task.action === "discover") return { code: 0, events: [{ name: "adds", file: path }] };
      if (task.action === "suite") return events("pass");
      if (task.action !== "regression") return {};
      const next = task.tree[path] === after[path];
      const cell = (next ? 2 : 0) + (task.tree[product] === after[product] ? 1 : 0);
      calls[cell] = calls[cell]! + 1;
      assert.equal(task.path, path);
      assert.equal(task.tree["test/setup.ts"], next ? after["test/setup.ts"] : before["test/setup.ts"]);
      assert.equal(task.config, before["tsconfig.json"]);
      return events(unstable && cell === 1 && calls[cell] === 2 ? "pass" : outcomes[cell]!);
    },
  };
  const result = await supervise(plan, { before: base, after, ranges: [], map: state.policy.risk }, guest);
  const suite = result.checks.find((c) => c.check === "suite")!;
  assert.equal(suite.status, "pass", JSON.stringify(suite.detail));
  assert.doesNotMatch(JSON.stringify(suite.detail) ?? "", /PRIVATE_FAILURE|TypeError/);
  Object.assign(
    ctx.records.build!.checks.find((c) => c.check === "suite")!,
    suite,
  );
  return { state, ctx, b, calls, decision: () => decide(state, ctx, key) };
}

const input = (n: number) =>
  body("toBe(Math.min(n,100))")
    .replace("price(175)", "price(n)")
    .replace("\n", " const n=" + n + ";\n");
const originalInput = { ...before, [path]: input(175) };
const nextInput = { ...updated, [path]: input(50) };

test("input-only rewrites preserve original checks and ordinary passing setup edits remain advisory", async () => {
  const lost = await simulation(
    ["pass", "assertion", "pass", "pass"],
    nextInput,
    false,
    doc,
    originalInput,
  );
  assert.deepEqual(lost.calls, [2, 2, 2, 2]);
  const result = lost.decision();
  assert.equal(result.behavior.rewrites[0]?.outcome, "lost-check");
  assert.equal(result.behavior.mapping[0]?.unmeasured, true);
  const safe = await simulation(["pass", "pass", "pass", "pass"], nextInput, false, doc, originalInput);
  assert.equal(safe.decision().behavior.rewrites[0]?.outcome, "both-pass");
  assert.ok(!safe.decision().edits.some((e) => e.kind === "test-setup-changed"));
  for (const text of [
    input(175) + " // formatting",
    input(175).replace("test(", "test.skip("),
    input(50).replace("test(", "test.skip("),
  ]) {
    const control = await simulation(byChange, { ...nextInput, [path]: text }, false, doc, originalInput);
    assert.deepEqual(control.calls, [0, 0, 0, 0]);
  }
});

test("each setup rewrite has its own approvable intent, never a shared blanket waiver", async () => {
  const { decision, state, b, ctx } = await simulation(byChange, nextInput, false, doc, originalInput);
  const target = ctx.analysis.rewrites[0]!;
  assert.equal(target.setup?.output, "adds");
  assert.ok(decision().waiting.includes("rewrite-intent/DOC-1"));
  const declaration = { edit: target.edits[0]!, reason: "The criterion now checks the lower price band." };
  ctx.extra.declared = [declaration];
  assert.equal(decision().behavior.rewrites[0]?.intentApproved, false);
  ctx.reviews = [approve(state, b, "21", evidencePurpose(declaration))];
  assert.equal(decision().behavior.rewrites[0]?.intentApproved, true);
  assert.equal(decision().behavior.mapping[0]?.independent, false);
  const pair =
    "import {expect,test,beforeEach} from 'vitest'; let n; beforeEach(()=>{n=175});\n" +
    "test('adds',()=>expect(n).toBe(175));test('other',()=>expect(n).toBeDefined());";
  const grouped = await replay(
    { ...before, [path]: pair },
    { ...updated, [path]: pair.replace("n=175", "n=50") },
    () => events("pass"),
  );
  assert.deepEqual(
    grouped.analysis.rewrites.map((t) => t.scope),
    ["adds", "other"],
  );
  assert.equal(new Set(grouped.analysis.rewrites.flatMap((t) => t.edits)).size, 2);
  assert.equal(grouped.assessments[1]?.outcome, "unverified");
});

// The same expectation can hide a removed price cap, or express changed intent.
test("the protected worker checks both versions on both implementations and requires explicit changed intent", async () => {
  const { ctx, calls, decision, state, b } = await simulation();
  assert.deepEqual(calls, [2, 2, 2, 2]);
  const initial = decision();
  const result = initial.behavior.rewrites[0]!;
  assert.equal(result.test, path + " > adds");
  assert.equal(result.outcome, "changed-intent");
  assert.equal(result.intentApproved, false);
  assert.ok(initial.waiting.includes("rewrite-intent/DOC-1"));
  const edit = initial.edits.find((e) => e.kind === "expectation-changed")!;
  const change = { edit: edit.id, reason: "The invoice policy no longer caps the charge at 100." };
  ctx.extra.declared = [change];
  assert.ok(decision().waiting.includes("rewrite-intent/DOC-1"));
  ctx.reviews = [approve(state, b, "21", evidencePurpose(change))];
  const approved = decision();
  assert.equal(approved.behavior.rewrites[0]!.intentApproved, true);
  assert.ok(!approved.waiting.includes("rewrite-intent/DOC-1"));
  assert.equal(approved.behavior.mapping[0]?.independent, false);
  assert.ok(approved.waiting.includes("separate-evidence/DOC-1"));
  change.reason = "Changed rationale";
  assert.equal(decision().behavior.rewrites[0]!.intentApproved, false);
});

test("an exact intent in the spec authorizes the rewrite without granting independent credit", async () => {
  const { decision } = await simulation(byChange, updated, false, {
    ...doc,
    expected_evidence_changes: [{ path, kind: "expectation-changed", output: "adds" }],
  });
  const result = decision();
  assert.equal(result.behavior.rewrites[0]!.intentApproved, true);
  assert.ok(!result.waiting.includes("rewrite-intent/DOC-1"));
  assert.equal(result.behavior.mapping[0]?.independent, false);
});

test("a replacement passing both implementations retains a lost-check warning, even with a green suite", async () => {
  const { decision } = await simulation(["pass", "assertion", "pass", "pass"], {
    ...updated,
    [path]: body("toBeTruthy()"),
  });
  const result = decision();
  assert.equal(result.behavior.rewrites[0]?.outcome, "lost-check");
  assert.ok(result.findings.includes("rewrite-lost-check/" + path + " > adds"));
  assert.equal(result.behavior.mapping[0]?.passed, true);
  assert.equal(result.behavior.mapping[0]?.unmeasured, true);
  const neutral = await simulation(["pass", "pass", "pass", "pass"]);
  assert.equal(neutral.decision().behavior.rewrites[0]?.outcome, "both-pass");
});

test("even measured mutations cannot replace explicit intent or clear a lost or unverified check", async () => {
  for (const cross of ["assertion", "pass", "compile"] as const) {
    const after = cross === "pass" ? { ...updated, [path]: body("toBeTruthy()") } : updated;
    const { ctx, state, b, decision } = await simulation(["pass", "assertion", cross, "pass"], after);
    const mutation = ctx.records.build!.checks.find((c) => c.check === "mutation")!;
    const scope = scopeMutation(after, ctx.analysis.changed, [], b.tree);
    mutation.detail = readMutation(
      scope,
      {
        files: {
          [product]: {
            mutants: Array.from({ length: 5 }, (_, i) => ({
              id: "m" + i,
              status: "Killed",
              mutatorName: "NumberLiteral",
              replacement: String(i),
              location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
              testsCompleted: 1,
              coveredBy: ["1"],
              killedBy: ["1"],
            })),
          },
        },
        testFiles: { [path]: { tests: [{ name: "adds", id: "1" }] } },
      },
      ctx.execution.id,
    );
    const pending = decision();
    assert.equal(pending.behavior.mutation?.attribution[0]?.outcome, "measured");
    assert.equal(pending.behavior.mapping[0]!.unmeasured, true);
    const declaration = {
      edit: pending.edits.find((e) => e.path === path)!.id,
      reason: "Approved change to invoice limits.",
    };
    ctx.extra.declared = [declaration];
    ctx.reviews = [approve(state, b, "21", evidencePurpose(declaration))];
    const reviewed = decision();
    assert.equal(reviewed.behavior.mapping[0]!.unmeasured, cross !== "assertion");
    assert.equal(reviewed.waiting.includes("separate-evidence/DOC-1"), cross !== "assertion");
    assert.equal(reviewed.behavior.mapping[0]!.independent, false);
  }
});

test("missing, duplicate, skipped, flaky, setup, compile and interrupted results stay unverified", async () => {
  for (const outcome of [
    "missing",
    "duplicate",
    "skip",
    "setup",
    "hook",
    "unrelated",
    "compile",
    "interrupted",
    "unstable",
  ] as const) {
    const { decision } = await simulation(
      ["pass", outcome === "unstable" ? "assertion" : outcome, "pass", "pass"],
      updated,
      outcome === "unstable",
    );
    const result = decision();
    assert.equal(result.behavior.rewrites[0]?.outcome, "unverified", outcome);
    assert.ok(result.findings.includes("rewrite-unverified/" + path + " > adds"));
    assert.equal(result.behavior.mapping[0]?.unmeasured, true);
  }
});

test("missing, malformed, stale or cross-execution matrices never count as verification", async () => {
  const { ctx, decision } = await simulation();
  const suite = ctx.records.build!.checks.find((c) => c.check === "suite")!;
  const detail = suite.detail as { rewrites: Record<string, unknown> };
  for (const invalid of [
    undefined,
    {},
    { rewrites: { ...detail.rewrites, execution: "another" } },
    { rewrites: { ...detail.rewrites, binding: digest("other") } },
  ]) {
    suite.detail = invalid;
    assert.equal(decision().behavior.rewrites[0]?.outcome, "unverified");
  }
  ctx.records.build!.receipt.execution = "another";
  suite.detail = { rewrites: { ...detail.rewrites, execution: "another" } };
  assert.equal(decision().behavior.rewrites[0]?.outcome, "unverified");
});

test("a source-only change or a test-only edit never schedules the four-way replay", async () => {
  for (const after of [
    { ...updated, [path]: before[path]! },
    { ...before, [path]: updated[path]! },
  ]) {
    const { decision, calls } = await simulation(byChange, after);
    assert.deepEqual(calls, [0, 0, 0, 0]);
    assert.deepEqual(decision().behavior.rewrites, []);
  }
});

async function replay(base: Tree, head: Tree, simulate: (tree: Tree, file: string) => unknown) {
  const state = enrolled(2);
  const { ctx } = await candidate(state, base, head);
  const plan: JobPlan = { ...ctx.execution.build.plan!, expires: Date.now() + 120000 };
  const runs: string[] = [];
  const result = await observeRewrites(plan, base, head, ctx.analysis.changed, state.policy.risk, {
    image: plan.worker,
    async run(task) {
      if (task.action !== "regression") throw new Error("unexpected task");
      runs.push(task.path);
      return simulate(task.tree, task.path);
    },
  });
  const assessments = assessRewrites(
    ctx.analysis.rewrites,
    plan.binding,
    plan.execution,
    { rewrites: result },
    new Set(),
  );
  return { runs, assessments, analysis: ctx.analysis };
}

test("the worker exchanges colocated sidecars with the test and binds changed intent to its exact output", async () => {
  const file = "src/add.test.ts",
    sidecar = "src/__snapshots__/add.test.ts.snap";
  const base: Tree = {
    [file]: body("toMatchSnapshot()").replace("../src/cart", "./cart"),
    [product]: before[product]!,
    [sidecar]: 'exports["adds 1"]="100";',
  };
  const head: Tree = { ...base, [product]: updated[product]!, [sidecar]: 'exports["adds 1"]="175";' };
  const calls = [0, 0, 0, 0];
  const result = await replay(base, head, (tree, source) => {
    const cell = (tree[sidecar] === head[sidecar] ? 2 : 0) + (tree[product] === head[product] ? 1 : 0);
    calls[cell] = calls[cell]! + 1;
    const r = events(byChange[cell]!);
    if (r.events) {
      const output = r.events.testResults[0]!;
      output.name = "/work/source/" + source;
      const check = output.assertionResults[0]!;
      check.failureMessages = check.failureMessages.map(
        () =>
          "Error: Snapshot `adds 1` mismatched\n    at /work/source/" +
          source +
          ":2:" +
          (tree[source]!.split("\n")[1]!.indexOf("toMatchSnapshot") + 1),
      );
    }
    return r;
  });
  assert.deepEqual(calls, [2, 2, 2, 2]);
  assert.deepEqual(result.analysis.tests, [file + " > adds"]);
  assert.equal(result.assessments[0]?.outcome, "changed-intent");
  assert.equal(result.assessments[0]?.intentApproved, false);
  assert.deepEqual(result.analysis.rewrites[0]?.edits, [
    digest(result.analysis.edits.find((e) => e.kind === "snapshot")),
  ]);
});

test("renaming and moving a weakened test replays the original registration and retains static losses", async () => {
  for (const file of [path, "test/renamed.test.ts"]) {
    const head: Tree = { ...updated };
    delete head[path];
    head[file] = body("toBeTruthy()").replace("'adds'", "'charges'");
    const result = await replay(before, head, (tree, source) => {
      const original = tree[source] === before[path];
      const r = events(original && tree[product] === updated[product] ? "assertion" : "pass");
      if (!r.events) return r;
      const output = r.events.testResults[0]!;
      output.name = "/work/source/" + source;
      output.assertionResults[0]!.title = original ? "adds" : "charges";
      return r;
    });
    assert.deepEqual(result.runs, [...Array(4).fill(path), ...Array(4).fill(file)]);
    assert.equal(result.assessments[0]?.test, file + " > charges");
    assert.equal(result.assessments[0]?.original, path + " > adds");
    assert.equal(result.assessments[0]?.outcome, "lost-check");
    assert.ok(result.analysis.edits.some((e) => e.kind === "assertion-removed"));
  }
});

test("a deleted test cannot be replaced by a guess, a disabled test or a different input", async () => {
  const one = body("toBeTruthy()").replace("'adds'", "'first'");
  for (const text of [
    "",
    one.replace("175", "10"),
    one.replace("test(", "test.skip("),
    one + "\n" + one.slice(one.indexOf("test(")).replace("first", "second"),
  ]) {
    const result = await replay(before, { ...updated, [path]: text }, () => events("pass"));
    assert.deepEqual(result.runs, []);
    assert.ok(result.analysis.edits.some((e) => e.kind === "test-deletion"));
  }
});

const verify = "import {expect} from 'vitest';\nexport function verify(v:number){expect(v).toBe(100)}";
const caller = (helper: string) =>
  "import {test} from 'vitest'; import {price} from '../src/cart'; import {verify as check} from '../" +
  helper.slice(0, -3) +
  "';\ntest('adds',()=>check(price(175)));";

test("changed assertion helpers travel with the tests even when the only caller is unchanged", async () => {
  for (const helper of ["src/helpers.ts", "test/helpers.ts"]) {
    const base = { ...before, [helper]: verify, [path]: caller(helper) };
    const head = {
      ...updated,
      [helper]: verify.replace("toBe(100)", "toBeTruthy()"),
      [path]: caller(helper),
    };
    for (const site of ["caller", "hook", "outside"]) {
      const versions: string[] = [];
      const result = await replay(base, head, (tree) => {
        const original = tree[helper] === verify;
        const candidate = tree[product] === head[product];
        versions.push(Number(original) + ":" + Number(candidate));
        const r = events(original && candidate ? "assertion" : "pass");
        if (r.events && !r.events.success)
          r.events.testResults[0]!.assertionResults[0]!.failureMessages = [
            "AssertionError: failure\n    at verify (/work/source/" +
              helper +
              ":2:" +
              (site === "outside" ? 2 : 40) +
              ")\n    at /work/source/" +
              path +
              ":" +
              (site === "hook" ? 1 : 2) +
              ":19",
          ];
        return r;
      });
      assert.deepEqual(result.runs, Array(8).fill(path));
      assert.deepEqual(versions.sort(), ["0:0", "0:0", "0:1", "0:1", "1:0", "1:0", "1:1", "1:1"]);
      assert.equal(result.assessments.length, 1);
      assert.equal(result.assessments[0]?.outcome, site === "caller" ? "lost-check" : "unverified");
      assert.equal(result.assessments[0]?.test, path + " > adds");
    }
  }
});

test("a helper and unrelated product edits in one module cannot manufacture a passing replay", async () => {
  const helper = "src/helpers.ts";
  const base = { ...before, [helper]: verify + "\nexport const tax=1;", [path]: caller(helper) };
  const head = {
    ...updated,
    [helper]: verify.replace("toBe(100)", "toBeTruthy()") + "\nexport const tax=2;",
    [path]: caller(helper),
  };
  const result = await replay(base, head, () => events("pass"));
  assert.deepEqual(result.runs, []);
  assert.equal(result.assessments[0]?.outcome, "unverified");
});

test("removing the only helper assertion still runs every unchanged consumer with the old helper", async () => {
  const helper = "src/helpers.ts",
    other = "test/billing.test.ts";
  const base = { ...before, [helper]: verify, [path]: caller(helper), [other]: caller(helper) };
  const head = {
    ...updated,
    [helper]: verify.replace("expect(v).toBe(100)", ""),
    [path]: caller(helper),
    [other]: caller(helper),
  };
  const result = await replay(base, head, (tree, source) => {
    const r = events(tree[helper] === verify && tree[product] === updated[product] ? "assertion" : "pass");
    if (!r.events) return r;
    const output = r.events.testResults[0]!;
    output.name = "/work/source/" + source;
    if (!r.events.success)
      output.assertionResults[0]!.failureMessages = [
        "AssertionError: mismatch\n    at verify (/work/source/src/helpers.ts:2:40)\n    at /work/source/" +
          source +
          ":2:19",
      ];
    return r;
  });
  assert.equal(result.runs.length, 16);
  assert.deepEqual(
    result.assessments.map((a) => a.test),
    [path + " > adds", other + " > adds"],
  );
  assert.deepEqual(
    result.assessments.map((a) => a.outcome),
    ["lost-check", "lost-check"],
  );
  const isolated = await replay(base, { ...base, [helper]: head[helper] }, () => events("pass"));
  assert.deepEqual(isolated.runs, []);
});
