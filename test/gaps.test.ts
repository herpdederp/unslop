import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { contracts, coverageHints, expand, generatedTests } from "../src/review/contracts.js";
import { gaps, readGaps } from "../src/review/gaps.js";
import { checkProject } from "../src/check/check.js";
import { project } from "../src/review/project.js";
import { runtime, unknownRun, vitestRunner } from "../src/review/runner.js";
import { queue } from "../src/review/queue.js";
import { code, execution, fixture, policy, serialized } from "./review-fixture.js";

const read = (file: string) =>
  contracts.parse(JSON.parse(readFileSync("examples/review/" + file + ".json", "utf8")));
const examples = read("coverage");
const boundary = read("boundary");

test("requirements expand without inferring expected results or modifying the input", () => {
  const prior = JSON.stringify(examples);
  const probes = expand(examples);
  assert.equal(probes.length, 15);
  assert.equal(probes.filter((p) => p.kind === "order").length, 6);
  assert.equal(probes.filter((p) => p.kind === "accounts").length, 2);
  assert.deepEqual(
    probes.filter((p) => p.kind === "null-empty").map((p) => p.steps[0]!.args[0]),
    [null, ""],
  );
  assert.deepEqual(
    expand(boundary).map((p) => p.steps[0]!.args[0]),
    [17, 18, 19],
  );
  assert.equal(JSON.stringify(examples), prior);
  assert.deepEqual(generatedTests(probes), generatedTests(expand(examples)));
  assert.deepEqual(generatedTests([]), {});
});

test("a static pass for incorrect pricing cannot substitute for an executed requirement", (t) => {
  const target = "src/price.ts";
  const f = fixture(t, {
    [target]: "export function discount(price,percent){return price*(1-percent/100)}",
  });
  f.write(target, "export function discount(price,percent){return price-percent}");
  const p = project(f.repo, f.base);
  const options = { contracts: read("discount"), limit: 0 };
  assert.equal(checkProject(p).status, "pass");
  const plan = gaps(p, options);
  assert.deepEqual(
    plan.probes.map((c) => c.id),
    ["discount.1", "discount.2"],
  );
  assert.throws(() => checkProject(p, { gaps: plan }));
  const failed = gaps(p, { ...options, execution: execution(() => unknownRun("missing runner")) });
  assert.throws(() => checkProject(p, { gaps: failed }), /incomplete-requirement/);
});

test("ambiguous or dangerous requirements are rejected before executing", () => {
  const rule = boundary.rules[0]!;
  for (const value of [
    { ...rule, subject: { path: "../bad.ts", export: "bad" } },
    { ...rule, subject: { path: code, export: "constructor" } },
    { ...rule, id: "bad id" },
    { ...rule, expected: [] },
    { ...rule, step: 0 },
    { ...rule, extra: 1 },
  ])
    assert.throws(() => contracts.parse({ rules: [value] }));
  assert.throws(() => contracts.parse({ rules: [rule, rule] }));
  assert.throws(() => expand(contracts.parse({ rules: [{ ...rule, index: 2 }] })), /index/);
  assert.throws(() => expand(contracts.parse({ rules: [{ ...rule, at: 1e90 }] })), /boundary/);
  const order = examples.rules.find((r) => r.kind === "order")!;
  assert.throws(
    () =>
      expand(
        contracts.parse({ rules: [{ ...order, rows: [{ args: [[1, 1]], expect: { returns: 1 } }] }] }),
      ),
    /distinct/,
  );
  const peer = examples.rules.find((r) => r.kind === "agreement")!;
  assert.throws(() => expand(contracts.parse({ rules: [{ ...peer, peer: peer.subject }] })), /distinct/);
});

test("hints are review questions only and surviving faults need a passing independent detector", (t) => {
  const f = fixture(t);
  const plan = gaps(project(f.repo, f.base), { target: [code] });
  assert.equal(plan.state, "plan");
  assert.equal(plan.hints[0]?.kind, "boundary");
  assert.equal(plan.probes.length, 0);
  const result = readGaps(gaps(project(f.repo, f.base), { target: [code], execution: execution() }));
  assert.equal(result.trials[0]?.outcome, "caught");
  const hints = coverageHints(
    {
      [code]:
        policy +
        "\nfunction read(accountId, rows, cached) { try {return rows.find(row=>row.id===accountId)??cached} catch { return null } }",
      "other.ts": policy,
    },
    [code, "other.ts"],
  );
  assert.deepEqual(
    new Set(hints.map((h) => h.kind)),
    new Set([
      "boundary",
      "accounts",
      "records",
      "order",
      "state",
      "null-empty",
      "partial-failure",
      "agreement",
    ]),
  );
});

test(
  "real generated checks distinguish state, account isolation, agreement and partial failure",
  { timeout: 180000 },
  (t) => {
    const service = "src/service.ts",
      display = "src/display.ts";
    const good =
      policy +
      [
        "export function search(term){return []}",
        "let cached;export function current(account){return cached=account}",
        "export function lookup(rows,id){return rows.find(row=>row.id===id)}",
        "export function highest(values){return Math.max(...values)}",
        'export async function save(values){if(values.includes(false))throw new Error("partial")}',
      ].join("\n");
    const f = fixture(t, { [service]: good, [display]: "export const visible = age=>age>=18" });
    f.write(
      service,
      good
        .replace("search(term){", 'search(term){if(term===null)throw new TypeError("null term");')
        .replace("cached=account", "cached??=account")
        .replace("rows.find(row=>row.id===id)", "rows[0]")
        .replace("if(values.includes(false))", "if(false)"),
    );
    f.write(display, "export const visible = age=>age>18");
    const rt = runtime(".");
    mkdirSync(".work", { recursive: true });
    const run = vitestRunner(rt, 30000, resolve(".work"));
    const raw = gaps(project(f.repo, f.base), {
      contracts: examples,
      limit: 0,
      execution: { run, timeout: 30000, identity: rt.identity },
    });
    assert.equal(raw.state, "executed");
    const r = readGaps(serialized(raw));
    assert.equal(raw.baseRun.status, "passed", JSON.stringify(raw.baseRun));
    assert.equal(r.existing.status, "empty");
    assert.deepEqual(
      r.checks.filter((c) => c.result === "introduced").map((c) => c.id),
      ["optional.1", "fresh.1", "account.1", "failure.1", "consistent.2"],
    );
    assert.equal(raw.reference.count, 10);
    const report = checkProject(project(f.repo, f.base), { gaps: serialized(raw) });
    assert.equal(report.status, "fail");
    assert.equal(report.quality.byKind["requirement-failed"]?.introduced, 5);
    assert.equal(
      report.findings.filter((i) => i.kind === "requirement-failed" && i.severity === "blocking").length,
      5,
    );
    assert.throws(
      () => checkProject(project(f.repo, f.base, f.base), { gaps: raw }),
      /unrelated-gap-revisions/,
    );
    assert.match(r.checks[0]!.after!.diff!, /null term/);
    const one = gaps(project(f.repo, f.base), { contracts: examples, cases: ["account.2"] });
    assert.deepEqual(
      one.probes.map((p) => p.id),
      ["account.2"],
    );
    assert.deepEqual(one.targets, [service]);
    assert.throws(
      () => gaps(project(f.repo, f.base), { contracts: examples, cases: ["account.3"] }),
      /unknown-or-duplicate-case/,
    );
    assert.equal(queue({ gaps: raw }).items[0]?.category, "requirement");
    assert.throws(() => readGaps({ ...raw, checks: [] }), /edited/);
  },
);
