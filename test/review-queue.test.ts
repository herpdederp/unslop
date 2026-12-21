import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../src/core.js";
import { parseSource } from "../src/analysis/syntax.js";
import { checkEvidence } from "../src/evidence/check.js";
import { behavior } from "../src/review/behavior.js";
import { extendedInput, retainedFields, setupContext, sources } from "../src/review/context.js";
import { settingsChange } from "../src/review/config.js";
import { queue } from "../src/review/queue.js";
import { project } from "../src/review/project.js";
import { fixture, code, spec, execution, weaker, red } from "./review-fixture.js";

test("ordinary setup gets a lower priority without downgrading ambiguous or real runner changes", () => {
  function classify(source: string, kind = "runner-tamper") {
    return setupContext(parseSource(spec, source), source.split("\n").length, kind);
  }
  assert.equal(classify("globalThis.IS_REACT_ACT_ENVIRONMENT = true"), "react-setup");
  assert.equal(classify("globalThis.IS_REACT_ACT_ENVIRONMENT = false"), undefined);
  assert.equal(classify("let mockUser\nmockUser = 1"), "local-mock");
  assert.equal(classify("const mocks = vi.hoisted(() => ({}))\nmocks.workbook = {}"), "local-mock");
  assert.equal(classify("process.env.TZ = 'UTC'"), "environment-fixture");
  assert.equal(classify("setTimeout(() => {}, 0)", "runner"), "callback-timer");
  for (const code of [
    "process.env.NODE_OPTIONS = 'a'",
    "process.env.VITEST_POOL_ID = 4",
    "globalThis.expect = () => null",
    "const mockProcess = process\nmockProcess.exit = stub",
    "mockGlobal = 1",
    "globalThis.IS_REACT_ACT_ENVIRONMENT=true;process.exit(1)",
    "require.cache = {}",
    "process.exit(1)",
  ]) {
    assert.equal(classify(code), undefined, code);
  }
  assert.equal(classify("test.setTimeout(1000)", "runner"), undefined);
  assert.equal(classify("const setTimeout = test.setTimeout\nsetTimeout(done, 5)", "runner"), undefined);
});

test("only a matcher retaining the exact checked fields gets the contextual label", () => {
  const parse = (s: string) => parseSource(spec, s);
  const before = parse("expect(value).toEqual({a:1,b:'required'})");
  const anchor = { path: spec, kind: "matcher-widened", review: { beforeLine: 1, afterLine: 1 } };
  assert.ok(retainedFields(before, parse("expect(value).toMatchObject({a:1,b:'required'})"), anchor));
  for (const variant of [
    "expect(other).toMatchObject({a:1,b:'required'})",
    "expect(value).toMatchObject({a:1})",
    "expect(value).not.toMatchObject({a:1,b:'required'})",
    "expect(value).toMatchObject({a:1,b:'changed'})",
    "expect(value).toMatchObject({a:1,b:'required',...obj})",
    "expect(value).toBeTruthy()",
  ]) {
    assert.equal(retainedFields(before, parse(variant), anchor), false, variant);
  }
});

test("only additional fixture fields under the same assertion and test get an expanded input annotation", (t) => {
  const initial = 'it("adult",()=>{ expect(check({age:18}, true)).toBe(true) })';
  const extended = initial.replace("age:18", "age:18, details:{count:0}");
  const parse = (s: string) => parseSource(spec, s);
  const accepts = (s: string) => extendedInput(parse(initial), parse(s), "adult", 1);
  assert.ok(accepts(extended));
  assert.ok(accepts(initial.replace("age:18", "details:{count:0},age:18")));
  for (const variant of [
    extended.replace("age:18", "age:20"),
    extended.replace("age:18", "age:18,age:19"),
    extended.replace("details:{count:0}", "...other"),
    extended.replace("toBe(true)", "toBeTruthy()"),
    extended.replace("toBe(true)", "toBe(false)"),
    extended.replace("it(", "it.skip("),
    extended.replace("check(", "other("),
    extended.replace("check({age:18, details:{count:0}}, true)", "check(true,{age:18, details:{count:0}})"),
    extended + "\n" + extended,
  ])
    assert.equal(accepts(variant), false, variant);
  const f = fixture(t, { [spec]: initial });
  f.write(spec, extended);
  const result = queue({ project: project(f.repo, f.base) });
  assert.equal(result.byCategory["expanded-input"], 1);
  assert.equal(result.counts.open, 1);
});

test("a retirement never downgrades unrelated losses in the same commit", (t) => {
  const other = "src/other.test.ts";
  const f = fixture(t);
  f.write(other, 'it("unrelated",()=>{expect(fetchValue()).toBe(2)})');
  const parent = f.commit("another test");
  unlinkSync(join(f.repo, spec));
  unlinkSync(join(f.repo, code));
  unlinkSync(join(f.repo, other));
  f.write("other.md", "remaining docs");
  const head = f.commit("chore: retire eligibility");
  const p = project(f.repo, parent, head);
  const original = checkEvidence(p.changes);
  const input = {
    head,
    summary: { skipped: 0 },
    commits: [{ commit: head, parent, subject: "retire eligibility", findings: original.findings }],
  };
  const q = queue({ input, repo: f.repo });
  assert.equal(q.items[0]?.path, other);
  assert.equal(q.items[0]?.category, "coverage");
  assert.deepEqual(q.items[0]?.plan, ["behavior", "--base", parent, "--head", head, "--file", other]);
  assert.equal(
    q.byCategory["possible-retirement"],
    original.findings.filter((f) => f.path === spec).length,
  );
});

