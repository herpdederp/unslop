import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { auditCache } from "../src/audit/cache.js";
import { audit, type AuditProgress } from "../src/audit/report.js";
import { reviewScope } from "../src/audit/review.js";
import { git, temporary } from "../src/source.js";

const day = 86400;
const start = Date.parse("2024-03-04T12:00:00Z") / 1000;
const attribution = parseAttribution({});
type Edit = {
  day: number;
  files: Record<string, string | null>;
  subject?: string;
  branch?: string;
  from?: number;
  merge?: number;
};
function fixture(t: TestContext, edits: Edit[]) {
  const dir = temporary("measures");
  t.after(() => dir.close());
  const repo = dir.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const input = edits
    .map(
      ({ day: d, files, subject = "edit", branch = "main", from, merge }, i) =>
        "commit refs/heads/" +
        branch +
        "\nmark :" +
        (i + 1) +
        "\ncommitter Test <test@example.invalid> " +
        (start + d * day) +
        " +0000\n" +
        data(subject) +
        (from ? "from :" + from + "\n" : "") +
        (merge ? "merge :" + merge + "\n" : "") +
        Object.entries(files)
          .map(([path, body]) =>
            body === null ? "D " + path + "\n" : "M 100644 inline " + path + "\n" + data(body),
          )
          .join("") +
        "\n",
    )
    .join("");
  git(repo, ["fast-import", "--quiet"], Buffer.from(input + "done\n"));
  return repo;
}

const line = (n: number) =>
  "export const uniqueProductIdentifier" +
  n +
  " = 'a sufficiently long line of production text " +
  n +
  "';\n";

test("survival counts unique first-parent origins, follows moves and stops at each exact deadline", (t) => {
  const repo = fixture(t, [
    { day: 0, files: { "old.ts": line(0) } },
    { day: 1, files: { "src/item.ts": line(1) + "\n" + line(2) + line(3) } },
    { day: 6, files: { "src/item.ts": line(1).replace(" = ", "    =    ") + line(2) + line(3) } },
    { day: 8, files: { "src/item.ts": null, "src/renamed.ts": line(1) + line(3) } },
    { day: 11, files: { "src/renamed.ts": line(3), "src/pieces.ts": line(1) } },
    { day: 15, files: { "src/renamed.ts": null } },
    { day: 16, files: { "src/pieces.ts": null } },
    { day: 32, files: { "status.md": "complete\n" } },
  ]);
  const cacheDir = temporary("measurement-cache");
  t.after(() => cacheDir.close());
  const cache = auditCache(repo, cacheDir.path);
  const progress: Parameters<AuditProgress>[] = [];
  const run = (head: string) =>
    audit(
      repo,
      head,
      { from: start + day, to: start + day },
      [],
      { attribution },
      { flow: true, cache, progress: (...p) => progress.push(p) },
    );
  const report = run("HEAD");
  const flow = report.flow!;
  assert.equal(flow.landings.length, 1);
  assert.deepEqual(flow.landings[0]!.survival, {
    originated: 3,
    retained: { 7: 2, 14: 1, 30: 0 },
    share: { 7: 2 / 3, 14: 1 / 3, 30: 0 },
    mature: [7, 14, 30],
  });
  assert.deepEqual(
    flow.overall.survival.map((h) => h.lostMajority),
    [0, 1, 1],
  );
  assert.deepEqual(
    flow.rework.map((h) => h.measured),
    [1, 1, 1],
  );
  assert.equal(flow.rework[1]!.bands[0]!.counts["majority-removed"], 1);
  assert.equal(flow.overall.lines.productAdded, 4);
  assert.equal(flow.overall.lines.withoutTests, 4);
  assert.equal(flow.overall.lines.untestedShare, 1);
  progress.length = 0;
  assert.deepEqual(run("HEAD"), report);
  assert.ok(progress.some(([stage, , , hits]) => stage === "survival" && hits > 0));
  assert.ok(
    progress.some(
      ([stage, done, total, hits]) => stage === "source" && done === total && hits === total && hits > 0,
    ),
  );
  assert.ok(
    progress.some(
      ([stage, done, total]) =>
        stage === "survival" && done === total && done === flow.coverage.files && done > 0,
    ),
  );
  for (const file of readdirSync(cacheDir.path).filter((p) => p.startsWith("unslop-flow-")))
    assert.doesNotMatch(readFileSync(cacheDir.path + "/" + file, "utf8"), /sufficiently long line/);
  const earlier = run("HEAD~3").flow!;
  assert.deepEqual(earlier.landings[0]!.survival.retained, { 7: 2, 14: null, 30: null });
  assert.equal(earlier.overall.survival[1]!.mature, 0);
  assert.equal(earlier.overall.survival[1]!.share, null);
});

