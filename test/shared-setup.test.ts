import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { evidenceBatch, type Change } from "../src/analysis/evidence.js";
import { checkEvidence } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";
import { replay } from "./split-hooks.js";

const core = 'import { it, describe, expect, beforeEach, afterEach, rstest } from "@rstest/core";\n';
const begin = "beforeEach(() => { rstest.useFakeTimers(); });\n";
const end = "afterEach(() => { rstest.useRealTimers(); });\n";
const hooks = begin + end;
const fixture = "const quantities = [3, 5];\n";
const exported = "export " + fixture;
const helper = "src/cart.testing.ts";
const source = "src/cart.test.ts";
const named = 'import { quantities } from "./cart.testing";\n';
const bare = 'import "./cart.testing";\n';
const cases = [
  'it("one", () => { expect(quantities[0]).toBe(3); expect(quantities.length).toBe(2); });\n',
  'it("two", () => { expect(quantities[1]).toBe(5); });\n',
];

function split(left: string, right: string, shared: string, prior?: string, rows = cases): Change[] {
  return [
    { path: source, before: core + left + rows.join("") },
    ...rows.map((row, i) => ({ path: "src/part" + i + ".test.ts", after: core + right + row })),
    { path: helper, before: prior, after: shared },
  ];
}

const simple = [
  'describe("price",()=>{it("one",()=>expect(price(2)).toBe(4));});',
  'it.each([{id:2, want:4},{id:3, want:6}] as const)("price $id",({id,want})=>{expect(price(id)).toBe(want);});',
];
const extracted = () => split(fixture + hooks, named, core + exported + hooks);
const moved = (now: string) => split(named, named, core + exported + now, core + exported + hooks);
function preserves(changes: Change[], count = 3) {
  const report = checkEvidence(changes);
  assert.equal(report.blocking, 0, JSON.stringify(report.findings));
  assert.equal(report.counts.assertions.preserved, count);
  assert.equal(report.findings.filter((f) => f.kind === "test-moved").length, 2);
}
function loss(changes: Change[], label: string) {
  const report = checkEvidence(changes);
  assert.ok(
    report.findings.some((f) => f.kind === "test-deletion" && f.severity === "blocking"),
    label,
  );
  assert.ok(!report.findings.some((f) => f.kind === "file-moved" || f.kind === "test-moved"), label);
}

test("a bare import of a changed module preserves equivalent timer hooks and parameterized tests", (t) => {
  const changes = split(hooks, bare, core + hooks, undefined, simple);
  const { result } = replay(t, changes);
  preserves(changes, 2);
  assert.equal(result.summary.blocking.introduced, 0);
  assert.equal(result.endpoints.net.tests, 0);
});

test("a bare setup import can carry an ordered action even without a hook registration", () => {
  const changes = (left: string, right = left) => split(left, bare, core + right, undefined, simple);
  preserves(changes("const cache = new Map();"), 2);
  const step = "const value=3; configure(value);";
  const report = checkEvidence(changes(step));
  assert.equal(report.blocking, 0);
  assert.equal(report.findings.filter((f) => f.kind === "test-moved-unverified").length, 2);
  assert.equal(report.counts.assertions.uncertain, 2);
  for (const next of ["", "const value=4; configure(value);", step + "run();", "if (ready) configure(3);"])
    loss(changes(step, next), "changed startup action " + next);
  loss(changes("", step), "new startup action");
  loss(changes(hooks, step), "lost hooks");
});

test("a mixed fixture export and top-level hooks can move together in both directions", (t) => {
  const changes = extracted();
  const { result } = replay(t, changes);
  assert.equal(result.summary.blocking.introduced, 0);
  preserves(changes.toReversed());
  preserves(changes.map(({ path, before, after }) => ({ path, before: after, after: before })));
  preserves(split(named + hooks, named, core + exported + hooks, exported));
  const alias = extracted();
  for (const c of alias.slice(1, 3))
    c.after = c
      .after!.replace(named, 'import { quantities as qty } from "./cart.testing.js";\n')
      .replaceAll("quantities[", "qty[")
      .replace("quantities.length", "qty.length");
  preserves(alias);
});

test("a split can extract a passive table and its helpers while leaving hooks inline", () => {
  const input = "const quantities = [3, 5]; function read(n: number){ return n * 2; }";
  const rows = [
    'it.each(quantities)("price %d", n=>expect(read(n)).toBe(n+n));',
    'it("total",()=>expect(read(quantities[1])).toBe(10));',
  ];
  for (const suffix of ["test-support", "test-helpers"]) {
    const load = 'import { quantities, read } from "./price.' + suffix + '";';
    function files(module: string) {
      const changes = split(input + hooks, load + hooks, module, undefined, rows);
      changes.at(-1)!.path = "src/price." + suffix + ".ts";
      return changes;
    }
    const shared = input + "export { quantities, read };";
    const changes = files(shared);
    preserves(changes, 2);
    preserves(
      changes.map(({ path, before, after }) => ({ path, before: after, after: before })),
      2,
    );
    for (const next of [
      shared.replace("3, 5", "5"),
      shared.replace("n * 2", "n * 3"),
      shared + "start();",
      shared + 'import "./environment";',
    ])
      loss(files(next), next);
    const existing = files(shared);
    existing[0]!.before = core + load + hooks + rows.join("");
    existing.at(-1)!.before = shared + "function unrelated(){return 1;}";
    preserves(existing, 2);
  }
});

test("an explicit installer permits independent fixtures but cannot execute additional actions", () => {
  const call = 'import { install } from "./cart.testing"; install();';
  const body = core + exported + "export function install(){" + hooks + "}";
  preserves(split(hooks, call, body, undefined, simple), 2);
  loss(split(hooks, call, body.replace(begin, "reset();" + begin), undefined, simple), "extra action");
});

