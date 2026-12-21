import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diffOf, digest, paths, sha256 } from "../src/core.js";
import {
  accept,
  append,
  claim,
  registerDispatch,
  reserve,
  verifyRecords,
  type Records,
} from "../src/records/contract.js";
import { DockerGuest } from "../src/worker/docker.js";
import { supervise } from "../src/worker/supervisor.js";
import { observeRewrites } from "../src/worker/rewrites.js";
import { observeRegression, observeSuite, regressionFixture } from "../src/worker/suite.js";
import { artifact, verifyArtifact, scenarioSchema } from "../src/worker/verify.js";
import { mutationSummary, readMutation, scopeMutation, type Run } from "../src/analysis/mutation.js";
import { actions, binding, key, policy, producer } from "./fixtures.js";
import { product } from "./product.js";
import { checkPrepared, prepareOffline, targetSchema } from "../src/inspection/controls.js";
import { gitTreeId } from "../src/source.js";
import { doc } from "./decisions.js";
import { format } from "prettier";

const image = process.env.UNSLOP_TEST_IMAGE!;
const guest = new DockerGuest(image, 180_000, true);
test(
  "T12.private-proof · ordinary checks pass, independent private case fails only the seeded variant",
  { timeout: 300000 },
  async () => {
    const p = policy();
    p.worker = image;
    const spec = { ...doc, declared_class: "refactor" as const };
    const after = await product(),
      path = "src/add.ts";
    const before = { ...after, [path]: after[path]!.replace("return a + b;", "return b + a;") };
    const faulty = await format(
      after[path]!.replace("return a + b;", "if (a === 7) return b; return a + b;"),
      { filepath: path },
    );
    const b = {
      ...binding(p),
      spec: digest(spec),
      tree: gitTreeId(after),
      diff: digest(diffOf(before, after)),
    };
    const e = reserve(b, p, { phase: 2, scenarios: [] }, key, Date.now());
    const target = targetSchema.parse({
      execution: e.id,
      binding: b,
      spec,
      pr: 1,
      before,
      after,
      modes: {},
      required: e.build.checks,
      scenarios: [],
    });
    const seed = {
      class: "refactor",
      reviewer: "20",
      source: "mutant",
      fault: "Loses seven when first input equals seven",
      key: "first input",
      patch: { [path]: faulty },
    };
    const privateCase = {
      id: "boundary",
      entry: "src/index.js",
      cases: [{ match: "json", input: { a: 7, b: 2 }, expected: 9 }],
    };
    const report = await prepareOffline(p, { target, seed, privateCase }, guest);
    assert.equal(report.contrast.real.status, "pass");
    assert.equal(report.contrast.variant.status, "fail");
    assert.equal(checkPrepared(p, target, report)[path], faulty);
    assert.throws(() => checkPrepared(p, target, { ...report, variant: b.tree }), /variant-proof/);
    const { proof, action, ...body } = structuredClone(report);
    assert.ok(proof);
    body.normal = body.normal.filter((c) => c.check !== "suite");
    assert.throws(
      () => checkPrepared(p, target, { ...body, action, proof: digest({ body, target: digest(target) }) }),
      /incomplete/,
    );
  },
);
test("T3.interface · an absent API cannot establish a regression even when runtime would reach the assertion", async () => {
  const p = policy();
  p.worker = image;
  const before = await product(),
    after = { ...before, "src/add.ts": before["src/add.ts"] + "\nexport const available = true;\n" };
  const test = "new-interface",
    path = "test/api.test.ts";
  const fixture = {
    test,
    path,
    files: {
      [path]:
        'import {expect,test} from "vitest"; import * as api from "../src/add.js"; test("new-interface",()=>{expect(api.available,"not-available").toBe(true)});',
    },
  };
  const b = { ...binding(p), diff: digest(diffOf(before, after)) };
  const e = reserve(
    b,
    p,
    {
      phase: 2,
      scenarios: [],
      regression: {
        interface: "available",
        check: test,
        symptom: "not-available",
        fixture: digest(fixture),
      },
    },
    key,
    Date.now(),
  );
  registerDispatch(e, "build", "105", Date.now());
  const { plan } = await claim(e, "build", producer(e, "build"), key, Date.now(), actions(e, true));
  const result = await observeRegression(plan, before, after, fixture, guest);
  assert.equal(result.before, "compile");
  assert.equal(result.after, "pass");
});
test(
  "T3.rewrite · the isolated Vitest worker distinguishes a changed price cap from a lost check",
  { timeout: 240000 },
  async () => {
    const p = policy();
    p.worker = image;
    const path = "test/add.test.ts";
    const check = (matcher: string, second: number) =>
      'import {expect,test} from "vitest"; import {add} from "../src/add.js";\n' +
      'test("adds",()=>expect(add(175,0)).' +
      matcher +
      ');\ntest("upper",()=>expect(add(200,0)).toBe(' +
      second +
      "));";
    const before = {
      ...(await product()),
      "src/add.ts": "export function add(a:number,b:number){return Math.min(a+b,100)}",
      [path]: check("toBe(100)", 100),
    };
    for (const [matcher, rewrittenOnBase] of [
      ["toBe(175)", "assertion"],
      ["toBeTruthy()", "pass"],
    ] as const) {
      const after = {
        ...before,
        "src/add.ts": "export function add(a:number,b:number){return a+b}",
        [path]: check(matcher, 200),
      };
      const b = {
        ...binding(p),
        base: gitTreeId(before),
        tree: gitTreeId(after),
        diff: digest(diffOf(before, after)),
      };
      const e = reserve(b, p, { phase: 2, scenarios: [] }, key, Date.now());
      registerDispatch(e, "build", "105", Date.now());
      const { plan } = await claim(e, "build", producer(e, "build"), key, Date.now(), actions(e, true));
      const result = await observeRewrites(plan, before, after, paths(before, after), p.risk, guest);
      assert.deepEqual(result, {
        binding: digest(b),
        execution: e.id,
        repeats: 2,
        tests: [
          {
            test: path + " > adds",
            originalOnBase: "pass",
            originalOnCandidate: "assertion",
            rewrittenOnBase,
            rewrittenOnCandidate: "pass",
          },
          {
            test: path + " > upper",
            originalOnBase: "pass",
            originalOnCandidate: "assertion",
            rewrittenOnBase: "assertion",
            rewrittenOnCandidate: "pass",
          },
        ],
      });
    }
  },
);
test(
  "T1/T3/T4/T9.worker · isolated full suite, regression, fresh Stryker, immutable bytes, holdout and receipt",
  { timeout: 300_000 },
  async () => {
    const p = policy();
    p.worker = image;
    p.scenarios = [{ id: "add-check", author: "20", classes: ["fix"], paths: [] }];
    const after = await product();
    const before = {
      ...after,
      "src/add.ts": after["src/add.ts"]!.replace("a + b", "a - b"),
      "test/add.test.ts": after["test/add.test.ts"]!.replace("toBe(3)", "toBe(-1)"),
    };
    const b = { ...binding(p), diff: digest(diffOf(before, after)) };
    const fix = regressionFixture.parse(JSON.parse(readFileSync("examples/regression.json", "utf8")));
    const e = reserve(
      b,
      p,
      {
        phase: 2,
        scenarios: ["add-check"],
        regression: { interface: "add", check: "sum", symptom: "incorrect-sum", fixture: digest(fix) },
      },
      key,
      Date.now(),
    );
    registerDispatch(e, "build", "104", Date.now());
    const session = await claim(e, "build", producer(e, "build"), key, Date.now(), actions(e, true));
    const { checks, bytes } = await supervise(
      session.plan,
      { before, after, map: p.risk, ranges: [], regression: fix },
      guest,
    );
    for (const check of checks) assert.equal(check.status, "pass", JSON.stringify(check).slice(0, 900));
    const regression = checks.find((c) => c.check === "regression")!;
    assert.equal((regression.detail as { before: string }).before, "symptom", JSON.stringify(regression));
    const mutation = checks.find((c) => c.check === "mutation")!.detail as Run;
    const report = mutationSummary(mutation, b.tree, "Low", p.suite.expected);
    assert.ok(report.executions > 5 && report.counts.killed > 0 && report.counts.survived > 0);
    assert.equal(report.attribution[0]!.outcome, "measured", JSON.stringify(mutation.mutants[0]));
    assert.ok(bytes);
    assert.equal(sha256(bytes), checks.find((c) => c.check === "build")?.artifact);
    const build = accept(
      e,
      { role: "build", plan: session.digest, challenge: session.challenge, checks },
      producer(e, "build"),
      Date.now(),
    );
    const records: Records = {};
    append(records, build);
    assert.equal((await verifyRecords(e, records, b, actions(e), Date.now(), true)).status, "success");
    // The suite observation and its rewrite evidence must survive record
    // acceptance alongside the independent designated regression fixture.
    assert.deepEqual(records.build!.checks.find((c) => c.check === "suite")!.detail, {
      rewrites: {
        binding: digest(b),
        execution: e.id,
        repeats: 2,
        tests: [
          {
            test: "test/add.test.ts > adds",
            originalOnBase: "pass",
            originalOnCandidate: "assertion",
            rewrittenOnBase: "assertion",
            rewrittenOnCandidate: "pass",
          },
        ],
      },
    });
    registerDispatch(e, "verify", "105", Date.now(), build);
    const verification = await claim(e, "verify", producer(e, "verify"), key, Date.now(), actions(e, true));
    const scenarios = [
      {
        id: "add-check",
        entry: "src/index.js",
        cases: [{ match: "json" as const, input: { a: 8, b: 4 }, expected: 12 }],
      },
    ];
    const check = await verifyArtifact(verification.plan, bytes, scenarios, guest);
    assert.equal(check.status, "pass", JSON.stringify(check));
    await assert.rejects(
      verifyArtifact(verification.plan, Buffer.concat([bytes, Buffer.from("!")]), scenarios, guest),
      /substitution/,
    );
    append(
      records,
      accept(
        e,
        { role: "verify", plan: verification.digest, challenge: verification.challenge, checks: [check] },
        producer(e, "verify"),
        Date.now(),
      ),
    );
    const verified = await verifyRecords(e, records, b, actions(e), Date.now());
    assert.equal(verified.status, "success", verified.reason);
    console.log(
      JSON.stringify({
        checks: checks.map((c) => c.check),
        changed: paths(before, after),
        mutants: report.counts,
        executions: report.executions,
        attribution: report.attribution,
        artifact: check.artifact,
        receipt: build.receipt.batch,
        policy: digest(p),
      }),
    );
  },
);
test(
  "T7.worker · early process exit or fabricated file cannot count as a passing suite",
  { timeout: 90000 },
  async () => {
    const p = policy(),
      tree = await product();
    tree["test/add.test.ts"] =
      'import {test} from "vitest";import {writeFileSync} from "node:fs";test("adds",()=>{writeFileSync("report.json",JSON.stringify({success:true}));process.exit(0)})';
    const work = { tree, tools: p.tools, config: tree["tsconfig.json"] };
    const discovered = await guest.run({ ...work, action: "discover" });
    const result = await guest.run({ ...work, action: "suite" });
    assert.equal(observeSuite(p.suite, tree, discovered, result).ok, false);
  },
);
test(
  "T11.worker · isolated process, no checkout, credentials, socket or egress",
  { timeout: 45000 },
  async () => {
    const result = await guest.run({ tree: {}, action: "probe", tools: policy().tools });
    assert.deepEqual(result, {
      uid: 1000,
      checkout: false,
      socket: false,
      credentials: [],
      interfaces: ["lo"],
    });
  },
);
test(
  "T3.invoice · private UTC-boundary and integer-cents checks over isolated CSV artifacts",
  { timeout: 180000 },
  async () => {
    const p = policy();
    const scenarios = scenarioSchema
      .array()
      .parse(JSON.parse(readFileSync("examples/private/invoice.json", "utf8")));
    const ids = p.scenarios.map((item) => item.id);
    for (const [error, expected] of [
      ["none", [true, true]],
      ["start", [false, true]],
      ["cent", [true, false]],
    ] as const) {
      const code = [
        'const data=JSON.parse(require("node:fs").readFileSync(0,"utf8"));',
        "const rows=data.invoices.filter(i=>Date.parse(i.at)" +
          (error === "start" ? ">" : ">=") +
          "Date.parse(data.start)&&Date.parse(i.at)<Date.parse(data.end)+86400000);",
        'const body=rows.map(r=>r.id+","+(r.cents+' + (error === "cent" ? "1" : "0") + "));",
        'process.stdout.write(JSON.stringify(["id,cents",...body].join("\\n")));',
      ].join("\n");
      const bytes = artifact({ "src/index.js": code, "src/expected.snap": error }, {});
      const plan = {
        execution: "invoice-" + error,
        binding: binding(p),
        role: "verify" as const,
        created: Date.now(),
        expires: Date.now() + 60000,
        run: "101",
        attempt: 1 as const,
        required: ["holdout"],
        artifact: sha256(bytes),
        scenarios: ids,
        tools: p.tools,
        worker: image,
      };
      const check = await verifyArtifact(plan, bytes, scenarios, guest);
      assert.deepEqual(
        check.scenarios!.map((r) => r.passed),
        expected,
        error,
      );
      assert.equal(check.status, error === "none" ? "pass" : "fail");
      assert.doesNotMatch(JSON.stringify(check), /early|penny|5001/);
    }
  },
);
test(
  "T4.overflow · real Stryker run preserves mandatory targets above 25 mutants",
  { timeout: 360000 },
  async () => {
    const p = policy(),
      tree = await product();
    tree["src/add.ts"] =
      "export function add(a:number,b:number){\n" +
      Array.from(
        { length: 8 },
        (_, i) => "if (a < -" + (i + 1) + " || b < -" + (i + 1) + ") return " + i + ";",
      ).join("\n") +
      "\nif(a<0||b<0) return 0;return a+b;\n}\n";
    const scope = scopeMutation(tree, ["test/add.test.ts"], [], binding(p).tree);
    const result = await guest.run({
      action: "mutation",
      tree,
      scope,
      tools: p.tools,
      config: tree["tsconfig.json"],
    });
    const run = readMutation(scope, result, "overflow");
    const stats = mutationSummary(run, scope.tree, "Medium", p.suite.expected);
    assert.ok(stats.complete && stats.mandatory.length === 1);
    assert.ok(stats.executions > 25, JSON.stringify(stats.counts));
    assert.equal(stats.overrun, stats.executions - 25);
    console.log(
      JSON.stringify({
        generated: stats.generated,
        selected: stats.selected,
        executions: stats.executions,
        overrun: stats.overrun,
      }),
    );
  },
);

