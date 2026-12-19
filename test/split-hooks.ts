import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { Change } from "../src/analysis/evidence.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";

const dir = "packages/ledger/test/";
export const source = dir + "ledger.test.ts";
export const helper = dir + "ledger.testing.ts";
export const hooks = "beforeEach(reset);\nafterEach(release);\n";
export const install = 'import { install as prepare } from "./ledger.testing";\nprepare();\n';
const setupImports = 'import { reset, release } from "./fixtures";\n';
const base = setupImports + hooks;
const tests = 'import { price, currency } from "./fixtures";\n';

// Each row has a distinct body, so a split cannot rely on title matching alone.
// Source snippets are parsed as data, never loaded as modules.
export function split(mode: "inline" | "extracted", size = 2): Change[] {
  const rows = Array.from(
    { length: size },
    (_, i) =>
      `it("row ${i}", () => { expect(price(${i})).toBe(${i}); expect(currency(${i})).toBe("EUR"); });\n`,
  );
  const files: Change[] = [{ path: source, before: tests + base + rows.join("") }];
  for (const group of [0, 1])
    files.push({
      path: dir + (group ? "odd" : "even") + ".test.ts",
      after: tests + (mode === "inline" ? base : install) + rows.filter((_, i) => i % 2 === group).join(""),
    });
  if (mode === "extracted")
    files.push({ path: helper, after: setupImports + "export function install() {\n" + hooks + "}\n" });
  return files;
}

// Exercise both data sources on the same change without relying on wall time.
export function replay(t: TestContext, changes: Change[]) {
  const temp = temporary("split");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  function commit() {
    git(repo, ["add", "--all"]);
    git(repo, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "ledger",
    ]);
  }
  for (const { path, before } of changes) {
    mkdirSync(join(repo, dirname(path)), { recursive: true });
    if (before !== undefined) writeFileSync(join(repo, path), before);
  }
  commit();
  for (const { path, after } of changes) {
    if (after === undefined) unlinkSync(join(repo, path));
    else writeFileSync(join(repo, path), after);
  }
  const { report } = scan({ repo, base: "HEAD" });
  commit();
  const { tip, window } = revisionWindow(repo, "HEAD", report.base);
  const result = audit(repo, tip, window);
  assert.equal(result.commits.length, 1);
  const landing = result.commits[0]!;
  assert.deepEqual(landing.skipped, []);
  assert.deepEqual(landing.counts.assertions, report.counts.assertions);
  assert.deepEqual(landing.counts.net, report.counts.net);
  const observations = (findings: typeof landing.findings | typeof report.findings) =>
    findings
      .map(({ id, kind, severity, review }) => ({ id, kind, severity, review }))
      .sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(observations(landing.findings), observations(report.findings));
  return { report, result };
}
