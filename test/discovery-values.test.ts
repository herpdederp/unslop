import assert from "node:assert/strict";
import test from "node:test";
import { execute, returnedValue } from "../src/discovery/execute.js";
import { readReceipt } from "../src/discovery/model.js";
import { discover } from "../src/discovery/scan.js";
import { pairTest } from "../src/discovery/verify.js";
import { fixture } from "./review-fixture.js";

test("isolated observations distinguish absent fields from undefined, including exact nested paths", () => {
  const [run] = execute(
    [
      {
        source: `return n => [
          {rows:[{"a.b":undefined, "":undefined}], "rows.0.a.b":undefined},
          {rows:[{"":undefined, "a.b":undefined}], "rows.0.a.b":undefined},
          {rows:[{}]},
          {rows:[{"a.b":null}]},
          undefined
        ][n]`,
        scenarios: [0, 1, 2, 3, 4].map((n) => ({ mode: "single", calls: [[n]] })),
      },
    ],
    500,
  );
  assert.ok(run && "results" in run);
  const observations = run.results.map(([o]) => o!);
  assert.deepEqual(observations[0], observations[1]);
  assert.notDeepEqual(observations[0], observations[2]);
  const wire = JSON.stringify(observations);
  assert.deepEqual(observations.map(returnedValue), [
    { rows: [{ "a.b": undefined, "": undefined }], "rows.0.a.b": undefined },
    { rows: [{ "a.b": undefined, "": undefined }], "rows.0.a.b": undefined },
    { rows: [{}] },
    { rows: [{ "a.b": null }] },
    undefined,
  ]);
  assert.deepEqual(observations, JSON.parse(wire));
});

test("lossy array values, getters, prototype fields and oversized paths stay inconclusive", () => {
  const runs = execute(
    [
      "[undefined]",
      "[,]",
      "Object.assign(Array(1),{extra:1})",
      "({ get field(){ throw new Error() } })",
      "({['__proto__']: undefined})",
      "({['x'.repeat(4097)]: undefined})",
    ].map((value) => ({ source: "return () => " + value, scenarios: [{ mode: "single", calls: [[]] }] })),
    500,
  );
  for (const run of runs) assert.deepEqual(run, { results: [[{ kind: "unsupported" }]] });
});

test("generated module checks never silently drop an undefined field in an observed value", () => {
  const subject = { path: "src/items.ts", line: 1, name: "lookup" };
  const create = (fields: string[][]) =>
    pairTest({
      subject,
      related: [{ ...subject, path: "src/legacy.ts" }],
      id: "a".repeat(64),
      title: "difference",
      assumption: "same contract",
      engine: "differential",
      rule: "implementations-disagree",
      priority: 96,
      evidence: "repeated",
      witness: {
        observations: {
          input: [1],
          left: { kind: "return", value: { found: true } },
          leftExample: { assertion: { path: "src/items.test.ts", line: 5 }, expected: { found: true } },
          right: { kind: "return", value: {}, ...(fields.length ? { undefinedPaths: fields } : {}) },
        },
      },
    });
  assert.ok(create([]));
  assert.equal(create([["found"]]), undefined);
});

test("state transitions preserve required fields that allow undefined and detect truly missing ones", (t) => {
  const { repo } = fixture(t, {
    "src/tasks.ts": `
      type Task = {active:boolean | undefined};
      export function transition(state:Task,event:boolean):Task {
        return event ? state : {active:undefined}
      }
      export function brokenTransition(state:Task,event:boolean):Task {
        return event ? {active:undefined} : {} as Task
      }
    `,
  });
  const r = discover(repo, "HEAD", {
    scope: [],
    engines: ["state", "property"],
    cases: 16,
    execute: true,
    maxFunctions: 20,
    seed: 42,
    timeoutMs: 500,
  });
  assert.deepEqual(r.runtime.incomplete, []);
  assert.deepEqual(r.findings.map((f) => [f.subject.name, f.rule]).sort(), [
    ["brokenTransition", "return-shape"],
    ["brokenTransition", "state-domain"],
  ]);
  assert.match(
    JSON.stringify(r.findings.find((f) => f.rule === "state-domain")?.witness),
    /undefinedPaths/,
  );
  assert.deepEqual(readReceipt(JSON.parse(JSON.stringify(r))), r);
});