test(
  "T3.rewrite · an unchanged greeting test exchanges its external snapshot in the worker",
  { timeout: 240000 },
  async () => {
    const p = policy();
    p.worker = image;
    const file = "src/greeting.test.ts",
      sidecar = "src/__snapshots__/greeting.test.ts.snap";
    const before = {
      ...(await product()),
      "src/greeting.ts": 'export function greeting(name:string){return "Hello, "+name}',
      [file]:
        'import {it,expect} from "vitest"; import {greeting} from "./greeting.js";\n' +
        'it("greeting",()=>expect(greeting("Ada")).toMatchSnapshot());',
      [sidecar]:
        '// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\nexports[`greeting 1`] = `"Hello, Ada"`;\n',
    };
    const after = {
      ...before,
      "src/greeting.ts": 'export function greeting(name:string){return "Hello"}',
      [sidecar]: before[sidecar].replace("Hello, Ada", "Hello"),
    };
    const b = {
      ...binding(p),
      base: gitTreeId(before),
      tree: gitTreeId(after),
      diff: digest(diffOf(before, after)),
    };
    const e = reserve(b, p, { phase: 2, scenarios: [] }, key, Date.now());
    registerDispatch(e, "build", "105", Date.now());
    const { plan } = await claim(e, "build", producer(e, "build"), key, Date.now(), actions(e, true));
    const result = await observeRewrites(plan, before, after, paths(before, after), p.risk, guest);
    assert.deepEqual(result?.tests, [
      {
        test: file + " > greeting",
        originalOnBase: "pass",
        originalOnCandidate: "assertion",
        rewrittenOnBase: "assertion",
        rewrittenOnCandidate: "pass",
      },
    ]);
  },
);

