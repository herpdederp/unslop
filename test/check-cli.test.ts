import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { checkProject } from "../src/check/check.js";
import { review } from "../src/evidence/log.js";
import { queue } from "../src/review/queue.js";
import { git, temporary } from "../src/source.js";
import { fixture, spec, suite } from "./review-fixture.js";

const main = "src/index.ts";
const initial = {
  "package.json": JSON.stringify({ name: "example", main }),
  [main]: "export const entry=1;",
};
function run(expected: number, ...args: string[]) {
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
  });
  assert.equal(result.status, expected, result.error?.message ?? [result.stderr, result.stdout].join("\n"));
  return expected === 2 && result.stderr ? result.stderr : result.stdout;
}
function report(repo: string, expected: number, ...args: string[]): ReturnType<typeof checkProject> {
  return JSON.parse(run(expected, "check", "--repo", repo, "--json", ...args));
}

test("public check compares the worktree by default and a pinned candidate ignores dirty files", (t) => {
  const f = fixture(t, initial);
  f.write(main, initial[main] + "\nimport 'absent';");
  git(f.repo, ["add", main]);
  f.write("src/new.ts", "export function refund(){ throw new Error('Not implemented') }");
  const dir = temporary("check-results");
  t.after(() => dir.close());
  const path = join(dir.path, "check.json");
  const r = report(f.repo, 1, "--out", path);
  assert.equal(r.kind, "unslop-check-v1");
  assert.equal(r.status, "fail");
  assert.equal(r.blocking, 2);
  assert.equal(r.base, f.base);
  assert.match(r.head, /^worktree-/);
  assert.deepEqual(r.files, [main, "src/new.ts"]);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), r);
  const clean = report(f.repo, 0, "--head", "HEAD");
  assert.equal(clean.head, f.base);
  assert.equal(clean.status, "pass");
  assert.equal(clean.findings.length, 0);
  assert.equal(
    JSON.parse(run(2, "check", "--repo", f.repo, "--head", "HEAD", "--out", path)).error,
    "EEXIST",
  );
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), r);
  const ranked = JSON.parse(run(0, "review", "--input", path, "--json"));
  assert.equal(ranked.head, r.head);
  assert.equal(ranked.items[0].category, "undeclared-import");
});

test("public --all lists inherited dependencies separately from reportable changes", (t) => {
  const manifest = {
    name: "sample",
    scripts: { build: "tsc --noEmit" },
    devDependencies: { typescript: "6", retired: "1" },
  };
  const f = fixture(t, { ...initial, "package.json": JSON.stringify(manifest) });
  f.write(main, "export const entry=2;");
  const all = report(f.repo, 0, "--all", "--fail-on", "unused-dependency");
  assert.deepEqual(
    all.quality.inherited?.map((item) => [item.path, item.output]),
    [["package.json", "retired"]],
  );
  assert.equal(all.quality.byKind["unused-dependency"]?.inherited, 1);
  assert.equal(all.findings.length, 0);
  assert.match(
    run(0, "check", "--repo", f.repo, "--all"),
    /\[inherited\] package.json\s+unused-dependency\s+retired/,
  );
});

test("new rules can be piloted or promoted without weakening test protections", (t) => {
  const f = fixture(t);
  f.write(
    "src/orphan.ts",
    "export function example(label:string){if(label===null)return 'none';return label}",
  );
  let r = report(f.repo, 0, "--typed");
  assert.equal(r.quality.byKind["redundant-condition"]?.introduced, 1);
  assert.equal(r.quality.byKind["unused-file"]?.introduced, 1);
  r = report(f.repo, 1, "--fail-on", "unused-file");
  assert.equal(r.blocking, 1);
  assert.equal(r.quality.byKind["redundant-condition"], undefined);
  assert.equal(report(f.repo, 0, "--entry", "src/orphan.ts", "--fail-on", "unused-file").blocking, 0);
  f.write(
    spec,
    suite.replace(
      "() => expect(eligible(18)).toBe(true)",
      "() => { try {expect(eligible(18)).toBe(true)} catch {} }",
    ),
  );
  f.write("src/orphan.ts", "// ... the rest of the code stays the same");
  const pilot = report(f.repo, 1, "--advisory");
  assert.ok(pilot.findings.some((f) => f.kind === "assertion-swallowed" && f.severity === "blocking"));
  assert.equal(pilot.findings.find((f) => f.kind === "omitted-code")?.severity, "info");
  assert.equal(queue({ input: pilot }).items[0]?.category, "assertion-swallowed");
});

