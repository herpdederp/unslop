import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { digest } from "../src/core.js";
import { behavior, readBehavior } from "../src/review/behavior.js";
import { contracts } from "../src/review/contracts.js";
import { applyFault, chooseFaults, focusOf } from "../src/review/faults.js";
import { gaps, readGaps } from "../src/review/gaps.js";
import { project, graph, selectTests } from "../src/review/project.js";
import { queue } from "../src/review/queue.js";
import {
  failureText,
  interpret,
  runtime,
  unknownRun,
  vitestRunner,
  type Runner,
} from "../src/review/runner.js";
import {
  code,
  execution,
  fixture,
  green,
  policy,
  red,
  serialized,
  spec,
  suite,
  threshold,
  weaker,
} from "./review-fixture.js";

test("plan binds exact revisions, changed checks, implementation and replayable offsets without executing tests", (t) => {
  const f = fixture(t);
  f.write(spec, weaker);
  const head = f.commit();
  f.write(code, "throw new Error('workspace should not run')");
  const p = project(f.repo, f.base, head);
  const plan = behavior(p);
  assert.equal(plan.state, "plan");
  assert.deepEqual(plan.changedTests, [spec + " > adult"]);
  assert.deepEqual(plan.targets, [code]);
  assert.deepEqual(plan.scopes.oldBase.mapping, [{ test: spec, targets: [code] }]);
  const fault = plan.faults[0]!;
  assert.equal(fault.owner, "eligible");
  assert.equal(fault.operator, "boundary");
  const both = graph(f.repo, p.head, p.head, [spec]);
  assert.equal(applyFault(both, fault).files[code], policy.replace(">=", ">"));
  assert.throws(() => applyFault(both, { ...fault, to: "<" }), /preimage/);
  const replay = behavior(p, { only: fault.id });
  assert.equal(replay.state, "plan");
  assert.deepEqual(replay.faults, [fault]);
  assert.throws(() => behavior(p, { only: digest("other") }), /unknown-fault/);
  assert.throws(() => behavior(p, { target: ["other.ts"] }), /not-reachable/);
  assert.equal(readFileSync(join(f.repo, code), "utf8"), "throw new Error('workspace should not run')");
});

test("stable kills discriminate losing, retaining, gaining and surviving with the same production fault", (t) => {
  const f = fixture(t);
  for (const [change, result] of [
    [weaker, "lost"],
    [suite.replace("toBe", "toEqual"), "retained"],
  ] as const) {
    f.write(spec, change);
    const raw = behavior(project(f.repo, f.base), { execution: execution() });
    const report = readBehavior(serialized(raw));
    assert.equal(report.transition, "both-accept");
    assert.equal(report.trials[0]!.outcome, result);
    assert.throws(() => readBehavior({ ...raw, transition: "other" }), /edited/);
  }
  f.write(spec, weaker);
  const weak = f.commit("weak");
  for (const [change, result] of [
    [suite, "gained"],
    [weaker.replace("20", "19"), "survived"],
  ] as const) {
    f.write(spec, change);
    const r = readBehavior(behavior(project(f.repo, weak), { execution: execution() }));
    assert.equal(r.trials[0]!.outcome, result);
  }
});

test("the cross matrix exposes a rewritten expectation without calling a changed contract a mutation loss", (t) => {
  const f = fixture(t);
  f.write(code, policy.replace("18", "19"));
  f.write(spec, suite.replace("true", "false"));
  const p = project(f.repo, f.base);
  const run: Runner = (g) =>
    g.files[code]!.includes("19") === g.files[spec]!.includes("false") ? green(g) : red(g);
  const raw = behavior(p, { execution: execution(run) });
  const r = readBehavior(raw);
  assert.deepEqual(
    Object.values(r.matrix).map((m) => m.status),
    ["passed", "assertion", "assertion", "passed"],
  );
  assert.equal(r.transition, "expectations-switched");
  assert.equal(r.trials[0]!.outcome, "inconclusive");
  assert.equal(queue({ behavior: raw }).items[0]?.category, "transition");
});

