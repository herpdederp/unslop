import assert from "node:assert/strict";
import test from "node:test";
import { evidenceBatch } from "../src/analysis/evidence.js";
import { checkEvidence } from "../src/evidence/check.js";
import { replay } from "./split-hooks.js";

const imports = 'import { it, beforeEach, afterEach, expect, vi } from "vitest";\n';
const setupImports = 'import * as clock from "./clock"; import "./environment";\n';
const head = "let value: number; const sample = vi.fn(() => 4);\n";
const start =
  'beforeEach(() => { vi.spyOn(clock, "read").mockImplementation(sample); value = clock.read(); });\n';
const storage = "const seen = new Set<number>();\n";
const helper = "function verify() { seen.add(value); expect(seen.size).toBe(1); }\n";
const end = "afterEach(() => { seen.clear(); vi.restoreAllMocks(); });\n";
const get = "get value() { return value; }";
const returned = "return { verify, " + get + " };";
const make = "export function build() {\n" + head + storage + start + helper + end + returned + "}";
const factory = imports + setupImports + make;
const consumer =
  imports +
  'import { build } from "./session.test-support";\n' +
  "const session = build(); const { verify } = session;\n";
const body = (name: string, read: string) =>
  'it("' + name + '", () => { verify(); expect(' + read + ").toBe(4); });\n";
const source = "src/original.test.ts";
const common = imports + setupImports + head + start + storage + helper + end;
function split(module = factory, caller = consumer) {
  return [
    {
      path: source,
      before: common + body("first", "value") + body("second", "value"),
      after: caller + body("first", "session.value"),
    },
    { path: "src/other.test.ts", after: caller + body("second", "session.value") },
    { path: "src/session.test-support.ts", after: module },
  ];
}

test("a split can carry deferred hooks, a shared assertion and a live getter through a setup factory", (t) => {
  const changes = split();
  const report = checkEvidence(changes);
  assert.equal(report.blocking, 0, JSON.stringify(report.findings));
  assert.equal(report.counts.net.tests, 0);
  assert.equal(report.counts.net.assertions, 0);
  assert.equal(report.counts.assertions.uncertain, 3);
  assert.equal(report.counts.assertions.preserved, 0);
  const moves = report.findings.filter((f) => f.kind === "test-moved-unverified");
  assert.equal(moves.length, 1);
  assert.match(moves[0]!.review!.reason, /fixture scope/);
  const strict = evidenceBatch(changes, { protected: [], snapshots: [] });
  assert.ok(strict.get(source)?.edits.some((e) => e.kind === "test-deletion"));
  const { result } = replay(t, changes);
  assert.equal(result.summary.blocking.introduced, 0);
});

test("a factory cannot hide missing checks, changed inputs, dropped cleanup or a different lifetime", () => {
  for (const [before, after] of [
    [start, ""],
    [end, ""],
    ["return value;", "return 4;"],
    [get, "value"],
    ["() => 4", "() => 9"],
    ['"./clock"', '"./other"'],
    ["clock.read()", "4"],
    ["expect(seen.size).toBe(1);", ""],
    ["toBe(1)", "toBeTruthy()"],
    [storage, ""],
    [storage, "const seen = new Set([1]);"],
    [returned, "startService(); " + returned],
    ["function build()", "async function build()"],
    ["function build()", "function build(option)"],
    ["beforeEach(", "if (enabled) beforeEach("],
    ['import "./environment";', ""],
    [returned, "return { ...other, verify, " + get + " };"],
  ] as const) {
    const report = checkEvidence(split(factory.replace(before, after)));
    assert.ok(report.blocking, before + " -> " + after);
    assert.ok(!report.findings.some((f) => f.kind === "test-moved-unverified"), before);
  }
  for (const caller of [
    consumer + "build();",
    consumer + "leak(session);",
    consumer + "session.value = 1;",
    consumer + "(session.value as number)++;",
    consumer + "(session.value)();",
    consumer.replace("build();", "build(3);"),
    consumer.replace("build();", "enabled && build();"),
    consumer.replace("verify }", "verify, value }"),
    consumer.replace("verify }", "verify = noop }"),
  ])
    assert.ok(checkEvidence(split(factory, caller)).blocking, caller);
  for (const changed of ["", "expect(session.value).toEqual(4);", "verify();"]) {
    const files = split();
    files[1]!.after = consumer + 'it("second", () => {' + changed + "});";
    assert.ok(checkEvidence(files).blocking, changed);
  }
});

test("each original caller must still exercise the moved helper, even when another test matches", () => {
  const files = split();
  const unchanged = files[0]!.after!;
  for (const change of [
    "",
    "if (false) verify();",
    "const unused = () => verify();",
    "return; verify();",
  ]) {
    files[0]!.after = unchanged.replace("verify();", change);
    assert.ok(
      checkEvidence(files).findings.some((f) => f.kind === "assertion-removed"),
      change,
    );
  }
  files[0]!.after = unchanged.replace(
    "() => { verify();",
    "async () => { await vi.dynamicImportSettled(); verify();",
  );
  const report = checkEvidence(files);
  assert.equal(
    report.blocking,
    0,
    JSON.stringify(report.findings.filter((f) => f.severity === "blocking")),
  );
});

test("unsupported constructions on both sides cannot hide a changed hook during a rename", () => {
  const session = consumer + body("first", "session.value");
  const unsafe = factory.replace(returned, "return { ...extensions, verify, " + get + " };");
  const changes = [
    { path: source, before: session },
    { path: "src/renamed.test.ts", after: session },
    { path: "src/session.test-support.ts", before: unsafe, after: unsafe.replace(end, "") },
  ];
  assert.ok(checkEvidence(changes).findings.some((f) => f.kind === "test-deletion"));
});

test("a new function boundary cannot silently change captured arguments", () => {
  for (const expression of ["arguments[0]", "this.value"]) {
    const files = split(factory.replace("() => 4", "() => " + expression));
    files[0]!.before = files[0]!.before!.replace("() => 4", "() => " + expression);
    assert.ok(checkEvidence(files).blocking);
  }
});

test("the direct record form follows called helpers through nested suites in both directions", () => {
  const wrapped =
    'describe("group", () => { function read() { return sample(); } it("works", () => expect(read()).toBe(4)); });';
  const files = [
    { path: source, before: common.replace(helper, "") + wrapped },
    {
      path: "src/other.test.ts",
      after:
        imports + 'import { build } from "./session.test-support"; const { sample } = build();' + wrapped,
    },
    {
      path: "src/session.test-support.ts",
      after: factory.replace(helper, "").replace(returned, "return { sample };"),
    },
  ];
  for (const changes of [
    files,
    files.map(({ path, before, after }) => ({ path, before: after, after: before })),
  ]) {
    const result = checkEvidence(changes);
    assert.equal(result.blocking, 0, JSON.stringify(result.findings));
    assert.equal(result.findings.filter((f) => f.kind === "test-moved-unverified").length, 1);
  }
  files[1]!.after = files[1]!.after!.replace("return sample();", "return 4;");
  assert.ok(checkEvidence(files).findings.some((f) => f.kind === "test-deletion"));
});
