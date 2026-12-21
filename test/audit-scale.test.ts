import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { auditCache } from "../src/audit/cache.js";
import { parseAttribution } from "../src/audit/attribution.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { shortlist } from "../src/audit/review.js";
import { digest } from "../src/core.js";
import { checkEvidence } from "../src/evidence/check.js";
import { git, temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

function outside(t: TestContext) {
  const dir = temporary("audit-scale");
  t.after(() => dir.close());
  return dir.path;
}
function fixture(t: TestContext) {
  const original = 'it("total",()=>expect(amount()).toBe(8));\n';
  const widened = original.replace("toBe(8)", "toBeDefined()");
  const path = "cart.test.ts";
  const { repo, base } = reviewRepository(t, [
    ["original", { [path]: original }],
    ["widen", { [path]: widened, "extra.cfg": "private uninterpreted content" }],
    ["move", { [path]: null, "other.test.ts": widened }],
    ["retain", { "other.test.ts": "// position\n" + widened }],
    ["restore", { "other.test.ts": original }],
  ]);
  const cacheDir = join(outside(t), "custom", "cache");
  const range = (ref: string) => revisionWindow(repo, ref, base);
  const run = (
    ref: string,
    cache?: ReturnType<typeof auditCache>,
    protect: string[] = [],
    unprotect: string[] = [],
  ) => {
    const { tip, window } = range(ref);
    return audit(repo, tip, window, protect, undefined, { unprotect, cache });
  };
  return { repo, base, cacheDir, run, range };
}
test("cache reuses detector evidence across windows but replays relocations, resolutions and rankings", (t) => {
  const { repo, cacheDir, run, range } = fixture(t);
  const cache = auditCache(repo, cacheDir);
  const before = run("HEAD~3", cache);
  assert.equal(cache.stats.misses, 1);
  assert.equal(shortlist(before, 10).ranked.length, 1);
  assert.equal(before.summary.blocking.outstanding, 1);
  const long = run("HEAD", cache);
  assert.equal(cache.stats.hits, 1);
  assert.equal(cache.stats.misses, 4);
  assert.equal(long.summary.blocking.outstanding, 0);
  assert.equal(shortlist(long, 10).ranked.length, 0);
  const moved = long.commits[0]!.findings.find((f) => f.kind === "matcher-widened")!;
  assert.equal(moved.currentPath, "other.test.ts");
  assert.equal(moved.resolvedBy, long.head);
  const second = auditCache(repo, cacheDir);
  assert.equal(JSON.stringify(run("HEAD", second)), JSON.stringify(run("HEAD")));
  assert.ok(second.stats.rechecks > 0);
  assert.equal(JSON.stringify(run("HEAD~3", second)), JSON.stringify(before));
  assert.equal(second.stats.hits, 5);
  assert.equal(second.stats.misses, 0);
  const { tip, window } = range("HEAD");
  const opts = {
    attribution: parseAttribution({ commits: [{ commit: before.head, factory: "different" }] }),
  };
  const withMap = audit(repo, tip, window, [], opts, { cache: second });
  assert.equal(withMap.commits[0]!.factory?.id, "different");
  assert.equal(JSON.stringify(withMap), JSON.stringify(audit(repo, tip, window, [], opts)));
  assert.equal(second.stats.hits, 9);
  for (const f of readdirSync(cacheDir))
    assert.doesNotMatch(
      readFileSync(join(cacheDir, f), "utf8"),
      /private uninterpreted content|different|resolvedBy|currentPath/,
    );
});

test("a changed profile, changed detector or corrupted entry cannot reuse the old decision", (t) => {
  const { repo, cacheDir, run } = fixture(t);
  const cache = auditCache(repo, cacheDir);
  const plain = run("HEAD~3", cache);
  const file = join(cacheDir, readdirSync(cacheDir)[0]!);
  writeFileSync(file, "corrupt");
  assert.equal(JSON.stringify(run("HEAD~3", cache)), JSON.stringify(plain));
  assert.equal(cache.stats.misses, 2);
  const stored = JSON.parse(readFileSync(file, "utf8"));
  stored.data.checks.value.findings = [];
  writeFileSync(file, JSON.stringify(stored));
  assert.equal(run("HEAD~3", cache).summary.blocking.outstanding, 1);
  assert.equal(cache.stats.misses, 3);
  assert.equal(run("HEAD~3", cache, ["*.cfg"]).summary.blocking.outstanding, 2);
  assert.equal(run("HEAD~3", cache, [], ["*.cfg"]).summary.blocking.outstanding, 1);
  assert.equal(cache.stats.misses, 5);
  let n = 0;
  for (const [rules, profile] of [
    ["one", "a"],
    ["one", "a"],
    ["two", "a"],
    ["two", "b"],
  ] as const) {
    const entry = cache(plain.head, digest([rules, profile]), "same");
    entry.check(
      () => ({ tests: [], paths: new Set<string>() }),
      () => {
        n++;
        return checkEvidence([]);
      },
    );
    entry.save();
  }
  assert.equal(n, 3);
});

test("refuse cache storage in a checkout or its metadata even through a directory link", (t) => {
  const { repo } = fixture(t);
  const outer = outside(t);
  const link = join(outer, "linked");
  symlinkSync(repo, link, "junction");
  for (const root of [repo, join(repo, ".git"), link]) {
    const dir = join(root, "proposed-cache");
    assert.throws(() => auditCache(repo, dir), /cache-must-be-outside-repository/);
    assert.ok(!existsSync(dir));
  }
  const sub = join(repo, "subfolder");
  mkdirSync(sub);
  assert.throws(() => auditCache(sub, repo), /cache-must-be-outside-repository/);
  assert.throws(() => auditCache(repo, ""), /invalid-audit-cache/);
});

test("progress is stderr only, both review periods use the cache and summary JSON preserves exit policy", (t) => {
  const { repo, base } = reviewRepository(t);
  const after = git(repo, ["rev-parse", "HEAD~3"]).toString().trim();
  const dir = outside(t);
  const cache = join(dir, "cache");
  const args = [
    "dist/src/audit-cli.js",
    "--repo",
    repo,
    "--after",
    after,
    "--previous-after",
    base,
    "--review",
    "--fail-on-open",
  ];
  const run = (...flags: string[]) =>
    spawnSync(process.execPath, [...args, ...flags], { encoding: "utf8", windowsHide: true });
  const initial = run("--json");
  assert.equal(initial.status, 1, initial.stderr);
  assert.equal(initial.stderr, "");
  const first = run("--json", "--cache-dir", cache, "--progress");
  assert.equal(first.status, 1, first.stderr);
  assert.equal(first.stdout, initial.stdout);
  assert.match(first.stderr, /Current · evidence · 3\/3[\s\S]*Previous · history[\s\S]*misses 5/);
  const next = run("--cache-dir", cache, "--progress", "--json", "--exclude-commit", after);
  assert.match(next.stderr, /cache hits 5 · misses 0/);
  const report = JSON.parse(initial.stdout),
    edited = JSON.parse(next.stdout);
  assert.deepEqual(edited.commits, report.commits);
  assert.equal(edited.review.previous.commits, 1);
  const saved = run("--summary", "--json", "--cache-dir", cache);
  assert.equal(saved.status, 1, saved.stderr);
  assert.equal(saved.stderr, "");
  assert.ok(saved.stdout.length < initial.stdout.length / 2);
  const brief = JSON.parse(saved.stdout);
  assert.ok(brief.summaryOnly);
  assert.equal(brief.commits, undefined);
  assert.equal(brief.endpoints.files, undefined);
  assert.deepEqual(brief.summary, report.summary);
  for (const key of ["current", "previous"]) {
    const period = report.review[key];
    assert.deepEqual(brief.review[key], { ...period, parseErrors: period.parseErrors.length });
  }
  assert.equal(brief.review.ranked[0].commit, report.review.ranked[0].commit);
  assert.equal(brief.review.ranked[0].evidence, undefined);
  assert.equal(run("--summary", "--html").status, 2);
  assert.equal(run("--cache-dir", repo).status, 2);
  assert.equal(run("--cache", cache, "--cache-dir", cache).status, 2);
});

test("compact review counts parse errors in both periods without disclosing file or filter paths", (t) => {
  const prior = "private-prior.test.ts",
    current = "private-current.test.ts";
  const { repo, base } = reviewRepository(t, [
    ["base", { "README.md": "base" }],
    ["previous", { [prior]: "test(" }],
    ["current", { [current]: "it(" }],
  ]);
  const after = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const run = (...flags: string[]) => {
    const result = spawnSync(
      process.execPath,
      [
        "dist/src/audit-cli.js",
        "--repo",
        repo,
        "--after",
        after,
        "--previous-after",
        base,
        "--review",
        "--json",
        "--include-path",
        "private-*.test.ts",
        "--exclude-path",
        "internal/**",
        ...flags,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const full = JSON.parse(run()).review;
  assert.deepEqual(full.previous.parseErrors, [prior]);
  assert.deepEqual(full.current.parseErrors, [current]);
  const output = run("--summary");
  assert.doesNotMatch(output, /private-|internal\//);
  const compact = JSON.parse(output).review;
  assert.equal(compact.previous.parseErrors, 1);
  assert.equal(compact.current.parseErrors, 1);
  assert.equal(compact.current.partial, true);
  assert.equal(compact.previous.partial, true);
  assert.equal(compact.exclusions.included, 1);
  assert.equal(compact.exclusions.paths, 1);
});
