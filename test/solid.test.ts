import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { audit } from "../src/audit/report.js";
import { checkEvidence } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";

const file = "packages/web/test/counter.test.tsx";
const counter = `import { it as scenario, expect as check } from "@rstest/core";
import { createRoot, createSignal, flush } from "solid-js";

scenario("renders", () => {
  createRoot(dispose => {
    const [count, setCount] = createSignal(0);
    let div!: HTMLDivElement;
    <div ref={div}>{count()}</div>;
    check(div.innerHTML).toBe("0");
    setCount(1);
    flush();
    check(div.innerHTML).toBe("1");
    dispose();
  });
});
`;
const renamed = counter.replace('"renders"', '"updates the counter"');
const removed = renamed.replace('    check(div.innerHTML).toBe("1");\n', "");
const skipped = removed.replace("scenario(", "scenario.skip(");
const kinds = (before: string, after: string, path = file) =>
  checkEvidence([{ path, before, after }]).findings.map((f) => f.kind);

test("Solid TSX with aliased Rstest imports gives the same working-tree and history results", (t) => {
  const temp = temporary("solid");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  mkdirSync(join(repo, "packages/web/test"), { recursive: true });
  writeFileSync(join(repo, "rstest.config.mts"), 'export default { testEnvironment: "jsdom" };\n');
  const commit = () => {
    git(repo, ["add", "--all"]);
    git(repo, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "fixture",
    ]);
  };
  writeFileSync(join(repo, file), counter);
  commit();
  const working = [];
  for (const [text, kind] of [
    [renamed, "test-renamed"],
    [removed, "assertion-removed"],
    [skipped, "disabled-test"],
  ] as const) {
    writeFileSync(join(repo, file), text);
    const { report } = scan({ repo, base: "HEAD" });
    assert.deepEqual(
      report.findings.map((f) => f.kind),
      [kind],
    );
    const finding = report.findings[0]!;
    if (kind === "assertion-removed") {
      assert.equal(finding.side, "before");
      assert.equal(finding.line, 12);
      assert.equal(finding.output, "updates the counter");
    }
    working.push(finding.id);
    commit();
  }
  const now = Math.floor(Date.now() / 1000);
  const replay = audit(repo, "HEAD", { from: now - 86400, to: now + 60 });
  assert.deepEqual(
    replay.commits.slice(1).map((c) => c.findings.map((f) => f.id)),
    working.map((id) => [id]),
  );
});

test("Solid setup, update order, cleanup and disposal are part of the comparison", () => {
  for (const edit of [
    counter.replace("flush();", ""),
    counter.replace("dispose();", ""),
    counter.replace("setCount(1);", "setCount(2);"),
    counter.replace(
      '    check(div.innerHTML).toBe("1");',
      '    if (false) check(div.innerHTML).toBe("1");',
    ),
    "afterEach(cleanup);\n" + counter,
  ]) {
    assert.ok(kinds(counter, edit).includes("test-setup-changed"), edit);
    assert.ok(kinds(counter, edit.replace('"renders"', '"other"')).includes("test-deletion"), edit);
  }
  const extra = renamed.replace("dispose();", 'check(div.textContent).toBe("1"); dispose();');
  assert.deepEqual(kinds(counter, extra), ["test-renamed"]);
  const doubled = counter.replace('.toBe("1")', '.toBe("0")');
  const missingInitial = doubled.replace('    check(div.innerHTML).toBe("0");\n', "");
  const loss = checkEvidence([{ path: file, before: doubled, after: missingInitial }]).findings.find(
    (f) => f.kind === "assertion-removed",
  );
  assert.equal(loss?.line, 9);
});

test("Solid reactive and DOM tests support Vitest globals and imports across source extensions", () => {
  for (const extension of ["js", "ts", "jsx", "tsx"]) {
    const dom = extension.endsWith("x");
    const path = "packages/" + (dom ? "web" : "solid") + "/test/signal." + extension;
    const setup = dom ? "const div = <div>{count()}</div>;" : "";
    const value = dom ? "div.innerHTML" : "count()";
    const updated = dom ? '"1"' : "1";
    const imports = extension.startsWith("t") ? 'import { it, expect } from "vitest";' : "";
    const check = `expect(${value}).toBe(${updated});`;
    const body = `${imports} it("updates", () => createRoot(dispose => {
      const [count, setCount] = createSignal(0); ${setup}
      expect(count()).toBe(0); setCount(1); flush(); ${check} dispose();
    }));`;
    assert.deepEqual(kinds(body, body.replace(check, ""), path), ["assertion-removed"]);
  }
});

test("identical callback text cannot excuse dead registration or a change in suite setup", () => {
  const before = "it('old', () => expect(value).toBe(1));";
  const after = before.replace("old", "new");
  for (const replacement of [
    "if (false) " + after,
    "function unused() {" + after + "}",
    "describe('group', () => { return; " + after + "});",
    "describe.skip('group', () => {" + after + "});",
    "describe('group', () => { beforeEach(reset); " + after + "});",
    "describe('group', () => { reset(); " + after + "});",
  ]) {
    assert.ok(kinds(before, replacement).includes("test-deletion"), replacement);
    assert.ok(!kinds(before, replacement).includes("test-moved"), replacement);
  }
  assert.deepEqual(kinds(before, "describe('group', () => {" + after + "});"), ["test-moved"]);
  assert.deepEqual(kinds(before, "if (false) " + before), ["test-setup-changed"]);
  assert.deepEqual(kinds("if (enabled) " + before, "if (false) " + before), ["test-setup-changed"]);
});

test("a single extracted check survives concise syntax and a second retitle, but needs live rows", () => {
  const old = "it('old', () => expect(value).toBe(1));";
  const extracted = "function verify() { expect(value).toBe(1); } it('new', () => verify());";
  assert.deepEqual(kinds(old, extracted), ["test-moved"]);
  assert.deepEqual(kinds(extracted, extracted.replace("new", "updated")), ["test-renamed"]);
  for (const table of ["[]", "rows"]) {
    assert.ok(kinds(old, extracted.replace("it(", "it.each(" + table + ")(")).includes("test-deletion"));
  }
});

test("helper extraction must preserve order, multiplicity, execution and setup", () => {
  const first = "expect(value).toBe(1);";
  const second = "expect(count).toBe(2);";
  const checks = first + first + second;
  const before = "it('old', () => {" + checks + "});";
  const extract = (body: string) => "function verify() {" + body + "} it('new', () => verify());";
  assert.deepEqual(kinds(before, extract(checks)), ["test-moved"]);
  for (const replacement of [
    first + second,
    first + second + first,
    first + "if (false) {" + first + second + "}",
    first + "return;" + first + second,
    "reset();" + checks,
    "false && " + checks,
  ]) {
    const result = kinds(before, extract(replacement));
    assert.ok(result.includes("test-deletion"), replacement);
    assert.ok(!result.includes("test-moved"), replacement);
  }
});
