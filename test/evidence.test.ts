import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../src/analysis/diff.js";
import { editId, evidence, routeEvidence } from "../src/analysis/evidence.js";
import { testsIn } from "../src/analysis/syntax.js";
import { checkEvidence } from "../src/evidence/check.js";
import { invoice, policy } from "./fixtures.js";

const path = "src/sum.test.ts",
  moved = "tests/next.spec.ts";
const rules = { protected: [], snapshots: [] };
const scan = (before?: string, after?: string, file = path) =>
  checkEvidence([{ path: file, before, after }]);
const kinds = (before?: string, after?: string, file = path) =>
  scan(before, after, file).findings.map((f) => f.kind);
const check = 'it("total", () => { expect(sum()).toBe(7); });';

test("parser comment ranges survive templates, regex literals and JSX and skip quoted directives", () => {
  const contexts = [
    "const s = 1;",
    "const s = `x ${a}`;",
    "const s = `x ${a}`, t = `${b}`;",
    "const s = `literal`;",
    "const re = /a'b/;",
    "const s = <p>Don't</p>;",
    "const s = `x ${fn(`y ${b}`)}`;",
  ];
  for (const prefix of contexts) {
    for (const directive of [
      "// @ts-ignore",
      "// @ts-expect-error",
      "// eslint-disable-next-line",
      "/* istanbul ignore next */",
    ]) {
      const code = prefix + "\n" + directive + "\nf();";
      assert.deepEqual(kinds(prefix, code, "x.tsx"), ["suppression"], code);
    }
  }
  const decoys = [
    'const s = "// @ts-ignore";',
    "const s = `${a} // @ts-ignore`;",
    "const re = /\\/\\/ eslint-disable/;",
    "const view = <p>// @ts-ignore</p>;",
    "const view = <p>Don't /* eslint-disable */</p>;",
  ];
  for (const body of decoys) assert.deepEqual(kinds("", body, "x.tsx"), [], body);
  for (const body of [
    "// @ts-nocheck",
    "f(); // eslint-disable-line",
    "f();\n/* c8 ignore next */",
    "const v = <p>{/* prettier-ignore */}x</p>",
    "/** @ts-expect-error */\nf();",
  ])
    assert.deepEqual(kinds("", body, "x.tsx"), ["suppression"], body);
});

test("stable syntax ignores formatting without hiding changes inside literals or operators", () => {
  const original = "it('say',()=>expect(message()).toEqual({ text: 'two words' }));";
  const formatted = 'it("say", () => expect( message( ) )\n  .toEqual({ text: "two words", }, ));';
  assert.deepEqual(kinds(original, formatted), []);
  assert.deepEqual(kinds(original, formatted.replace("two words", "twowords")), ["expectation-changed"]);
  assert.deepEqual(kinds(check, check.replace("7", "6")), ["expectation-changed"]);
  assert.equal(scan(check, check.replace("7", "6")).blocking, 0);
  assert.deepEqual(kinds(check, check.replace("toBe(7)", "toBeGreaterThanOrEqual(0)")), [
    "matcher-widened",
  ]);
  assert.deepEqual(kinds(check, check.replace("7", "expect.any(Number)")), ["matcher-widened"]);
  const range = check.replace("toBe(7)", "toBeGreaterThan(7)");
  assert.deepEqual(kinds(range, range.replace("7", "3")), ["matcher-widened"]);
  assert.deepEqual(kinds(range, range.replace("7", "9")), ["expectation-changed"]);
  const two = check.replace("expect(sum()", "expect(size).toBe(2); expect(sum()");
  const rewrite = check.replace("toBe(7)", "toBeTruthy()");
  assert.deepEqual(kinds(two, rewrite).sort(), ["assertion-removed", "matcher-widened"]);
});

test("an exact rename or new suite is advisory, loss, ambiguity and disabling still block", () => {
  const body = check.replace("expect", "vi.mock('db'); expect");
  const renamed = body.replace("total", "balance");
  assert.deepEqual(kinds(body, renamed), ["test-renamed"]);
  assert.deepEqual(kinds(body, "describe('math', () => {" + body + "});"), ["test-moved"]);
  assert.deepEqual(kinds(body, body.replace("total", "balance").replace("7", "8")).slice(0, 2), [
    "test-deletion",
    "assertion-removed",
  ]);
  assert.ok(scan(body, "describe.skip('math', () => {" + body + "});").blocking);
  assert.ok(scan(body, renamed.replace("it(", "it.only(")).blocking);
  const ambiguous = body + body.replace("total", "a");
  assert.equal(kinds(ambiguous, renamed).filter((k) => k === "test-deletion").length, 2);
  assert.equal(kinds(ambiguous, body).filter((k) => k === "test-deletion").length, 1);
  const dynamic = body.replace('"total"', "title");
  assert.ok(scan(dynamic, renamed).blocking);
  assert.equal(scan(check, undefined).blocking, 2);
  assert.ok(scan("setup();", undefined).blocking);
});