test("an exported function keeps its captures and callback aliases when extracted", () => {
  const fn = "function total() {return quantities[0]! + quantities[1]!;}\n";
  const rows = ['it("sum",()=>expect(total()).toBe(8));', 'it("double",()=>expect(2*total()).toBe(16));'];
  const left = fixture + fn + "beforeEach(()=>prime(total()));" + end;
  const right = 'import { total } from "./cart.testing";';
  const shared = core + fixture + "export " + fn + "beforeEach(()=>prime(total()));" + end;
  preserves(split(left, right, shared, undefined, rows), 2);
  loss(split(left, right, shared.replace("[3, 5]", "[3, 6]"), undefined, rows), "changed capture");
});

test("named module teardown loss surfaces for a split, a pure move and a case-only move", (t) => {
  const changes = moved(begin);
  const { result } = replay(t, changes);
  assert.ok(result.summary.blocking.introduced > 0);
  loss(changes, "split");
  for (const path of ["src/Cart.test.ts", "src/basket.test.ts"]) {
    const before = changes[0]!.before!;
    loss([changes[0]!, { path, after: before }, changes.at(-1)!], path);
  }
  for (const replacement of [
    end + begin,
    begin + hooks,
    begin + end.replace("afterEach", "afterAll"),
    hooks.replace("useFakeTimers", "resetModules"),
  ])
    loss(moved(replacement), replacement);
});

test("Rstest mock and hoisted setup compare callback, target, bindings and order", () => {
  const mock = 'const client = rstest.hoisted(() => ({ id: 5 }));\nrstest.mock("./api", () => client);\n';
  const before = core + exported + mock + hooks;
  preserves(split(fixture + mock + hooks, named, before));
  for (const different of [
    mock.split("\n")[0]!,
    mock.replace("5", "6"),
    mock.replace("./api", "./different"),
    mock.replace("client);", "other);"),
    "",
  ]) {
    loss(split(named, named, core + exported + different + hooks, before), different);
  }
  loss(split(named, named, core + exported + hooks + mock, before), "registration order");
});

test("unproven runtime imports never cancel losses or lend confidence to a match", () => {
  const shared = core + exported + hooks;
  for (const [description, entry, body] of [
    ["re-export", named, 'export { quantities } from "./other";' + hooks],
    ["conditional", named, core + exported + "if (enabled) {" + hooks + "}"],
    ["cycle", named, 'import { loop } from "./part0.test";' + shared],
    ["unresolved side effect", named, 'import "./environment";' + shared],
    ["missing export", named, core + hooks],
    ["missing module", named, undefined],
    ["unused import", 'import { quantities as unused } from "./cart.testing";' + fixture, shared],
  ] as const) {
    const changes = split(fixture + hooks, entry, body ?? "");
    if (body === undefined) changes.pop();
    loss(changes, description);
    const losses = checkEvidence(changes).findings.filter(
      (f) => f.kind === "test-deletion" || f.kind === "assertion-removed",
    );
    assert.ok(
      losses.every((f) => f.review?.confidence === "contextual"),
      description,
    );
  }
  for (const statement of [
    'import type { quantities } from "./cart.testing";',
    'import { type quantities } from "./cart.testing";',
  ]) {
    loss(split(fixture + hooks, statement + fixture, shared), statement);
  }
  const ambiguous = extracted();
  ambiguous.push({ path: "src/cart.testing.tsx", after: shared });
  loss(ambiguous, "ambiguous module");
  assert.ok(
    checkEvidence(ambiguous)
      .findings.filter((f) => f.kind === "test-deletion")
      .every((f) => f.review?.confidence === "contextual"),
  );
});

test("a verified mixed split retains a real lost assertion, duplicate and newly skipped tests", () => {
  const changes = extracted();
  changes[1]!.after = changes[1]!.after!.replace("expect(quantities.length).toBe(2);", "");
  const report = checkEvidence(changes);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === "blocking").map((f) => [f.kind, f.path, f.output, f.side]),
    [["assertion-removed", source, "one", "before"]],
  );
  assert.equal(report.counts.assertions.removed, 1);
  for (const mode of ["skip", "duplicate"]) {
    const files = extracted();
    if (mode === "skip") files[1]!.after = files[1]!.after!.replace("it(", "it.skip(");
    else files.push({ path: "src/another.test.ts", after: files[1]!.after });
    assert.ok(
      checkEvidence(files).findings.some((f) => f.kind === "test-deletion" && f.output === "one"),
      mode,
    );
  }
});

