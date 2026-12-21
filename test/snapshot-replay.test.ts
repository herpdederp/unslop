import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { editId, evidenceBatch } from "../src/analysis/evidence.js";
import { snapshotAt, snapshotMismatch } from "../src/analysis/snapshots.js";
import { parseSource } from "../src/analysis/syntax.js";
import { treeTests } from "../src/analysis/test-support.js";
import { needsReplay, rewriteTargets } from "../src/analysis/rewrites.js";
import { checkEvidence } from "../src/evidence/check.js";
import { behavior } from "../src/review/behavior.js";
import { project } from "../src/review/project.js";
import { queue } from "../src/review/queue.js";
import { runtime, vitestRunner } from "../src/review/runner.js";
import { fixture } from "./review-fixture.js";

const testPath = "src/greeting.test.ts",
  product = "src/greeting.ts";
const snapshotPath = "src/__snapshots__/greeting.test.ts.snap";
const owner =
  'import {it,expect} from "vitest";import {greeting} from "./greeting";\nit("greeting",()=>expect(greeting("Ada")).toMatchSnapshot());';
const file = (text: string, key = "greeting 1") =>
  "// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\nexports[" +
  JSON.stringify(key) +
  "] = " +
  JSON.stringify(JSON.stringify(text)) +
  ";\n";
const oldCode = 'export function greeting(name:string){return "Hello, "+name}';
const newCode = 'export function greeting(name:string){return "Hello"}';
const snap = { path: snapshotPath, before: file("Hello, Ada"), after: file("Hello") };
const impl = { path: product, before: oldCode, after: newCode };

test("a generic Error only counts for a matching snapshot key and matcher location", () => {
  const source = parseSource(testPath, owner);
  const key = snapshotMismatch("Error: Snapshot `greeting 1` mismatched")!;
  assert.equal(snapshotAt(source, key, owner.indexOf("toMatchSnapshot"), "greeting"), true);
  assert.equal(snapshotAt(source, key, owner.indexOf("expect(")), false);
  assert.equal(snapshotAt(source, key, owner.indexOf("toMatchSnapshot"), "sibling"), false);
  assert.equal(snapshotAt(source, "other 1", owner.indexOf("toMatchSnapshot")), false);
  assert.equal(snapshotMismatch("Error: Snapshot unavailable"), undefined);
});

test("OffScript 11 missing owners and ambiguous or inactive registrations stay unresolved", () => {
  assert.equal(needsReplay([snapshotPath, product]), true);
  assert.equal(needsReplay([snapshotPath]), false);
  for (const body of [
    "",
    owner + "\n" + owner,
    owner.replace("it(", "it.skip("),
    owner.replace('"greeting"', "name"),
    owner.replace("toMatchSnapshot()", "toMatchSnapshot(label)"),
    owner.replace("toMatchSnapshot()", "toBe(1)"),
  ]) {
    const source: Record<string, string> = body ? { [testPath]: body } : {};
    const batch = evidenceBatch([impl, snap], { protected: [], snapshots: [] }, treeTests(source, source));
    const finding = checkEvidence([impl, snap], [], false, [], {
      lookup: treeTests(source, source),
    }).findings.find((f) => f.kind === "snapshot")!;
    assert.equal(finding.severity, "info");
    assert.match(finding.review!.reason, /Unresolved snapshot owner/);
    assert.deepEqual(rewriteTargets(source, source, [product, snapshotPath], batch), []);
  }
});

test("sidecar keys bind only the matching test on both sides and never print input values", () => {
  const body = 'describe("page",()=>{' + owner.split("\n")[1] + 'it("sibling",()=>expect(1).toBe(1))})';
  for (const key of ["page > greeting 1", "page greeting 1"]) {
    const source = { [testPath]: body };
    for (const output of ["Hello", "Welcome, Ada"]) {
      const changed = { path: snapshotPath, before: file("Hello, Ada", key), after: file(output, key) };
      const lookup = treeTests(source, source);
      const batch = evidenceBatch([impl, changed], { protected: [], snapshots: [] }, lookup);
      const target = rewriteTargets(source, source, [product, snapshotPath], batch);
      const hit = batch.get(snapshotPath)!;
      assert.deepEqual([...hit.affected!], [testPath + " > page > greeting"]);
      assert.deepEqual(target, [
        {
          test: testPath + " > page > greeting",
          path: testPath,
          scope: "page > greeting",
          edits: [editId(hit.edits[0]!)],
        },
      ]);
      const finding = checkEvidence([impl, changed], [], false, [], { lookup }).findings.find(
        (f) => f.kind === "snapshot",
      )!;
      assert.equal(finding.review!.reason.includes("no longer appears"), output === "Hello");
      assert.doesNotMatch(finding.review!.reason, /Ada|Welcome/);
    }
  }
});

test(
  "Git lookup selects an unchanged owner and real Vitest replays both sidecars on both implementations",
  { timeout: 150000 },
  (t) => {
    const f = fixture(t, { [testPath]: owner, [product]: oldCode, [snapshotPath]: snap.before });
    f.write(snapshotPath, snap.after);
    const only = project(f.repo, f.base);
    assert.deepEqual(behavior(only).selection.selected, [testPath]);
    assert.match(queue({ project: only }).items[0]!.why!, /no longer appears/);
    f.write(product, newCode);
    const p = project(f.repo, f.base, f.commit());
    const rt = runtime(".");
    const scratch = resolve(".work");
    mkdirSync(scratch, { recursive: true });
    const report = behavior(p, {
      limit: 0,
      execution: { run: vitestRunner(rt, 30000, scratch), timeout: 30000, identity: rt.identity },
    });
    assert.equal(report.state, "executed");
    assert.equal(report.transition, "expectations-switched", JSON.stringify(report.matrix));
    assert.equal(report.matrix.oldHead.failures[0]?.path, testPath);
    assert.equal(report.matrix.newBase.failures[0]?.path, testPath);
    assert.equal(readFileSync(join(f.repo, snapshotPath), "utf8"), snap.after);
  },
);
