import assert from "node:assert/strict";
import test from "node:test";
import { sameMeasurement } from "../src/discovery/experiments.js";
import { engines, recorder } from "../src/discovery/model.js";
import { discover } from "../src/discovery/scan.js";
import { fixture } from "./review-fixture.js";

const options = {
  scope: [],
  engines: [...engines],
  execute: true,
  examples: true,
  cases: 32,
  maxFunctions: 100,
  seed: 42,
  timeoutMs: 500,
};

test("roundoff allowance is bounded and keeps integer IDs, signs, zero and structure distinct", () => {
  const x = 1.25;
  assert.ok(sameMeasurement({ list: [0.1 + 0.2, x] }, { list: [0.3, x + 4 * Number.EPSILON] }));
  assert.ok(!sameMeasurement(x, x + 5 * Number.EPSILON));
  assert.ok(!sameMeasurement(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1));
  assert.ok(!sameMeasurement(Number.MIN_VALUE, 0));
  assert.ok(!sameMeasurement(-Number.MIN_VALUE, Number.MIN_VALUE));
  assert.ok(!sameMeasurement({ a: [1] }, { b: [1] }));
  assert.ok(!sameMeasurement([1], [1, 2]));
});

test("inferred numeric relations allow roundoff while literal contracts stay exact", (t) => {
  const { repo } = fixture(t, {
    "measure.ts": `
      export function normalizeWeight(x:number) {return x===0.3 ? 0.1+0.2 : 0.3}
      export function normalizePrice(x:number) {return x===0.3 ? 0.31 : 0.3}
      export function amount(x:number) {return x===2 ? 0.1+0.2 : 0.3}
    `,
    "measure.test.ts": `import {amount} from "./measure"
      it("exact calculation",()=>expect(amount(2)).toBe(0.3))`,
  });
  const r = discover(repo, "HEAD", options);
  assert.deepEqual(
    r.findings.map((f) => [f.subject.name, f.rule, f.basis]),
    [
      ["amount", "test-example-disagrees", "contract"],
      ["normalizePrice", "not-idempotent", "exploratory"],
    ],
  );
  assert.equal(r.findings.filter((f) => f.priority >= 80).length, 1);
});

test("controls separate repeat counters, unanchored state and interference with a tested result", (t) => {
  const { repo } = fixture(t, {
    "data.ts": `
      let count=0;
      export function issue(key:string) {return key + (++count)}
      let last:string|undefined;
      export function read(key:string) {return last??=key}
      let saved:string|undefined;
      export function first(key:string) {return saved??=key}
    `,
    "data.test.ts": `import {read} from "./data"
      it("one",()=>expect(read("cat")).toBe("cat"))
      it("two",()=>expect(read("dog")).toBe("dog"))`,
  });
  const r = discover(repo, "HEAD", options);
  assert.deepEqual(
    r.findings.map((f) => [f.subject.name, f.rule, f.basis]),
    [
      ["read", "prior-call-changes-result", "corroborated"],
      ["first", "prior-call-changes-result", "exploratory"],
    ],
  );
  assert.deepEqual(
    r.findings.filter((f) => f.priority >= 80).map((f) => f.subject.name),
    ["read"],
  );
  assert.match(JSON.stringify(r.findings[0]!.witness), /"stableControl":true/);
});

test("a tested result contradicting an annotation is a contract conflict", (t) => {
  const { repo } = fixture(t, {
    "parse.ts":
      'export function parse(x:string):number{return x==="empty" ? null as unknown as number : x.length}',
    "parse.test.ts": 'import {parse} from "./parse"; it("legacy",()=>expect(parse("empty")).toBeNull())',
  });
  const r = discover(repo, "HEAD", options);
  assert.deepEqual(
    r.findings.map((f) => [f.rule, f.basis]),
    [["return-shape", "conflicting-contracts"]],
  );
  assert.ok(r.findings[0]!.priority < 80);
  assert.match(JSON.stringify(r.findings[0]!.witness), /"supportingTest"/);
});

test("a new heuristic cannot enter the priority queue on score or repeatability alone", () => {
  const r = recorder({ ...options, head: "1".repeat(40) });
  r.emit({
    engine: "property",
    subject: { path: "a.ts", name: "abc", line: 1 },
    related: [],
    title: "new rule",
    rule: "new",
    priority: 99,
    evidence: "repeated",
    assumption: "unknown",
    witness: {},
  });
  assert.equal(r.ranked()[0]?.basis, "exploratory");
  assert.ok(r.ranked()[0]!.priority < 80);
});
