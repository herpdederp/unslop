import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readBehavior } from "../src/review/behavior.js";
import { readGaps } from "../src/review/gaps.js";
import { fixture, spec, weaker } from "./review-fixture.js";

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["dist/src/cli.js", ...args], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 180000,
  });
}

test("the public CLI only plans by default and rejects execution options on static commands", (t) => {
  const f = fixture(t);
  const sentinel = join(f.repo, "ran.txt");
  f.write(
    spec,
    'import { writeFileSync } from "node:fs"\nwriteFileSync(' +
      JSON.stringify(sentinel) +
      ',"executed")\n' +
      weaker,
  );
  const result = cli("behavior", "--repo", f.repo, "--json");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).state, "plan");
  assert.equal(existsSync(sentinel), false);
  for (const args of [
    ["review", "--repo", f.repo, "--input", spec, "--execute"],
    ["gaps", "--repo", f.repo, "--deps", "."],
    ["evidence", "--execute"],
  ]) {
    assert.equal(cli(...args).status, 2);
    assert.equal(existsSync(sentinel), false);
  }
});

test("an untested change still produces a static review with an explicit warning", (t) => {
  const f = fixture(t, { "src/untested.ts": "export const total = 1" });
  f.write("src/untested.ts", "export const total = 2");
  const r = cli("review", "--repo", f.repo, "--execute", "--deps", ".", "--scratch", ".", "--json");
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.behavior, undefined);
  assert.match(report.warnings[0], /No tests selected/);
  assert.ok(report.raw);
});

test(
  "one combined trusted review emits both sealed reports, reuses controls and refuses to overwrite its receipt",
  { timeout: 200_000 },
  (t) => {
    const f = fixture(t);
    f.write(spec, weaker);
    mkdirSync(".work", { recursive: true });
    const file = join(f.repo, "result.json");
    const args = [
      "review",
      "--repo",
      f.repo,
      "--execute",
      "--deps",
      ".",
      "--scratch",
      ".work",
      "--limit",
      "1",
      "--timeout-ms",
      "45000",
      "--contracts",
      "examples/review/boundary.json",
      "--out",
      file,
    ];
    const r = cli(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Lost protection in eligible/);
    const initial = readFileSync(file, "utf8");
    const report = JSON.parse(initial);
    const b = readBehavior(report.behavior),
      g = readGaps(report.gaps);
    assert.equal(b.trials[0]?.outcome, "lost");
    assert.equal(g.trials[0]?.outcome, "gap");
    assert.equal(report.items.length, 1);
    assert.equal(report.items[0].assertion.path, spec);
    assert.deepEqual(report.items[0].caseIds, ["adults.2"]);
    assert.equal(report.behavior.stats.invocations, 8);
    assert.equal(report.gaps.stats.invocations, 4);
    const repeat = cli(...args);
    assert.equal(repeat.status, 2);
    assert.match(repeat.stderr, /already-exists/);
    assert.equal(readFileSync(file, "utf8"), initial);
  },
);