test("a named-file hook checks changed mixed modules while keeping its output scoped", (t) => {
  const temp = temporary("mixed-split");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet"]);
  mkdirSync(join(repo, "src"));
  const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
  const changes = split(named + hooks, named, core + exported + hooks, exported);
  for (const c of changes) if (c.before) put(c.path, c.before);
  git(repo, ["add", "--all"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  unlinkSync(join(repo, source));
  for (const c of changes) if (c.after) put(c.path, c.after);
  const report = () => scan({ repo, base, file: [source] }).report;
  assert.equal(report().blocking, 0);
  assert.deepEqual(report().files, [source]);
  put(helper, core + exported + begin);
  assert.ok(report().findings.some((f) => f.kind === "test-deletion" && f.path === source));
});

test("destructured hoisted mocks survive extraction only with the same bindings and behavior", () => {
  const mock =
    'const { spy, run: invoke } = rstest.hoisted(() => ({spy:rstest.fn(),run:rstest.fn()}));rstest.mock("./billing",()=>({spy,invoke}));';
  const original = fixture + mock + hooks;
  const shared = core + exported + mock + hooks;
  preserves(split(original, named, shared));
  for (const change of [
    mock.replace("run: invoke", "other: invoke"),
    mock.replace("spy,invoke", "invoke,spy"),
    mock.replace("spy:rstest.fn()", "spy:rstest.fn(()=>7)"),
  ]) {
    loss(split(original, named, shared.replace(mock, change)), change);
  }
});

test("a moved fixture keeps the export it reads across import syntax changes", () => {
  const qty = "const quantities=()=>read();";
  const rows = ['it("a",()=>expect(quantities()).toBe(3));', 'it("b",()=>expect(2*quantities()).toBe(6));'];
  const original = 'import {read} from "./data";' + qty + hooks;
  const shared = core + 'import * as api from "./data"; export const quantities=()=>api.read();' + hooks;
  preserves(split(original, named, shared, undefined, rows), 2);
  loss(split(original, named, shared.replace("./data", "./other"), undefined, rows), "different module");
  loss(split(original, named, shared.replace("api.read", "api.peek"), undefined, rows), "different method");
});

test("unresolved setup has contextual confidence even without a setup filename convention", () => {
  const changes = extracted().slice(0, -1);
  for (const change of changes)
    if (change.after) change.after = change.after.replace("./cart.testing", "./helpers");
  loss(changes, "missing ordinary file");
  const report = checkEvidence(changes);
  for (const f of report.findings.filter(
    (f) => f.kind === "test-deletion" || f.kind === "assertion-removed",
  )) {
    assert.equal(f.review?.confidence, "contextual");
    assert.match(f.review!.reason, /Candidate setup in src\/part[01]\.test\.ts:2 .*relative import/);
  }
  const reverse = changes.map(({ path, before, after }) => ({ path, before: after, after: before }));
  const parent = checkEvidence(reverse).findings.find((f) => f.kind === "test-deletion")!;
  assert.match(parent.review!.reason, /Parent setup in src\/part[01]\.test\.ts:2 .*relative import/);
});

test("opaque top-level fixture actions never prove a setup move", () => {
  for (const extra of [
    "const result=++counter;",
    "const result=--counter;",
    "const result=counter++;",
    "const result=run();",
    "const result=await run();",
    "const result=(item.value=3);",
    "const result=(()=>change())();",
  ]) {
    const changes = extracted();
    changes.at(-1)!.after += extra;
    loss(changes, extra);
    const items = checkEvidence(changes).findings.filter((f) => f.kind === "test-deletion");
    assert.ok(
      items.every((f) => f.review?.confidence === "contextual"),
      extra,
    );
  }
});

test("edits to ordinary imports mentioning hooks in prose never reclassify unchanged assertions", () => {
  const before = 'import {price} from "./data";' + simple.join("");
  const changes = [
    { path: source, before, after: before + 'it("new",()=>expect(price(8)).toBe(16))' },
    {
      path: "src/data.ts",
      before: "// after an update and before a read\nexport function price(n:number){return n*2}",
      after:
        "// after an update and before a read\nexport function price(n:number){return Math.floor(n*2)}",
    },
  ];
  const report = checkEvidence(changes);
  assert.equal(report.counts.assertions.preserved, 2);
  assert.equal(report.counts.assertions.uncertain, 0);
  assert.ok(!report.findings.some((f) => f.kind === "test-setup-changed"));
});

test("a file rename with an incidental local helper edit keeps the original test checks", () => {
  const util = 'function prepare(){ return tools.makeTemp("old-prefix"); }';
  const tests =
    'it("first",()=>expect(prepare().ok).toBe(true));it("second",()=>expect(prepare().status).toBe(0));';
  const changes = [
    { path: source, before: core + util + tests },
    { path: "src/renamed.test.ts", after: core + util.replace("old-prefix", "new-prefix") + tests },
  ];
  preserves(changes, 2);
});

test("an identical test moved to a different directory must retain its relative mock target", () => {
  const body = 'vi.mock("./api",()=>({price:()=>4}));it("price",()=>expect(price()).toBe(4));';
  loss(
    [
      { path: source, before: body },
      { path: "src/nested/cart.test.ts", after: body },
    ],
    "different relative mock target",
  );
});

test("a fixture alias plus a missing assertion reports only the real loss", () => {
  const changes = extracted();
  for (const c of changes.slice(1, 3))
    c.after = c
      .after!.replace(named, 'import { quantities as qty } from "./cart.testing";')
      .replace("expect(quantities.length).toBe(2);", "")
      .replaceAll("quantities[", "qty[");
  const r = checkEvidence(changes);
  assert.deepEqual(
    r.findings.filter((f) => f.severity === "blocking").map((f) => [f.kind, f.output]),
    [["assertion-removed", "one"]],
  );
  assert.equal(r.counts.assertions.preserved, 2);
});

test("an unrelated, uncalled installer in a fixture library cannot invalidate a test retitle", () => {
  const library = "src/library.ts";
  const use = 'import { quantities } from "./library";';
  const before = "export const quantities = [3,5];export function optional(){" + hooks + "}";
  const changed = before.replace(end, "");
  const rows = cases.join("");
  const changes = [
    { path: source, before: core + use + rows, after: core + use + rows.replace('"one"', '"first"') },
    { path: library, before, after: changed },
  ];
  const report = checkEvidence(changes);
  assert.equal(report.blocking, 0);
  assert.ok(report.findings.some((f) => f.kind === "test-renamed"));
  const called = 'import { quantities,optional } from "./library";optional();';
  const invoked = split(called, called, core + changed, core + before);
  invoked.at(-1)!.path = library;
  loss(invoked, "called installer lost teardown");
});

test("an explicit installer can export a fixture used by the same moved tests", () => {
  const setup = 'import { install,quantities } from "./cart.testing";install();';
  const body = core + exported + "export function install(){" + hooks + "}";
  preserves(split(fixture + hooks, setup, body));
  loss(split(fixture + hooks, setup, body.replace("[3, 5]", "[3, 8]")), "different exported value");
});

test("invoked setup wrappers and immediate callbacks cannot silently lose their hooks", () => {
  const before = core + named + cases.join("");
  const regular = before.replace("./cart.testing", "./library");
  for (const wrapper of [
    "function init(){" + hooks + "}init();",
    "(()=>{" + hooks + "})();",
    "const enable=()=>{" + hooks + "};enable();",
    "const init=()=>{" + hooks + "};register(init);",
    "function recurse(){recurse();" + hooks + "}recurse();",
  ]) {
    const changes = [
      { path: source, before: regular },
      { path: "src/moved.test.ts", after: regular },
      { path: "src/library.ts", before: core + exported + wrapper, after: core + exported },
    ];
    loss(changes, wrapper);
    assert.ok(
      checkEvidence(changes)
        .findings.filter((f) => f.kind === "test-deletion")
        .every((f) => f.review?.confidence === "contextual"),
      wrapper,
    );
  }
});

test("an exported destructured hoisted mock retains its field identities and aliases", () => {
  const mock = "const {spy,run: invoke}=rstest.hoisted(()=>({spy:rstest.fn(),run:rstest.fn()}));";
  const rows = [
    'it("spy",()=>expect(spy).toHaveBeenCalledOnce());',
    'it("call",()=>expect(invoke).toHaveBeenCalledOnce());',
  ];
  const use = 'import {spy,invoke} from "./cart.testing";';
  const shared = core + "export " + mock + hooks;
  preserves(split(mock + hooks, use, shared, undefined, rows), 2);
  loss(
    split(mock + hooks, use, shared.replace("run: invoke", "other: invoke"), undefined, rows),
    "swapped field",
  );
  loss(
    split(mock + hooks, use, shared.replace("spy:rstest.fn()", "spy:rstest.fn(()=>1)"), undefined, rows),
    "changed implementation",
  );
});

test("a helper moved into a subdirectory must still load the same module inside hooks and mock factories", () => {
  for (const mock of [
    'rstest.mock("./api",()=>1);',
    'beforeEach(()=>rstest.doMock("./api",()=>1));',
    'beforeEach(()=>import("./api"));',
    'beforeEach(()=>require("./api"));',
    'rstest.mock("client",()=>import("./api"));',
  ]) {
    const files = split(fixture + mock + hooks, named, core + exported + mock + hooks);
    for (const change of files.slice(1)) change.path = change.path.replace("src/", "src/nested/");
    loss(files, "new target " + mock);
    files.at(-1)!.after = files.at(-1)!.after!.replace("./api", "../api");
    preserves(files);
  }
});

test("a local export list can expose the same fixture before or after its declaration", () => {
  const list = "export { quantities as samples, type Row };\n";
  const use = 'import { samples as qty } from "./cart.testing";\n';
  for (const body of [list + fixture, fixture + list]) {
    const changes = split(fixture + hooks, use, core + "type Row = number;\n" + body + hooks);
    for (const c of changes.slice(1, 3)) c.after = c.after!.replaceAll("quantities", "qty");
    preserves(changes);
    preserves(changes.map(({ path, before, after }) => ({ path, after: before, before: after })));
    changes.at(-1)!.after = changes.at(-1)!.after!.replace("[3, 5]", "[3, 6]");
    loss(changes, "changed exported value");
  }
  for (const extra of [
    "export { quantities };",
    "export { other as quantities };",
    "export { quantities } from './data';",
  ]) {
    loss(split(fixture + hooks, named, core + exported + hooks + extra), extra);
  }
});

test("two helpers can export different fixtures with the same internal name", () => {
  const imports = 'import { first } from "./a.testing"; import { second } from "./b.testing";\n';
  const a = core + begin + "const item = 1; export { item as first };";
  const b = core + end + "const item = 2; export { item as second };";
  const body = core + imports + 'it("pair", () => expect(first).toBeLessThan(second));';
  const rename = (afterA: string, afterB: string, after = body) => [
    { path: source, before: body },
    { path: "src/pair.test.ts", after },
    // Both helpers have to be in the diff for their exports to resolve.
    { path: "src/a.testing.ts", before: a, after: afterA + "\n" },
    { path: "src/b.testing.ts", before: b, after: afterB + "\n" },
  ];
  const verified = checkEvidence(rename(a, b));
  assert.equal(verified.blocking, 0);
  assert.ok(verified.findings.some((f) => f.kind === "file-moved"));
  loss(rename(a.replace("= 1", "= 3"), b), "first input changed");
  loss(rename(a, b.replace("= 2", "= 3")), "second input changed");
  loss(rename(a.replace("= 1", "= 2"), b.replace("= 2", "= 1")), "swapped inputs");
  loss(rename(a.replace("= 1", "= 3"), b, body.replace("pair", "other")), "retitled test");
});

test("a shared mock, hook state and local export list preserve an entire split", (t) => {
  const state = "let current: number;\nconst read = rstest.fn(() => current);\n";
  const setup = "beforeEach(() => { current = 3; });\n" + "afterEach(() => { read.mockClear(); });\n";
  const fn = "function total(n: number) { return read() + n; }\n";
  const body = state + setup + fn;
  const shared = core + body + "export { total, read };\n";
  const use = 'import { total, read } from "./cart.testing";\n';
  const rows = [
    'it("one",()=>{expect(total(1)).toBe(4); expect(read).toHaveBeenCalledOnce();});',
    'it("two",()=>{expect(total(2)).toBe(5);});',
  ];
  const changes = (text: string) => split(body, use, text, undefined, rows);
  const { result } = replay(t, changes(shared));
  assert.equal(result.summary.blocking.introduced, 0);
  preserves(changes(shared));
  preserves(changes(shared).toReversed());
  for (const change of [
    shared.replace("current = 3", "current = 4"),
    shared.replace("mockClear", "mockReset"),
    shared.replace("=> current", "=> 0"),
    shared.replace("let current: number", "let current = 1"),
    shared.replace("rstest.fn", "factory.fn"),
    shared.replace("read() + n", "read() - n"),
    shared.replace("afterEach(() => { read.mockClear(); });", ""),
    shared + "if (flag) current++;",
  ])
    loss(changes(change), change);
  const missing = changes(shared);
  missing[1]!.after = missing[1]!.after!.replace("expect(read).toHaveBeenCalledOnce();", "");
  const report = checkEvidence(missing);
  assert.deepEqual(
    report.findings.filter((f) => f.severity === "blocking").map((f) => [f.kind, f.output, f.side]),
    [["assertion-removed", "one", "before"]],
  );
  assert.equal(report.counts.assertions.preserved, 2);
});

test("a mock fixture must keep its framework, implementation and captured import", () => {
  const mock = 'import calculate from "./price";\nconst quantities = rstest.fn(() => calculate());\n';
  const rows = [
    'it("one",()=>expect(quantities()[0]).toBe(3));',
    'it("two",()=>expect(quantities()[1]).toBe(5));',
  ];
  const changes = (helper: string) =>
    split(mock + hooks, named, core + helper + hooks + "export { quantities };", undefined, rows);
  preserves(changes(mock), 2);
  for (const different of [
    mock.replace("./price", "./other"),
    mock.replace("calculate()", "calculate(1)"),
    mock.replace("rstest.fn", "other.fn"),
    mock.replace("() => calculate()", "calculate()"),
  ])
    loss(changes(different), different);
});

test("a many-file split credits each test and each surviving check once", () => {
  const setup =
    "const { load } = rstest.hoisted(() => ({ load: rstest.fn() }));\n" +
    'rstest.mock("./api", () => ({ load }));\n' +
    "const cache = new Map<number, number>();\nlet offset: number;\n" +
    "const read = rstest.fn((n: number) => load(n) + offset);\n" +
    "beforeEach(() => { offset = 0; });\nafterEach(() => { cache.clear(); read.mockClear(); });\n";
  const use = 'import { lookup as read } from "./cart.testing";\n';
  const spy = " expect(read).toHaveBeenCalledOnce();";
  const rows = Array.from(
    { length: 128 },
    (_, i) => `it("row ${i}", () => { expect(read(${i})).toBe(${i});${i % 2 === 0 ? spy : ""} });\n`,
  );
  const parts = Array.from({ length: 8 }, (_, k) => ({
    path: "src/part" + k + ".test.ts",
    after: core + use + rows.filter((_, i) => i % 8 === k).join(""),
  }));
  const shared = { path: helper, after: core + setup + "export { read as lookup };" };
  const changes = [{ path: source, before: core + setup + rows.join("") }, ...parts, shared];
  const report = checkEvidence(changes);
  const moves = report.findings.filter((f) => f.kind === "test-moved");
  assert.equal(report.blocking, 0);
  assert.equal(new Set(moves.map((f) => f.movedFrom?.scope)).size, rows.length);
  assert.equal(report.counts.assertions.preserved, 192);
  parts[2]!.after = parts[2]!.after.replace(spy, "");
  const edited = checkEvidence(changes);
  assert.equal(edited.blocking, 1);
  assert.equal(edited.counts.assertions.preserved, 191);
  assert.equal(edited.findings.find((f) => f.kind === "assertion-removed")?.output, "row 2");
  shared.after = shared.after.replace("cache.clear();", "");
  loss(changes, "missing cleanup");
});

test("a shared module can export an unchanged nested fixture that no moved test reads", (t) => {
  const extra = "const defaults = { filters: { ids: new Set<string>(), labels: new Map() } };\n";
  const left = fixture + extra + hooks;
  const shared = core + exported + "export " + extra + hooks;
  const changes = split(left, named, shared);
  const { result } = replay(t, changes);
  assert.equal(result.summary.blocking.introduced, 0);
  preserves(changes);
  preserves(changes.map(({ path, before, after }) => ({ path, before: after, after: before })));
  for (const variant of [
    shared.replace("new Set<string>()", 'new Set(["other"])'),
    shared.replace("new Map()", "new WeakMap()"),
    shared.replace("export " + extra, ""),
    shared.replace("export " + extra + begin, begin + "export " + extra),
    shared.replace("new Map()", "start()"),
  ])
    loss(split(left, named, variant), variant);
});

test("nested collections and built-in calls retain their arguments and bindings", () => {
  for (const expr of [
    "Date.UTC(year, 0, 1)",
    "({ slots: [new Set([year]), new Map()] } as const)",
    "{ slots: { from: Date.UTC(year, 0, 1) } } satisfies Schedule",
    "Object.freeze({ ids: new Set([year]) })",
    "structuredClone({ range: [year] })",
    "Symbol(year)",
  ]) {
    const extra = "const year = 2026;\nconst sample = " + expr + ";\n";
    const shared = core + exported + extra + hooks;
    const changes = (body: string) => split(fixture + extra + hooks, named, body);
    preserves(changes(shared));
    loss(changes(shared.replace("2026", "2027")), "changed capture in " + expr);
    loss(changes(shared.replace(expr, expr.replace("year", "2027"))), "changed argument in " + expr);
  }
});

function possibleMoves(changes: Change[]) {
  const report = checkEvidence(changes);
  const moves = report.findings.filter((f) => f.kind === "test-moved-unverified");
  assert.equal(report.blocking, 0, JSON.stringify(report.findings));
  assert.equal(moves.length, 2);
  assert.deepEqual(
    moves.map((f) => f.movedFrom),
    [
      { path: source, scope: "one" },
      { path: source, scope: "two" },
    ],
  );
  assert.ok(moves.every((f) => f.severity === "info" && f.review?.confidence === "contextual"));
  assert.equal(report.counts.assertions.preserved, 0);
  assert.equal(report.counts.assertions.uncertain, 3);
  assert.equal(report.counts.assertions.removed, 0);
  assert.equal(report.counts.assertions.added, 0);
  return moves;
}

test("unknown calls, shadowed built-ins and dynamic object properties stay unverified", () => {
  for (const extra of [
    "const box = { ids: new Set(), value: start() };",
    "const box = { ids: new Set(load()) };",
    "const box = { ids: new Set(), [key()]: 1 };",
    "const box = { ids: new Set(), ...external };",
    "const box = { ids: new Set(), count: ++counter };",
    "const Set = CustomSet; const box = { ids: new Set() };",
    "const Date = clock; const time = Date.UTC(2025, 6, 15);",
    "const time = Date.now();",
    "const box = Object.freeze(existing);",
    "const box = structuredClone({}, { transfer: [data] });",
  ]) {
    const changes = split(fixture + extra + hooks, named, core + exported + extra + hooks);
    const moves = possibleMoves(changes);
    assert.match(moves[0]!.review!.reason, /cart\.testing\.ts:3 .*unverified initializer/);
    loss(split(fixture + hooks, named, core + exported + extra + hooks), extra);
    loss(split(fixture + extra + hooks, named, core + exported + hooks), extra);
  }
});

test("only a unique active test with unchanged opaque setup can use the advisory fallback", (t) => {
  const step = 'const option = 4; start(option, "PRIVATE_LITERAL");';
  const shared = core + exported + step + hooks;
  const changes = (text: string) => split(fixture + step + hooks, named, text);
  const clean = changes(shared);
  const notes = possibleMoves(clean);
  assert.doesNotMatch(JSON.stringify(notes), /PRIVATE_LITERAL/);
  const { result } = replay(t, clean);
  assert.equal(result.summary.blocking.outstanding, 0);
  assert.equal(result.summary.byKind["test-moved-unverified"]?.event, 2);
  const strict = evidenceBatch(clean, { protected: [], snapshots: [] });
  assert.ok(strict.get(source)?.edits.some((e) => e.kind === "test-deletion"));
  for (const variant of [
    shared.replace("4", "5"),
    shared.replace("start(", "finish("),
    shared.replace(end, ""),
    shared.replace(step + begin, begin + step),
    shared.replace(step, step + "start();"),
    shared.replace("[3, 5]", "[3, 6]"),
    shared + "if (ready) reset();",
  ])
    loss(changes(variant), variant);
  for (const kind of ["lost", "disabled", "duplicate", "conditional"]) {
    const files = changes(shared);
    const test = files[1]!;
    if (kind === "lost") test.after = test.after!.replace("expect(quantities.length).toBe(2);", "");
    if (kind === "disabled") test.after = test.after!.replace("it(", "it.skip(");
    if (kind === "conditional") test.after = test.after!.replace("it(", "if(ready) it(");
    if (kind === "duplicate") files.push({ ...test, path: "src/other.test.ts" });
    const result = checkEvidence(files);
    assert.ok(
      result.findings.some(
        (f) => f.kind === "test-deletion" && f.output === "one" && f.severity === "blocking",
      ),
      kind,
    );
    assert.equal(result.findings.filter((f) => f.kind === "test-moved-unverified").length, 1, kind);
  }
});

test("unchanged setup outside the diff is uncertain and a different relative target still blocks", () => {
  const files = split(named, named, "").slice(0, -1);
  possibleMoves(files);
  for (const part of files.slice(1)) part.path = part.path.replace("src/", "src/nested/");
  loss(files, "changed target");
});

test("a side effect import can move with the hooks but cannot change targets", () => {
  const load = 'import "./environment";';
  const shared = core + load + exported + hooks;
  possibleMoves(split(load + fixture + hooks, named, shared));
  loss(split(load + fixture + hooks, named, shared.replace("environment", "other")), "different import");
  const reexport = 'export { values } from "./external";';
  possibleMoves(
    split(named, named, core + exported + reexport + hooks, core + exported + reexport + hooks + "\n"),
  );
});

test("package side effects and runtime re-exports follow the original statement in both directions", () => {
  for (const extra of ['import "env-tools";', 'export { preset } from "./env-tools";']) {
    const shared = core + exported + extra + hooks;
    const changes = split(fixture + extra + hooks, named, shared);
    possibleMoves(changes);
    const reversed = changes.map(({ path, before, after }) => ({ path, before: after, after: before }));
    const reverse = checkEvidence(reversed);
    assert.equal(reverse.blocking, 0);
    assert.equal(reverse.findings.filter((f) => f.kind === "test-moved-unverified").length, 2);
    loss(split(fixture + hooks, named, shared), "added " + extra);
    loss(split(fixture + extra + hooks, named, core + exported + hooks), "removed " + extra);
    loss(split(fixture + extra + hooks, named, shared.replace("env-tools", "other")), extra);
  }
  loss(
    split(
      fixture + 'import "src/env-tools";' + hooks,
      named,
      core + exported + 'import "./env-tools";' + hooks,
    ),
    "package and relative modules differ",
  );
});

test("a fixture-only extraction cannot drop an inline action even without any registered hooks", () => {
  for (const step of ["const option = start();", "const ids = new Set();", "prepare(1);"]) {
    const changes = split(fixture + step, named, core + exported);
    loss(changes, step);
    loss(
      changes.map(({ path, before, after }) => ({ path, before: after, after: before })),
      step,
    );
  }
  preserves(split(fixture, named, core + exported));
});

test("an opaque destructuring read can move but cannot change its field or source", () => {
  for (const value of ["options", "load()", "await getData()"]) {
    const step = "const { rows: quantities } = " + value + ";";
    const shared = core + "export " + step + hooks;
    possibleMoves(split(step + hooks, named, shared));
    loss(split(step + hooks, named, shared.replace("rows", "fees")), "field");
    loss(split(step + hooks, named, shared.replace(value, "other")), "source");
    loss(
      split(fixture + hooks, named, core + exported + "const { option } = " + value + ";" + hooks),
      "added read",
    );
  }
});

test("mutable slots retain initialization and declaration kind when extracted", () => {
  for (const declaration of ["let", "var"]) {
    const known = declaration + " state = new Set();";
    preserves(split(fixture + known + hooks, named, core + exported + known + hooks));
    const unknown = declaration + " state = allocate();";
    possibleMoves(split(fixture + unknown + hooks, named, core + exported + unknown + hooks));
    for (const step of [known, unknown])
      loss(
        split(fixture + step + hooks, named, core + exported + step.replace(declaration, "const") + hooks),
        step,
      );
  }
});

test("untracked writes affect the hooks and imports that actually read the mutable slot", () => {
  const other =
    "let count = 0; function bump() { count++ } export const read=()=>count; function wrap(){return read()}";
  const shared = core + exported + other;
  preserves(split(fixture + hooks, named, shared + hooks));
  preserves(split(fixture + hooks, named.replace("quantities", "quantities, read"), shared + hooks));
  for (const step of ["beforeEach(()=>wrap());", "beforeEach(()=>bump());", "const result=wrap();"]) {
    loss(split(fixture + other + step + hooks, named, shared + step + hooks), step);
  }
  const setup = "const quantities = () => wrap();";
  const tests = cases.map((row) => row.replaceAll("quantities", "quantities()"));
  loss(
    split(other + setup + hooks, named, core + other + "export " + setup + hooks, undefined, tests),
    "transitive import",
  );
});

test("passive classes, simple destructuring and type re-exports do not taint unrelated hooks", () => {
  const other =
    'class RecordRow { value = 3; read(){return this.value} } const [item] = [3]; const {fee} = {fee:4}; export {type Row} from "./data";';
  preserves(split(fixture + hooks, named, core + exported + other + hooks));
  const state = "var quantities = [3, 5];";
  preserves(split(state + hooks, named, core + "export " + state + hooks));
  loss(
    split(state + hooks, named, core + "export " + state.replace("var", "let") + hooks),
    "different binding",
  );
  const body = "class Item { price(){return 3;} } const quantities = [new Item().price(), 5];";
  const files = split(body + hooks, named, core + body + hooks + "export { quantities };");
  possibleMoves(files);
  files.at(-1)!.after = files.at(-1)!.after!.replace("return 3", "return 4");
  loss(files, "changed class");
  for (const effect of ["static { reset(); }", "static x = load();", "[install()](){}"]) {
    loss(split(fixture + hooks, named, core + exported + "class Row {" + effect + "}" + hooks), effect);
  }
});

test("a moved fixture initializer must keep its inputs, frequency, position and import", (t) => {
  const builder = 'import { make } from "./builder";\n';
  const values = "const initial = [3, 5];\nconst quantities = make(initial);\n";
  const cache = "const entries = new Set<number>();\n";
  const body = builder + values + begin + cache + end;
  const shared = core + body + "export { quantities };";
  const changes = (text: string) => split(body, named, text);
  const original = changes(shared);
  preserves(original);
  for (const wrapper of [
    "(make(initial))",
    "make(initial) as number[]",
    "make(initial) satisfies number[]",
  ]) {
    const wrapped = (text: string) => text.replace("make(initial)", wrapper);
    preserves(split(wrapped(body), named, wrapped(shared)));
    loss(split(wrapped(body), named, wrapped(shared).replace("./builder", "./other")), wrapper);
  }
  preserves(original.map(({ path, before, after }) => ({ path, before: after, after: before })));
  const { result } = replay(t, original);
  assert.equal(result.summary.blocking.introduced, 0);
  for (const changed of [
    shared.replace("./builder", "./other"),
    shared.replace("[3, 5]", "[3, 9]"),
    shared.replace("make(initial)", "make(initial, true)"),
    shared.replace("make(initial)", "make(change())"),
    shared.replace(cache, ""),
    shared.replace(begin + cache, cache + begin),
    shared.replace("new Set", "new WeakSet"),
    shared.replace(end, ""),
    shared + "const extra = make(initial);",
  ])
    loss(changes(changed), changed);
  const extra = changes(shared + "const extra = make(initial);");
  const risks = checkEvidence(extra).findings.filter((f) => f.severity === "blocking");
  assert.ok(risks.every((f) => f.review?.confidence === "contextual"));
  assert.match(risks[0]!.review!.reason, /initializer.*extra/);
  const identical = core + named + cases.join("");
  const rename = [
    { path: source, before: identical },
    { path: "src/basket.test.ts", after: identical },
    { path: helper, before: shared, after: shared.replace(cache, "") },
  ];
  loss(rename, "byte-identical test with removed initializer in a helper");
  const effect = builder + "const registration = make(3);\n";
  loss(
    split(fixture + effect + hooks, named, core + exported + hooks),
    "the last inline initializer was dropped even though its result was never read",
  );
  loss(
    split(fixture + "act();" + effect + hooks, named, core + exported + begin + effect + end),
    "an unrelated action must not count as a hook in initializer ordering",
  );
});

test("extracting setup cannot silently discard an opaque inline action", () => {
  for (const effect of [
    "track();",
    "const unused = start();",
    "const unused = await start();",
    "const unused = ++counter;",
    "const unused = (holder.value = 3);",
    'const unused = import("./register");',
  ]) {
    const shared = core + fixture + hooks + "export { quantities };";
    const missing = split(fixture + effect + hooks, named, shared);
    loss(missing, effect);
    loss(
      missing.map(({ path, before, after }) => ({ path, before: after, after: before })),
      effect,
    );
    preserves(split(fixture + hooks + effect, named + effect, shared));
  }
});

test("a mutable fixture cannot hide a write outside the compared hooks", () => {
  const state = "let quantities = [3, 5];\n";
  const shared = core + "export " + state + hooks;
  preserves(split(state + hooks, named, shared));
  for (const write of [
    "quantities = [7];",
    "if (enabled) quantities[0]++;",
    "function replace() { [quantities] = getData(); }",
    "for (quantities of groups) {}",
  ]) {
    loss(split(state + hooks + write, named, shared), write);
    loss(split(state + hooks, named, shared + write), write);
  }
  loss(split(fixture + hooks, named, shared), "a constant became mutable");
});

test("a destructured fixture from an imported builder keeps its source fields and initialization order", () => {
  const factory = 'import { make } from "./builder";\n';
  const result = "const { rows: quantities, cleanup } = make(1);\n";
  const finish = "afterEach(cleanup);\n";
  const original = factory + begin + result + finish;
  const shared = core + original + "export { quantities };";
  const files = (text: string) => split(original, named, text);
  preserves(files(shared));
  for (const variant of [
    shared.replace("rows:", "other:"),
    shared.replace("make(1)", "make(2)"),
    shared.replace("cleanup }", "cleanup = reset }"),
    shared.replace(begin + result, result + begin),
    shared.replace("./builder", "./other"),
  ])
    loss(files(variant), variant);
});

test("a shared initializer must preserve file-relative inputs and shorthand property names", () => {
  const factory = 'import { make } from "fixtures";\n';
  for (const input of ["__filename", "import.meta.url", "import.meta.filename"]) {
    const original = factory + "const quantities = make(" + input + ");\n" + hooks;
    loss(split(original, named, core + original + "export { quantities };"), input);
  }
  for (const input of ["__dirname", "import.meta.dirname"]) {
    const original = factory + "const quantities = make(" + input + ");\n" + hooks;
    const files = split(original, named, core + original + "export { quantities };");
    preserves(files);
    for (const c of files.slice(1)) c.path = c.path.replace("src/", "src/next/");
    loss(files, input);
  }
  const build = (key: string) =>
    factory +
    "import { value as " +
    key +
    ' } from "./data";\nconst quantities = make({' +
    key +
    "});\n" +
    hooks;
  loss(split(build("first"), named, core + build("second") + "export { quantities };"), "object key");
});

test("parameter data in a mixed hook module remains part of the move", () => {
  const rows = [
    'it.each(quantities)("price %i", n => expect(price(n)).toBe(n));',
    'it.each(quantities)("tax %i", n => expect(tax(n)).toBe(0));',
  ];
  const changes = split(fixture + hooks, named, core + exported + hooks, undefined, rows);
  preserves(changes, 2);
  changes.at(-1)!.after = changes.at(-1)!.after!.replace("[3, 5]", "[3]");
  loss(changes, "removed fixture row");
});

test("contextual losses identify the setup file, line and unverified operation without copying code", (t) => {
  for (const [extra, cause] of [
    ['const aliases = build("PRIVATE_LITERAL");', /initializer.*aliases/i],
    ['export { value } from "./opaque";', /re-export/i],
    ['import "./other";', /side.effect import/i],
    ['import { value } from "./part0.test";', /changed module|cycle/i],
    ["if (flag) beforeEach(reset);", /conditional|if statement/i],
  ] as const) {
    const changes = split(fixture + hooks, named, core + exported + hooks + extra);
    const { findings } = checkEvidence(changes);
    const losses = findings.filter((f) => f.severity === "blocking");
    assert.equal(losses.length, 5, extra);
    for (const f of losses) {
      assert.equal(f.review?.confidence, "contextual");
      assert.match(f.review!.reason, /src\/cart\.testing\.ts:5/);
      assert.match(f.review!.reason, cause);
      assert.doesNotMatch(f.review!.reason, /PRIVATE_LITERAL/);
    }
    if (extra.startsWith("const")) {
      const { result } = replay(t, changes);
      assert.equal(result.summary.blocking.outstanding, 5);
      const reverse = changes.map(({ path, before, after }) => ({ path, before: after, after: before }));
      assert.match(
        checkEvidence(reverse).findings.find((f) => f.kind === "test-deletion")!.review!.reason,
        /parent.*src\/cart\.testing\.ts:5/i,
      );
    }
  }
});
test("pure string creation and a URL for this directory keep a fixture local", () => {
  const url = 'import {fileURLToPath as toPath} from "node:url";';
  const init =
    url + 'const marker=String.fromCharCode(0x51);const folder=toPath(new URL("./",import.meta.url));';
  const base = fixture + init + hooks;
  const shared = core + exported + init + hooks;
  const c = split(base, named, shared);
  preserves(c);
  assert.equal(checkEvidence(c).counts.assertions.uncertain, 0);
  for (const variant of [
    shared.replace("node:url", "helpers"),
    shared.replace("0x51", "0x52"),
    shared.replace('URL("./"', 'URL("../"'),
  ])
    loss(split(base, named, variant), variant);
  for (const part of c.slice(1)) part.path = part.path.replace("src/", "src/other/");
  loss(c, "changed URL base directory");
});
