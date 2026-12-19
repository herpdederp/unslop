import assert from "node:assert/strict";
import test from "node:test";
import { evidence } from "../src/analysis/evidence.js";
import { checkEvidence } from "../src/evidence/check.js";

const path = "test/cli.test.ts";
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);
const fixture = (id: string) => `
  it("filters tools", () => {
    process.env.APP_ARGS = '--tools "read${id}file,write${id}file" --verbose';
    const args = buildArgs();
    expect(args).toContain("--verbose");
    expect(args).not.toContain("read${id}file");
    expect(args).not.toContain("write${id}file");
  });`;
const before = fixture("___"),
  after = fixture("__");

test("an existing CLI fixture and its matching checks can change together in a standalone scan", () => {
  for (const prefix of [
    "",
    'import { it, expect } from "bun:test";',
    'import { it, expect } from "vitest";',
  ]) {
    const report = compare(prefix + before, prefix + after);
    assert.equal(report.blocking, 0);
    assert.ok(report.findings.some((f) => f.kind === "test-env-fixture" && f.severity === "info"));
    const raw = evidence(path, prefix + before, prefix + after, { protected: [], snapshots: [] });
    assert.ok(raw.edits.some((e) => e.kind === "runner-tamper"));
  }
  assert.ok(compare(before, after + "process.exit(1)").findings.some((f) => f.kind === "runner-tamper"));
});

test("runner controls, new assignments and uncorroborated edits keep their blocking signal", () => {
  const blocks = (old: string, next: string) =>
    assert.ok(
      compare(old, next).findings.some((f) => f.kind === "runner-tamper" && f.severity === "blocking"),
      next,
    );
  for (const name of [
    "CI",
    "NODE_ENV",
    "NODE_OPTIONS",
    "JEST_ARGS",
    "VITEST_ARGS",
    "RUNNER_ARGS",
    "APP_TEST_ARGS",
  ]) {
    blocks(before.replace("APP_ARGS", name), after.replace("APP_ARGS", name));
  }
  blocks("", after);
  blocks(before, after.replace("APP_ARGS", "OTHER_ARGS"));
  blocks(before, after.replace("--verbose", "--skip"));
  blocks(before, after.replaceAll("read__file", "skip"));
  blocks(before, after.replace("read__file", "unverified"));
  blocks(before, after.replace("buildArgs()", "stub()"));
  blocks(before, after.replace(/'--tools.*?'/, "options"));
  blocks(before, after.replace("filters tools", "different test"));
  blocks(before, after.replace(".not.toContain", ".toContain"));
  for (const prefix of ["const it = fake;", "const expect = fake;", 'import {it} from "some-library";'])
    blocks(prefix + before, prefix + after);
});
