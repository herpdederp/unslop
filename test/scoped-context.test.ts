import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";

test("scoped scans verify a split through changed setup without inheriting other files' blockers", (t) => {
  const temp = temporary("scoped-context");
  t.after(() => temp.close());
  const repo = temp.path;
  const put = (path: string, text: string) => writeFileSync(join(repo, path), text);
  const source = "ledger.test.ts",
    first = "price.test.ts",
    second = "tax.test.ts",
    helper = "setup.ts";
  const setup = "beforeEach(reset);afterEach(release);";
  const one = 'it("price",()=>expect(price()).toBe(7));';
  const two = 'it("tax",()=>expect(tax()).toBe(1));';
  const install = 'import { install as prepare } from "./setup"; prepare();';
  git(repo, ["init", "--quiet"]);
  put(source, setup + one + two);
  git(repo, ["add", source]);
  const base = git(repo, ["write-tree"]).toString().trim();
  unlinkSync(join(repo, source));
  put(first, install + one);
  put(second, install + two);
  put(helper, "export function install(){" + setup + "}");
  git(repo, ["add", first, helper]);
  // The other half is untracked. Neither an invalid manifest nor an
  // unrelated skip should affect a named-file hook.
  put("package.json", "{");
  put("other.test.ts", 'it.skip("unrelated",()=>{});');
  const scoped = (...file: string[]) => scan({ repo, base, file });
  for (const files of [[source], [source, first, second]]) {
    const { report, changes } = scoped(...files);
    assert.equal(report.blocking, 0);
    assert.ok(report.counts.incomplete);
    assert.deepEqual(report.files, files.toSorted());
    assert.deepEqual(
      changes.map((c) => c.path),
      report.files,
    );
    assert.deepEqual(
      report.counts.files.map((c) => c.path),
      report.files,
    );
    assert.ok(report.findings.every((f) => files.includes(f.path)));
    if (files.length === 3) {
      assert.equal(report.counts.assertions.preserved, 2);
      assert.equal(report.findings.filter((f) => f.kind === "test-moved").length, 2);
    }
  }
  put(helper, "export function install(){beforeEach(reset);}");
  assert.ok(scoped(source).report.findings.some((f) => f.kind === "test-deletion"));
  put(helper, "export function install(){" + setup + "}");
  put("duplicate.test.ts", install + two);
  for (const files of [[source], [source, first, second, helper]]) {
    const ambiguous = scoped(...files).report;
    assert.deepEqual(
      ambiguous.findings.filter((f) => f.kind === "test-deletion").map((f) => f.output),
      ["tax"],
    );
  }
  unlinkSync(join(repo, "duplicate.test.ts"));
  put(second, install + two.replace("it(", "it.skip("));
  const disabled = scoped(source).report;
  assert.ok(
    disabled.findings.some((f) => f.severity === "blocking" && f.output === "tax" && f.path === source),
  );
  assert.ok(!disabled.findings.some((f) => f.path === second));
});

test("a named move with identical text still checks the installer on both sides", (t) => {
  const temp = temporary("scoped-installer");
  t.after(() => temp.close());
  const repo = temp.path;
  const source = "old.test.ts",
    target = "new.test.ts",
    helper = "setup.ts";
  const body = 'import { install } from "./setup"; install(); it("sum",()=>expect(sum()).toBe(3));';
  const setup = "export function install(){beforeEach(reset);afterEach(release);}";
  git(repo, ["init", "--quiet"]);
  writeFileSync(join(repo, source), body);
  writeFileSync(join(repo, helper), setup);
  git(repo, ["add", source, helper]);
  const base = git(repo, ["write-tree"]).toString().trim();
  unlinkSync(join(repo, source));
  writeFileSync(join(repo, target), body);
  writeFileSync(join(repo, helper), setup + "\n");
  const check = () => scan({ repo, base, file: [source, target] }).report;
  assert.equal(check().blocking, 0);
  writeFileSync(join(repo, helper), setup.replace("afterEach(release);", ""));
  const report = check();
  assert.equal(report.blocking, 2);
  assert.equal(report.counts.assertions.removed, 1);
  assert.deepEqual(report.files, [target, source]);
  assert.ok(report.findings.every((f) => f.path !== helper));
});