test("binary history, missing checks and formatting do not turn unknown survival into a measured zero", (t) => {
  const repo = fixture(t, [
    { day: 0, files: { "older.ts": line(0) } },
    { day: 1, subject: "chore(lint): update generated styles", files: { "style.ts": line(1) } },
    { day: 2, files: { "new.ts": line(2) } },
    { day: 4, files: { "new.ts": "\0binary\0" } },
    { day: 12, files: { "new.ts": null } },
    { day: 13, files: { "valid.ts": line(3) } },
    { day: 36, files: { "notice.md": "finished" } },
  ]);
  const report = audit(
    repo,
    "HEAD",
    { from: start + day, to: start + 13 * day },
    [],
    { attribution },
    { flow: true },
  );
  const flow = report.flow!;
  assert.equal(flow.overall.formatting.landings, 1);
  assert.equal(flow.overall.formatting.productAdded, 1);
  assert.deepEqual(flow.landings[0]!.survival.mature, []);
  assert.equal(flow.coverage.unavailable, 1);
  assert.equal(flow.landings[1]!.survival.retained[7], null);
  assert.equal(flow.landings[1]!.survival.retained[14], 0);
  assert.equal(flow.landings[2]!.survival.originated, null);
  assert.equal(flow.landings[4]!.exports.noImporter, 1);
  assert.equal(flow.landings[4]!.survival.retained[7], 1);
  assert.ok(flow.overall.partial);
  const empty = audit(
    repo,
    "HEAD",
    { from: start + day * 6, to: start + day * 7 },
    [],
    { attribution },
    { flow: true },
  ).flow!;
  assert.equal(empty.overall.landings, 0);
  assert.equal(empty.overall.debt.perThousandAdded, null);
  assert.equal(empty.overall.tests.mocksPerFile, null);
  assert.equal(empty.overall.survival[0]!.share, null);
});

test("a merge owns its side-branch additions once and unchanged files survive an idle interval", (t) => {
  const repo = fixture(t, [
    { day: 0, files: { "readme.md": "start" } },
    { day: 1, branch: "topic", from: 1, files: { "p.ts": line(1) + line(2) } },
    { day: 2, files: { "main.ts": line(3) } },
    {
      day: 3,
      merge: 2,
      files: { "p.ts": line(1) + line(2) },
      subject: "integrate\n\nFactory: build-a\nFactory-Version: v1",
    },
    { day: 14, files: { "readme.md": "done" } },
  ]);
  const result = audit(
    repo,
    "HEAD",
    { from: start + day, to: start + 3 * day },
    [],
    { attribution },
    { flow: true },
  ).flow!;
  assert.equal(result.overall.landings, 2);
  assert.equal(result.overall.survival[0]!.retained, 3);
  assert.equal(result.landings[1]!.survival.originated, 2);
  assert.equal(result.weekly[0]!.factories.find((f) => f.factory === "build-a")?.lines.productAdded, 2);
});

