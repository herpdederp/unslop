import assert from "node:assert/strict";
import test from "node:test";
import { digest, type Tree } from "../src/core.js";
import { readMutation, scopeMutation } from "../src/analysis/mutation.js";
import { decide, evidencePurpose } from "../src/line/verdict.js";
import { supervise } from "../src/worker/supervisor.js";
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
async function simulation(outcomes = byChange, after = updated, unstable = false, spec = doc) {
  const state = enrolled(2);
  const { ctx, b } = await candidate(state, before, after, spec);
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
  const result = await supervise(plan, { before, after, ranges: [], map: state.policy.risk }, guest);
  const suite = result.checks.find((c) => c.check === "suite")!;
  assert.equal(suite.status, "pass", JSON.stringify(suite.detail));
  assert.doesNotMatch(JSON.stringify(suite.detail) ?? "", /PRIVATE_FAILURE|TypeError/);
  Object.assign(
    ctx.records.build!.checks.find((c) => c.check === "suite")!,
    suite,
  );
  return { state, ctx, b, calls, decision: () => decide(state, ctx, key) };
}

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