test("an unstable, broken or missing control and changed discovery cannot become a loss", (t) => {
  const f = fixture(t);
  f.write(spec, weaker);
  const p = project(f.repo, f.base);
  let counter = 0;
  const runs: Runner[] = [
    (g) => (g.files[spec] === weaker ? unknownRun("timeout") : threshold(g)),
    (g) => (counter++ % 2 ? green(g) : red(g)),
    (g) =>
      g.files[code]?.includes("> 18") && g.files[spec] === weaker
        ? { ...green(g), tests: digest("missing") }
        : threshold(g),
    (g) => (g.files[spec] === weaker ? red(g) : green(g)),
  ];
  for (const run of runs) {
    const report = readBehavior(behavior(p, { execution: execution(run) }));
    assert.equal(report.trials[0]!.outcome, "inconclusive");
  }
  unlinkSync(join(f.repo, spec));
  const deleted = readBehavior(behavior(project(f.repo, f.base), { execution: execution() }));
  assert.equal(deleted.matrix.newHead.status, "empty");
  assert.equal(deleted.trials[0]!.outcome, "inconclusive");
});

test("an incompatible new suite on the base prevents a mutation claim", (t) => {
  const f = fixture(t);
  f.write(spec, weaker);
  f.write(code, policy + "// new interface\n");
  const run: Runner = (g) =>
    g.files[code] === policy && g.files[spec] === weaker ? unknownRun("setup-error") : threshold(g);
  const report = readBehavior(behavior(project(f.repo, f.base), { execution: execution(run) }));
  assert.equal(report.matrix.newBase.status, "unknown");
  assert.equal(report.transition, "inconclusive");
  assert.equal(report.trials[0]!.outcome, "inconclusive");
});

test("a replacement test in another file can preserve protection and explicit test selection is respected", (t) => {
  const f = fixture(t, {
    [code]: policy,
    [spec]: suite,
    "src/other.test.ts": suite.replace("adult", "other"),
  });
  f.write(spec, weaker);
  const p = project(f.repo, f.base);
  const wide = readBehavior(behavior(p, { execution: execution() }));
  assert.equal(wide.trials[0]!.outcome, "retained");
  const selected = selectTests(p, [spec]);
  assert.deepEqual(selected.selected, [spec]);
  assert.deepEqual(selected.unselected, ["src/other.test.ts"]);
  const narrow = readBehavior(behavior(p, { execution: execution(), file: [spec] }));
  assert.equal(narrow.trials[0]!.outcome, "lost");
});

test("a fixture and its data move with the tests, regardless of which implementation runs", (t) => {
  const helper = "src/__fixtures__/fake-table.ts",
    data = "src/__fixtures__/values.json";
  const f = fixture(t, {
    [spec]: 'import "./__fixtures__/fake-table"\n' + suite,
    [code]: policy,
    [helper]: 'import "./values.json"\nexport const fake = false',
    [data]: '{"v":1}',
  });
  f.write(data, '{"v":2}');
  f.write(helper, 'import "./values.json"\nexport const fake = true');
  f.write(spec, 'import "./__fixtures__/fake-table"\n' + weaker);
  const p = project(f.repo, f.base);
  const old = graph(f.repo, p.base, p.head, [spec]),
    next = graph(f.repo, p.head, p.base, [spec]);
  assert.equal(old.files[data], '{"v":1}');
  assert.equal(next.files[data], '{"v":2}');
  assert.match(old.files[helper]!, /false/);
  assert.match(next.files[helper]!, /true/);
  assert.deepEqual(behavior(p).targets, [code]);
  assert.throws(() => behavior(p, { target: [helper] }), /not-reachable/);
});

test("fault selection favors the changed assertion over an adjacent untouched check", () => {
  const source = 'export function links(id){ return [make("/first",id), make("/second",id)] }';
  const before =
    'it("links",()=>{expect(links(1)[0]).toBe("/first?id=1");expect(links(1)[1]).toBe("/second?id=1")})';
  const after = before.replace('toBe("/second?id=1")', "toBeTruthy()");
  const focus = focusOf([{ path: spec, before, after }]);
  const [first] = chooseFaults({ [code]: source }, [code], [code], focus, [], 1);
  assert.equal(first?.from, 'make("/second",id)');
});

test("explicit faults must be unique in the selected production file", () => {
  const files = { [code]: policy + policy };
  const proposed = { path: code, from: ">=", to: ">" };
  const choose = (f: typeof proposed & { line?: number }) =>
    chooseFaults(files, [code], [code], focusOf([]), [f], 1);
  assert.throws(() => choose(proposed), /match-once/);
  assert.throws(() => choose({ ...proposed, path: "../escape.ts" }));
  assert.throws(() => choose({ ...proposed, path: spec }), /outside-targets/);
  assert.equal(choose({ ...proposed, line: 2 })[0]!.line, 2);
  assert.throws(() => choose({ ...proposed, to: ">=" }));
});