const oldFn = "export function before(v: number) { const x=v+1; const y=x*2; return y; }\n";
const copy = "export function later(input: number) { const next=input+1; const out=next*2; return out; }\n";
function project(t: TestContext) {
  return fixture(t, [
    {
      day: 0,
      files: {
        "apps/a/debt.ts": "const x = input as string;\ntry { save() } catch {}\n",
        "apps/a/f.spec.ts": 'it("status",()=>expect(status()).toBe("ready"));\n',
        "apps/b/base.ts": oldFn,
        "reader.ts": 'import { consumed as used } from "./apps/a/entry.js";\n',
        "app-baseline.json": '{"total":3}',
      },
    },
    {
      day: 1,
      subject: "private fixture label\n\nFactory: build-a\nFactory-Version: v1",
      files: {
        "apps/a/debt.ts": "const x = String(input);\ntry { save() } catch (error) { throw error; }\n",
        "apps/a/f.spec.ts": 'const fake = vi.fn();\nit("status",()=>expect(status()).toBeTruthy());\n',
        "apps/a/entry.ts": "export const consumed = 3;\nexport const unused = 7;\n",
        "apps/b/copy.ts": copy,
        "app-baseline.json": '{"total":2}',
      },
    },
    { day: 2, files: { "apps/b/value.ts": "const x = input as number;\n" } },
    { day: 3, files: { "apps/b/value.ts": "const x = Number(input);\n" } },
    {
      day: 9,
      files: {
        "apps/b/base.ts": null,
        "apps/b/moved.ts": oldFn,
        "reader.ts": 'import {unused} from "./apps/a/entry";\n',
      },
    },
  ]);
}
const profile = ["**/*-baseline.json"];

test("flow distinguishes pre-existing paydown from resolution and measures weekly product and test changes", (t) => {
  const repo = project(t);
  const window = { from: start + day, to: start + day * 10 };
  const report = audit(repo, "HEAD", window, profile, { attribution }, { flow: true });
  const flow = report.flow!,
    first = flow.landings[0]!;
  assert.equal(flow.weekly.length, 2);
  assert.equal(flow.weekly[0]!.week, "2024-03-04");
  assert.equal(first.byKind.cast!.removed, 1);
  assert.deepEqual(
    first.removals.find((item) => item.kind === "cast"),
    {
      status: "removed",
      kind: "cast",
      path: "apps/a/debt.ts",
      side: "before",
      line: 1,
    },
  );
  assert.equal(first.byKind["silent-catch"]!.removed, 1);
  assert.equal(first.debt.delta, -2);
  assert.equal(first.byKind["matcher-widened"]!.removed, null);
  assert.equal(flow.overall.byKind.cast!.introduced, 1);
  assert.equal(flow.overall.byKind.cast!.resolved, 1);
  assert.equal(flow.overall.byKind.cast!.removed, 2);
  assert.equal(flow.overall.byKind.cast!.delta, -1);
  assert.equal(flow.overall.byKind.cast!.outstanding, 0);
  assert.equal(first.ratchets.tightened, 1);
  assert.equal(first.coChange.landings, 1);
  assert.equal(first.lines.withoutTests, 1);
  assert.equal(first.lines.productAdded, 5);
  assert.equal(first.debt.perThousandAdded, -400);
  assert.equal(first.tests.mocksPerFile, 1);
  assert.equal(first.tests.assertionsPerTest, 1);
  assert.equal(first.duplication.added, 1);
  assert.equal(flow.overall.duplication.added, 1);
  assert.equal(first.exports.imported, 1);
  assert.equal(first.exports.noImporter, 2);
  assert.equal(flow.weekly[1]!.lines.productAdded, 1);
  assert.equal(flow.weekly[0]!.factories.find((f) => f.factory === "build-a")?.coChange.share, 1);
  assert.deepEqual(report.summary, audit(repo, "HEAD", window, profile, { attribution }).summary);
  const reduced = audit(
    repo,
    "HEAD",
    window,
    profile,
    { attribution },
    { flow: true, scope: reviewScope([report.commits[1]!.commit], ["apps/b/**"]) },
  );
  assert.deepEqual(reduced.summary, report.summary);
  assert.equal(reduced.flow!.landings.length, 2);
  assert.equal(reduced.flow!.landings[0]!.lines.withoutTests, 0);
  assert.equal(reduced.flow!.landings[0]!.duplication.added, 0);
});