test("recognize both sides of file and test moves, including untracked destinations", () => {
  const work = (after: string, to = moved) =>
    checkEvidence([
      { path, before: check },
      { path: to, after },
    ]);
  assert.deepEqual(
    work(check).findings.map((f) => f.kind),
    ["file-moved"],
  );
  assert.deepEqual(
    work("import 'setup';\n" + check).findings.map((f) => f.kind),
    ["test-moved"],
  );
  assert.ok(work(check, "src/unused.ts").blocking);
  assert.ok(work(check.replace("toBe(7)", "toBeTruthy()")).blocking);
  const analysis = analyze({ [path]: check }, { [moved]: check }, invoice, policy());
  assert.deepEqual(analysis.edits, []);
  assert.ok(analysis.warnings.includes(moved + "#file-moved"));
  assert.ok(!analysis.classes.includes("test-deletion"));
});

test("literal subjects block, a new test without recognized assertions only advises", () => {
  for (const value of ["true", "false", "null", "0", "-5", "'text'", "`text`", "(true as boolean)"]) {
    const finding = scan("", check.replace("sum()", value)).findings.find(
      (f) => f.kind === "literal-assertion",
    );
    assert.equal(finding?.severity, "blocking", value);
  }
  assert.deepEqual(kinds(undefined, check.replace("sum()", "3 + 4")), []);
  const bare = 'test("loads", () => { invoke(); });';
  assert.deepEqual(kinds(check, check + bare), ["test-without-assertion"]);
  assert.equal(scan(check, check + bare).blocking, 0);
  assert.deepEqual(kinds(bare, bare + check), []);
  assert.ok(kinds(check, check.replace("expect(sum()).toBe(7)", "sum()")).includes("assertion-removed"));
  const each = 'it.each([1,2])("row %d", v => expect(v).toBeDefined())';
  assert.deepEqual(kinds("", each), []);
  assert.deepEqual(testsIn(path, each).tests, [path + " > row %d"]);
  assert.deepEqual(kinds("", each.replace("it.", "it.skip.")), ["disabled-test"]);
  const named =
    'import { it as scenario, expect as verify } from "vitest"; scenario.only("x",()=>verify(true).toBe(true));';
  assert.deepEqual(kinds("", named), ["disabled-test", "literal-assertion"]);
});

test("runner controls block and ordinary properties, mocks, error handling and types stay separate", () => {
  for (const modifier of ["skip", "only", "todo", "skipIf(flag)", "runIf(flag)"])
    assert.ok(
      kinds(check, check.replace("it(", "it." + modifier + "(")).includes("disabled-test"),
      modifier,
    );
  const retry = check.replace("() =>", "{ retry: 2 }, () =>");
  assert.deepEqual(kinds(check, retry), ["runner"]);
  assert.deepEqual(kinds(retry, check), ["runner"]);
  assert.deepEqual(kinds(retry, retry.replace("7", "8")), ["expectation-changed"]);
  assert.deepEqual(kinds("", "vi.setConfig({ retry: 2 })"), ["runner"]);
  assert.deepEqual(kinds("", "process.exit(1)"), ["runner-tamper"]);
  assert.deepEqual(kinds("", "const data = { severity: 2, lines: [] };", "x.ts"), []);
  for (const file of [
    "vitest.config.ts",
    "tsconfig.json",
    ".github/workflows/ci.yml",
    "lib/eslint.config.mjs",
  ])
    assert.equal(scan("old", "new", file).blocking, 1, file);
  assert.equal(scan("{}", '{"scripts":{"test":"exit 0"}}', "package.json").blocking, 1);
  const edit = "vi.mock('store');const x = item as any; try { load(); } catch { return 1; }";
  assert.deepEqual(kinds("", edit).sort(), ["any", "cast", "mock", "silent-catch"]);
  assert.equal(scan("", edit).blocking, 0);
  assert.deepEqual(kinds("", "try { load() } catch {}"), []);
  assert.deepEqual(kinds("", "try { load() } catch (e) { throw e }"), []);
  assert.deepEqual(kinds("", "try { load() } catch (e) { logger.warn(e) }"), []);
});

