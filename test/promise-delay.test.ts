import assert from "node:assert/strict";
import test from "node:test";
import { editId, evidence } from "../src/analysis/evidence.js";
import { checkEvidence } from "../src/evidence/check.js";
import { replay } from "./split-hooks.js";

const path = "polling.test.ts";
const wait = "new Promise(resolve => setTimeout(resolve, 10))";
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);

test("simple Promise delays remain visible as timing advice on either side", (t) => {
  const { report, result } = replay(t, [
    { path, before: "", after: wait },
    { path: "deleted.test.ts", before: wait, after: "" },
    { path: "changed.test.ts", before: wait, after: "new Promise<void>(r => setTimeout(r))" },
  ]);
  assert.equal(report.blocking, 0);
  assert.equal(result.summary.blocking.outstanding, 0);
  const delays = report.findings.filter((f) => f.kind === "runner");
  assert.equal(delays.length, 3);
  for (const f of delays) {
    assert.equal(f.severity, "info");
    assert.equal(f.side, f.path === "deleted.test.ts" ? "before" : "after");
    assert.match(f.review!.reason, /timer resolves a Promise/);
  }
  const raw = evidence(path, "", wait, { protected: [], snapshots: [] });
  assert.equal(
    delays.find((f) => f.path === path)?.id,
    editId(raw.edits.find((e) => e.kind === "runner")!),
  );
});

test("Promise resolver binding and ordinary literal delays support file helpers and inline waits", () => {
  for (const ms of ["", ",0", ", 1_000", ", 2147483647"]) {
    for (const after of [
      `const tick = () => new Promise<void>(done => setTimeout(done${ms}));`,
      `it("reads", async () => { await new Promise(r => setTimeout(r${ms})); expect(read()).toBe(2) })`,
    ]) {
      const report = compare("", after);
      assert.ok(
        report.findings.some((f) => f.kind === "runner" && f.severity === "info"),
        after,
      );
      assert.equal(report.blocking, 0, after);
    }
  }
});

test("a timer cannot excuse a runner setting, arbitrary callback, shadowed name or uncertain duration", () => {
  for (const after of [
    "test.setTimeout(1000)",
    "jest.setTimeout(0)",
    "this.timeout(120)",
    "retry(3)",
    "new Promise(r=>setTimeout(reject,0))",
    "new Promise((r,reject)=>setTimeout(reject,10))",
    "new Promise(r=>setTimeout(()=>r(),10))",
    "new Promise(r=>setTimeout(()=>child.kill(),1))",
    "new Promise(r=>setTimeout(()=>state++,10))",
    "new Promise(r=>setTimeout(r,ms))",
    "new Promise(r=>setTimeout(r,20,42))",
    wait + ";test.setTimeout(99)",
    "const setTimeout = fake; " + wait,
    'import {setTimeout} from "runner"; ' + wait,
    'import setTimeout = require("runner"); ' + wait,
    'import Promise = require("other"); ' + wait,
    "function f(Promise){return " + wait + "}",
    "new Promise(r=>setTimeout(r,2147483648))",
    "new Promise(r=>setTimeout(r,-1))",
    "new Promise(r=>runner.setTimeout(r,10))",
    "setTimeout(()=>process.exit(1),10)",
    "new Promise(r=>setTimeout(r,0.5))",
    "new Promise(async r=>setTimeout(r,10))",
    "new Promise(r=>{r=reject;setTimeout(r,10)})",
    "new Promise(r=>setTimeout?.(r,10))",
    wait + "; const broken = ;",
  ]) {
    const runner = compare("", after).findings.filter((f) => f.kind === "runner");
    assert.ok(runner.length && runner.every((f) => f.severity === "blocking"), after);
  }
});

test("only paired waits qualify and matching accounts for the callback binding", () => {
  assert.equal(compare(wait + ";\nretry(1);", wait + ";retry(1);").findings.length, 0);
  assert.equal(compare("", "const resolve = 30;\n" + wait).blocking, 0);
  const unsafe = "new Promise((ok, resolve) => setTimeout(resolve, 10))";
  for (const [before, after] of [
    ["test.setTimeout(0)", wait],
    [wait, "test.setTimeout(0)"],
    [wait, unsafe],
    [wait, unsafe + ";\n" + wait],
    [unsafe + ";\n" + wait, wait],
  ] as const) {
    assert.ok(
      compare(before, after).findings.some((f) => f.kind === "runner" && f.severity === "blocking"),
      after,
    );
  }
  const report = compare(
    'it("reads",async()=>{expect(read()).toBe(2)})',
    'it("reads",async()=>{await ' + wait + "})",
  );
  assert.ok(report.findings.some((f) => f.kind === "runner" && f.severity === "info"));
  assert.ok(report.findings.some((f) => f.kind === "assertion-removed" && f.severity === "blocking"));
});