test("weekly export usage includes unchanged callers, distinguishes removals and avoids claims under uncertainty", (t) => {
  const repo = fixture(t, [
    {
      day: 0,
      files: {
        "legacy.ts": "export const existed=1;\n",
        "caller.ts": 'export { value as item } from "./fresh";\n',
      },
    },
    {
      day: 1,
      files: {
        "fresh.ts": "export const value=1;\nexport const temporary=2;\n",
        "maybe.ts": "export const data=3;\n",
      },
    },
    {
      day: 2,
      files: { "fresh.ts": "export const value=1;\n", "alias.ts": 'import * as ns from "./maybe";\n' },
    },
    { day: 8, files: { "broken.ts": "export function (", "unknown.ts": "export const absent=5;\n" } },
  ]);
  const flow = audit(
    repo,
    "HEAD",
    { from: start + day, to: start + day * 9 },
    [],
    { attribution },
    { flow: true },
  ).flow!;
  assert.deepEqual(flow.weekly[0]!.exports, { imported: 1, noImporter: 0, removed: 1, unknown: 1 });
  assert.equal(flow.weekly[1]!.exports.noImporter, 0);
  assert.equal(flow.weekly[1]!.exports.unknown, 1);
  assert.equal(flow.weekly[1]!.duplication.unknownLandings, 1);
  assert.equal(flow.coverage.peakMissingSources, 1);
});

test("compact output omits commits, subjects, code and individual findings and retains the audit exit policy", (t) => {
  const repo = project(t);
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [cli, "--repo", repo, "--from", "2024-03-05", "--to", "2024-03-16", "--protect", ...profile, ...args],
      { encoding: "utf8", windowsHide: true },
    );
  const result = run("--flow", "--summary", "--review", "--progress", "--fail-on-open");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /survival/);
  assert.doesNotMatch(
    result.stdout,
    /private fixture label|apps\/a|ready|"findings"|"removals"|"landings":\[/,
  );
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.summary.commits, 4);
  assert.equal(parsed.commits, undefined);
  assert.equal(parsed.flow.weekly.length, 2);
  assert.ok(parsed.review.trends.length);
  const compact = run("--flow", "--no-survival", "--summary", "--review", "--progress", "--fail-on-open");
  assert.equal(compact.status, 1, compact.stderr);
  assert.doesNotMatch(compact.stderr, /survival/i);
  const skipped = JSON.parse(compact.stdout);
  assert.equal(skipped.flow.survivalStatus, "not-measured");
  assert.deepEqual(skipped.flow.overall, { ...parsed.flow.overall, survival: [] });
  assert.deepEqual(skipped.flow.rework, []);
  assert.equal(skipped.flow.coverage.files, null);
  assert.equal(skipped.flow.coverage.unavailable, null);
  assert.equal(skipped.flow.coverage.through, null);
  for (const w of skipped.flow.weekly) {
    assert.deepEqual(w.survival, []);
    for (const f of w.factories) assert.deepEqual(f.survival, []);
  }
  assert.deepEqual(skipped.summary, parsed.summary);
  assert.equal(run("--no-survival").status, 2);
  const text = run("--flow", "--no-survival");
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Line survival and rework not measured/);
  assert.doesNotMatch(text.stdout, /mature landings measured/);
  const html = run("--flow", "--no-survival", "--html");
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /"survivalStatus":"not-measured"/);
  const legacy = run("--summary");
  assert.equal(legacy.status, 0);
  assert.equal(JSON.parse(legacy.stdout).flow, undefined);
  assert.equal(run("--summary", "--html").status, 2);
  assert.equal(run("--flow", "--attribution-only").status, 2);
});