test("abbreviated object messages include the actual differing values in the short review", () => {
  const summary = failureText({
    path: spec,
    line: 1,
    column: 1,
    name: "link",
    assertion: "expect(link).toStrictEqual(expected)",
    message: "AssertionError: expected { returns: '/prep' } to strictly equal { Object (returns) }",
    diff: "- Expected\n+ Received\n-   /prep?deal=1\n+   /prep",
  });
  assert.match(summary, /\/prep\?deal=1/);
  assert.doesNotMatch(summary, /- Expected/);
});

test("the runner separates setup assertions, skipped cases, incomplete reports and runtime errors", () => {
  const root = resolve(".work");
  const body = 'beforeEach(()=>{expect(false).toBe(true)})\nit("adult",()=>{expect(false).toBe(true)})';
  const g = { files: { [spec]: body }, tests: [spec], links: {}, dynamic: [], unresolved: [] };
  function simulate(line: number, kind: string, status = "failed", count = 1) {
    const name = join(root, spec);
    return interpret(
      g,
      root,
      {
        success: false,
        numTotalTests: count,
        numPassedTests: 0,
        numFailedTests: 1,
        testResults: [
          {
            name,
            status: "failed",
            message: "",
            assertionResults: [
              {
                fullName: "adult",
                status,
                failureMessages: [kind + ": sample\n    at " + name + ":" + line + ":31"],
              },
            ],
          },
        ],
      },
      1,
    );
  }
  assert.equal(simulate(2, "AssertionError").status, "assertion");
  for (const entry of [
    simulate(1, "AssertionError"),
    simulate(2, "TypeError"),
    simulate(2, "AssertionError", "pending"),
    simulate(2, "AssertionError", "failed", 2),
    interpret(g, root, {}, 0),
  ])
    assert.equal(entry.status, "unknown");
});

test(
  "real Vitest runs protect the checkout, reproduce a loss and validate an independent boundary case",
  { timeout: 180_000 },
  (t) => {
    const f = fixture(t);
    f.write(spec, weaker);
    f.write("vitest.config.ts", "throw new Error('must not load')");
    f.write(".env", "UNSLOP_FAKE_SENTINEL=secret");
    const rt = runtime(".");
    const scratch = resolve(".work", "runner-" + f.base);
    mkdirSync(scratch, { recursive: true });
    const prior = readdirSync(scratch);
    const exec = { identity: rt.identity, run: vitestRunner(rt, 30000, scratch), timeout: 30000 };
    const p = project(f.repo, f.base);
    const b = behavior(p, { execution: exec, limit: 1 });
    assert.equal(b.state, "executed");
    assert.equal(b.trials[0]?.outcome, "lost", JSON.stringify(b.matrix));
    assert.equal(b.trials[0]!.old.failures[0]?.line, 3);
    assert.match(b.trials[0]!.old.failures[0]?.diff ?? "", /false/);
    assert.equal(b.stats.invocations, 8);
    assert.deepEqual(p.omitted, [".env"]);
    const rules = contracts.parse(JSON.parse(readFileSync("examples/review/boundary.json", "utf8")));
    const g = gaps(p, { execution: exec, contracts: rules, limit: 1 });
    const parsed = readGaps(serialized(g));
    assert.equal(parsed.trials[0]?.outcome, "gap", JSON.stringify(parsed.trials));
    assert.equal(parsed.trials[0]?.challenged.failures[0]?.name, "adults.2");
    const q = queue({ behavior: b, gaps: g });
    const primary = q.items[0]!;
    assert.equal(primary.category, "lost");
    assert.deepEqual(primary.caseIds, ["adults.2"]);
    assert.ok(primary.ids.length > 0);
    assert.ok(!q.items.some((item) => item.category === "gap" || item.category === "coverage"));
    assert.equal(readFileSync(join(f.repo, spec), "utf8"), weaker);
    assert.deepEqual(readdirSync(scratch), prior);
    const matcher =
      'import {it,expect} from "vitest"\nit("objects",()=>expect({a:1,b:2}).toMatchObject({a:3}))';
    const mismatch = exec.run({
      tests: [spec],
      files: { [spec]: matcher },
      dynamic: [],
      links: {},
      unresolved: [],
    });
    assert.equal(mismatch.status, "assertion");
    assert.match(mismatch.failures[0]!.diff!, /"a": 1/);
    const wrapped = exec.run({
      tests: [spec],
      files: {
        [spec]: 'import {it} from "vitest";import {check} from "./helper";it("bad",()=>check())',
        "src/helper.ts": 'import {expect} from "vitest";export const check=()=>expect(1).toBe(2)',
      },
      dynamic: [],
      links: {},
      unresolved: [],
    });
    assert.equal(wrapped.status, "unknown");
  },
);