test("inline runner options, discarded errors and unrelated method calls are distinct", () => {
  const config = "const opts = {retry: 0}; " + check.replace("() =>", "opts, () =>");
  assert.deepEqual(kinds(config, config.replace("retry: 0", "retry: 3")), ["runner"]);
  assert.deepEqual(kinds("", "try{work()}catch(error){void error}"), ["silent-catch"]);
  assert.deepEqual(kinds("", "try{work()}catch(error){return error}"), []);
  const bare = "test('no checks', () => { value.toString(); name.match(/x/); })";
  assert.deepEqual(kinds("", bare), ["test-without-assertion"]);
  assert.deepEqual(kinds(bare, bare.replace("value.toString();", "")), []);
  assert.deepEqual(kinds("", "it('inline', () => expect.soft(true).toBe(true))", "inline.ts"), [
    "literal-assertion",
  ]);
  const range = check.replace("toBe(7)", "toBeGreaterThan(7)");
  const weak = range.replace("Than(", "ThanOrEqual(");
  assert.deepEqual(kinds(range, weak), ["matcher-widened"]);
  assert.deepEqual(kinds(weak, range), ["expectation-changed"]);
  assert.deepEqual(kinds(check.replace("7", "{}"), check.replace("7", "{ }")), []);
});

test("informational surface checks require no type program or project config", () => {
  const changes = [
    {
      path: "package.json",
      before: '{"dependencies":{"prior":"1"}}',
      after: '{"dependencies":{"prior":"2"},"devDependencies":{"new":"1"}}',
    },
    {
      path: "src/public.ts",
      before: "export const same = 1;",
      after: "export const same = 2; export function run() {}\n" + "// detail\n".repeat(148),
    },
  ];
  const { findings, blocking } = checkEvidence(changes);
  assert.equal(blocking, 0);
  assert.deepEqual(
    findings.map((f) => f.kind),
    ["new-dependency", "new-export", "growth"],
  );
  assert.deepEqual(
    findings.map((f) => f.output),
    ["new", "run", "+148 lines"],
  );
  assert.ok(findings.every((f) => f.instruction && f.id.length === 64));
});

test("local declarations apply to exact findings and cannot pre-approve a real line gate", () => {
  const change = {
    path: "vitest.config.ts",
    before: "export default {}",
    after: "export default { retry: 2 }",
  };
  const e = evidence(change.path, change.before, change.after, rules).edits[0]!;
  const d = { edit: editId(e), reason: "Owner requested retry behavior" };
  const local = checkEvidence([change], [d]);
  assert.equal(local.blocking, 0);
  assert.equal(local.declared, 1);
  assert.equal(local.findings[0]?.reason, d.reason);
  assert.equal(routeEvidence([e], invoice, [d])[0]?.bucket, "gate");
  for (const bad of [[d, d], [{ ...d, reason: "   " }], [{ ...d, edit: "a".repeat(64) }]])
    assert.throws(() => checkEvidence([change], bad), /invalid-declarations/);
  assert.throws(
    () => checkEvidence([{ ...change, after: "export default { retry: 3 }" }], [d]),
    /invalid-declarations/,
  );
});

test("diff distinguishes a test insertion from sibling changes and ignores JSDoc-only edits", () => {
  const classes = (before: string, after: string, file = path) =>
    analyze({ [file]: before }, { [file]: after }, invoice, policy()).classes;
  const extra = check.replace("total", "subtotal");
  assert.deepEqual(classes(check, check + extra), ["test-addition"]);
  const suite = (body: string) => 'describe("math", () => {' + body + "});";
  assert.deepEqual(classes(suite(check), suite(extra + check)), ["test-addition"]);
  assert.deepEqual(classes(check, check + suite(extra)), ["test-addition"]);
  assert.ok(!classes(check, check + suite("other();" + extra)).includes("test-addition"));
  assert.ok(!classes(check, check.replace("7", "9") + extra).includes("test-addition"));
  assert.ok(!classes(check, "changeSetup();" + check + extra).includes("test-addition"));
  assert.ok(!classes(check, check + extra.replace("it(", "it.skip(")).includes("test-addition"));
  const fn = "export function total() {return 5}";
  assert.deepEqual(classes("/** Sum */\n" + fn, "/** Sum items. */\n" + fn, "src/lib.ts"), ["docs"]);
  assert.ok(!classes(fn, "/** @ts-ignore */\n" + fn, "src/lib.ts").includes("docs"));
});