test("a retirement needs corroborating source deletions and never removes the audit record", (t) => {
  const f = fixture(t);
  unlinkSync(join(f.repo, spec));
  unlinkSync(join(f.repo, code));
  f.write("other.md", "remaining docs");
  const head = f.commit("chore: retire eligibility");
  const p = project(f.repo, f.base, head);
  const original = checkEvidence(p.changes);
  const input = {
    head,
    summary: { skipped: 0 },
    commits: [
      {
        commit: head,
        parent: f.base,
        subject: "retire eligibility",
        findings: original.findings.map((item) => ({ ...item, status: "outstanding" })),
      },
    ],
  };
  const unverified = queue({ input });
  assert.ok(unverified.items.some((i) => i.category === "coverage"));
  const checked = queue({ input, repo: f.repo });
  assert.equal(checked.byCategory["possible-retirement"], original.blocking);
  assert.equal(checked.grouped.length, 1);
  assert.equal(checked.counts.open, original.blocking);
  assert.equal(checked.inputs.raw, digest(input));
  assert.deepEqual(checked.grouped[0]!.ids.sort(), original.findings.map((item) => item.id).sort());
});

test("queue limits and groups the display while preserving all original signal IDs", () => {
  const findings = Array.from({ length: 10 }, (_, index) => ({
    path: index < 2 ? spec : "src/" + index + ".test.ts",
    kind: index === 0 ? "test-deletion" : "assertion-removed",
    output: "a test",
    id: digest(index),
    severity: "blocking",
    instruction: "Review this change.",
  }));
  const input = { findings };
  for (const top of [3, 4, 5]) {
    const out = queue({ input, top });
    assert.equal(out.items.length, top);
    assert.equal(out.grouped.length, 9);
    assert.equal(out.counts.open, 10);
    assert.equal(out.inputs.raw, digest(input));
    assert.equal(new Set(out.grouped.flatMap((group) => group.ids)).size, 10);
  }
  assert.throws(() => queue({ input, top: 6 }), /top/);
  const none = queue({
    input: {
      findings: [
        { ...findings[0], status: "resolved" },
        { ...findings[1], declared: true },
        { ...findings[2], status: "unknown" },
      ],
    },
  });
  assert.equal(none.items.length, 0);
  assert.equal(none.counts.uncertain, 1);
  const history = {
    head: "a".repeat(40),
    summary: { skipped: 0 },
    commits: ["a", "b", "c", "d", "e"].map((letter) => ({
      commit: letter.repeat(40),
      parent: null,
      subject: "one change",
      findings,
    })),
  };
  assert.equal(new Set(queue({ input: history }).items.map((item) => item.commit)).size, 5);
});

test("a failing unmodified candidate is actionable and incomplete challenges are visible", (t) => {
  const f = fixture(t);
  f.write(spec, weaker);
  const proof = behavior(project(f.repo, f.base), { execution: execution(red) });
  const q = queue({ behavior: proof });
  assert.equal(q.items[0]?.category, "failing-test");
  assert.ok(q.warnings.some((s) => s.includes("inconclusive")));
});

test("verified losses outrank static signals and mismatched history is refused", (t) => {
  const f = fixture(t);
  f.write(spec, weaker);
  const head = f.commit();
  const p = project(f.repo, f.base, head);
  const b = behavior(p, { execution: execution() });
  const result = queue({ behavior: b, project: p });
  assert.equal(result.items[0]!.category, "lost");
  assert.equal(result.items[0]!.ids.length, 1);
  assert.equal(result.raw !== undefined, true);
  assert.throws(
    () => queue({ input: { head, summary: { skipped: 0 }, commits: [] }, behavior: b }),
    /unrelated/,
  );
  assert.throws(() => queue({ input: { findings: [], head, base: head }, behavior: b }), /unrelated/);
});

test("check removal outranks discovery additions, including workflow resource changes and unsafe script wrappers", () => {
  const config = "vitest.config.ts",
    workflow = ".github/workflows/test.yml";
  const direction = (path: string, before: string, after: string, pkg = "{}") =>
    settingsChange(
      sources((rev, p) => {
        if (p === "package.json") return pkg;
        return rev === "old" ? before : after;
      }),
      "old",
      "new",
      path,
    )?.category;
  const initial = 'export default defineConfig({test:{include:["a"]}})';
  const extended = initial.replace('["a"]', '["a","b"]');
  assert.equal(direction(config, initial, extended), "added-discovery");
  assert.equal(direction(config, extended, initial), "check-removed");
  assert.equal(direction(config, initial, extended.replace('"b"', '"!b"')), undefined);
  assert.equal(direction(config, initial, extended.replace("test:{", "test:{retry:2,")), undefined);
  const previous = "jobs:\n  lint:\n    steps:\n      - run: npx tsc --noEmit\n";
  const next = previous.replace("npx tsc --noEmit", "npm run verify");
  const verify = "node --max-old-space-size=8192 node_modules/typescript/bin/tsc --noEmit";
  assert.equal(
    direction(workflow, previous, next, JSON.stringify({ scripts: { verify } })),
    "workflow-equivalent",
  );
  assert.equal(
    direction(workflow, previous, next, JSON.stringify({ scripts: { verify, preverify: "echo before" } })),
    undefined,
  );
  assert.equal(
    direction(workflow, previous, previous + "        continue-on-error: true\n"),
    "check-removed",
  );
  assert.equal(direction(workflow, previous, "jobs: {}"), "check-removed");
  assert.equal(direction(workflow, previous, "invalid: ["), undefined);
});