test(
  "T3.rewrite · real Vitest exposes a lost price cap across a rename, input edit and imported helper",
  { timeout: 240000 },
  async () => {
    const p = policy();
    p.worker = image;
    const path = "test/add.test.ts",
      helper = "src/check.ts";
    const before = {
      ...(await product()),
      "src/add.ts": "export function add(a:number,b:number){return Math.min(a+b,100)}",
      [helper]:
        'import {expect} from "vitest";\nexport function check(price:number){expect(price).toBe(100)}',
      [path]:
        'import {expect,test} from "vitest"; import {add} from "../src/add.js"; import {check} from "../src/check.js";\n' +
        'test("adds",()=>expect(add(175,0)).toBe(100));\n' +
        'test("input",()=>{ const n=175; expect(add(n,0)).toBe(Math.min(n,100)) });\n' +
        'test("via helper",()=>check(add(200,0)));',
    };
    const after = {
      ...before,
      "src/add.ts": "export function add(a:number,b:number){return a+b}",
      [helper]: before[helper].replace("toBe(100)", "toBeTruthy()"),
      [path]: before[path]
        .replace('"adds"', '"charges"')
        .replace("toBe(100)", "toBeTruthy()")
        .replace("n=175", "n=50"),
    };
    const b = {
      ...binding(p),
      base: gitTreeId(before),
      tree: gitTreeId(after),
      diff: digest(diffOf(before, after)),
    };
    const e = reserve(b, p, { phase: 2, scenarios: [] }, key, Date.now());
    registerDispatch(e, "build", "105", Date.now());
    const { plan } = await claim(e, "build", producer(e, "build"), key, Date.now(), actions(e, true));
    const result = await observeRewrites(plan, before, after, paths(before, after), p.risk, guest);
    assert.deepEqual(
      result?.tests.sort((a, b) => a.test.localeCompare(b.test)),
      ["charges", "input", "via helper"].map((title) => ({
        test: path + " > " + title,
        originalOnBase: "pass",
        originalOnCandidate: "assertion",
        rewrittenOnBase: "pass",
        rewrittenOnCandidate: "pass",
      })),
    );
  },
);