test("declarations must name an exact finding and logs remain outside the repository", (t) => {
  const f = fixture(t, initial);
  const dir = temporary("check-declarations");
  t.after(() => dir.close());
  const file = join(dir.path, "why.json"),
    log = join(dir.path, "findings.jsonl");
  f.write(main, initial[main] + "\nimport 'framework';");
  const args = ["--log", log, "--task", "review"];
  const raw = report(f.repo, 1, ...args);
  const edit = raw.findings.find((f) => f.kind === "undeclared-import")?.id;
  assert.ok(edit);
  writeFileSync(file, JSON.stringify([{ edit, reason: "Supplied by the framework host." }]));
  const declared = report(f.repo, 0, ...args, "--declarations", file);
  assert.equal(declared.declared, 1);
  assert.equal(declared.blocking, 0);
  const rows = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows.filter((row) => row.edit === edit).length, 1);
  f.write(main, initial[main] + "\nimport 'another';");
  assert.equal(
    JSON.parse(run(2, "check", "--repo", f.repo, "--declarations", file)).error,
    "invalid-declarations",
  );
});

test("the pilot separates runs from reviewed findings, actual fixes, intentional code and false alarms", (t) => {
  const f = fixture(t, initial);
  const dir = temporary("check-pilot");
  t.after(() => dir.close());
  const log = join(dir.path, "pilot.jsonl");
  const args = ["--log", log, "--task", "pilot"];
  f.write(main, "import 'unlisted'; export const n=1;");
  f.write("src/plugin.ts", "export const start=()=>1");
  f.write("src/listener.ts", "export const listen=()=>2");
  report(f.repo, 1, ...args);
  report(f.repo, 0, ...args, "--advisory");
  f.write(main, "export function bad( { ");
  f.write("src/maybe.ts", "export function missing(){throw new Error('Not implemented')}");
  report(f.repo, 2, ...args);
  const initialReview = JSON.parse(run(0, "evidence", "review", "--log", log));
  assert.deepEqual(initialReview.checks, { pass: 1, fail: 1, incomplete: 1 });
  assert.equal(initialReview.byKind["implementation-stub"], undefined);
  const pending = review(log).pending;
  const dep = pending.find((f) => f.kind === "undeclared-import")!;
  const files = pending.filter((f) => f.kind === "unused-file");
  assert.equal(files.length, 2);
  assert.throws(() => review(log, { id: dep.id, verdict: "wrong", outcome: "fixed" }));
  assert.throws(() => review(log, { id: dep.id, verdict: "right", outcome: "false-alarm" }));
  const result = JSON.parse(
    run(0, "evidence", "judge", "--log", log, "--id", dep.id, "--verdict", "right", "--outcome", "fixed"),
  );
  assert.equal(result.byKind["undeclared-import"].fixed, 1);
  review(log, { id: files[0]!.id, verdict: "right", outcome: "kept" });
  review(log, { id: files[1]!.id, verdict: "wrong", outcome: "false-alarm" });
  const saved = review(log);
  assert.deepEqual(saved.byKind["unused-file"], {
    pending: 0,
    judged: 2,
    right: 1,
    wrong: 1,
    fixed: 0,
    kept: 1,
    falseAlarms: 1,
    unspecified: 0,
  });
  assert.equal(saved.judged, 3);
  assert.equal(saved.byKind["undeclared-import"]?.fixed, 1);
  assert.doesNotMatch(readFileSync(log, "utf8"), /Not implemented|unlisted|export const/);
});

test("broken syntax and missing comparison inputs never produce a clean verdict", (t) => {
  const f = fixture(t, initial);
  f.write(main, "export function incomplete( { ");
  const result = report(f.repo, 2);
  assert.equal(result.status, "incomplete");
  assert.deepEqual(result.quality.scope.head.skipped, [main]);
  assert.deepEqual(JSON.parse(run(2, "check", "--repo", f.repo, "--base", "no-such-base")), {
    error: "git-rev-parse-failed",
  });
  for (const args of [
    ["--knip-head", "missing.json"],
    ["--fail-on", "unknown"],
    ["--advisory", "--fail-on", "unused-local"],
  ]) {
    const error = JSON.parse(run(2, "check", "--repo", f.repo, ...args));
    assert.ok(error.error);
    assert.match(error.usage, /unslop check/);
  }
});

test("installed Knip runs on both snapshots and a shared issue counts once", (t) => {
  const f = fixture(t, { ...initial, [main]: "import 'existing';\n" + initial[main] });
  f.write(main, "import 'existing';\nimport 'absent';\n" + initial[main]);
  const r = report(f.repo, 1, "--knip");
  const issue = r.findings.find((f) => f.kind === "undeclared-import");
  assert.equal(issue?.output, "absent");
  assert.ok(issue && "engines" in issue);
  assert.deepEqual(issue.engines, ["source", "knip"]);
  assert.deepEqual(r.quality.byKind["undeclared-import"], { introduced: 1, inherited: 1, resolved: 0 });
});
