import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { auditCache } from "../src/audit/cache.js";
import { parseAttribution } from "../src/audit/attribution.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { git, temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

test("dependency checks are shared across equivalent requests only within one audit", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.ts": "export const a=1", "b.ts": "export const b=2" }],
    ["next", { "c.ts": "export const c=3" }],
  ]);
  const { tip } = revisionWindow(repo, "HEAD", base);
  const dir = temporary("lookup-memo");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  const rows = [{ parent: base }, { parent: tip }];
  const tests = cache.tests(repo, "rules", rows);
  const paths = new Set(["a.ts", "b.ts"]);
  assert.ok(tests(base).available!(paths));
  assert.ok(tests(base).available!(new Set(["b.ts", "a.ts"])));
  assert.equal(cache.validation.lookups, 1);
  assert.equal(cache.validation.memoHits, 1);
  // Separate revisions, different target sets and different lookup purposes
  // can have different dependencies, even in the same repository.
  assert.ok(tests(tip).available!(paths));
  assert.ok(tests(base).available!(new Set(["a.ts"])));
  assert.ok(tests(base).available!(paths, "setup"));
  assert.ok(tests(base).available!(paths, "files"));
  assert.equal(cache.validation.lookups, 5);
  assert.equal(tests(base, true).available, undefined);
  const next = cache.tests(repo, "rules", rows);
  assert.ok(next(base).available!(paths));
  assert.equal(cache.validation.manifestHits, 1);
  assert.equal(cache.validation.memoHits, 1);
  assert.ok(cache.tests(repo, "changed-rules", rows)(base).available!(paths));
  assert.equal(cache.validation.lookups, 6);
});

test("warm lookups batch distinct objects across parents and repair damaged manifests", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "src/check.ts": "export const value = 1", "also.ts": "export const value = 1" }],
    ["next", { "README.md": "a second parent with the same source blobs" }],
  ]);
  const { tip } = revisionWindow(repo, "HEAD", base);
  const dir = temporary("lookup-objects");
  t.after(() => dir.close());
  const rows = [{ parent: base }, { parent: tip }];
  function check() {
    const cache = auditCache(repo, dir.path);
    const tests = cache.tests(repo, "rules", rows);
    for (const { parent } of rows)
      assert.ok(tests(parent).available!(new Set(["src/check.ts", "also.ts"]), "files"));
    return cache.validation;
  }
  assert.equal(check().lookups, 2);
  // Two root trees, one shared subtree and a single shared source blob.
  const warm = { batches: 1, objects: 4, manifestHits: 2, memoHits: 0, lookups: 0 };
  assert.deepEqual(check(), warm);
  const files = readdirSync(dir.path);
  assert.equal(files.length, 2);
  for (const file of files)
    assert.doesNotMatch(readFileSync(join(dir.path, file), "utf8"), /export const|check\.ts/);
  writeFileSync(join(dir.path, files[0]!), "corrupt");
  const damaged = check();
  assert.equal(damaged.lookups, 1);
  assert.equal(damaged.manifestHits, 1);
  assert.deepEqual(check(), warm);
});

test("warm evidence is identical across overlapping ranges, repaired findings and changing attribution", (t) => {
  const dir = temporary("checks");
  t.after(() => dir.close());
  const path = "sum.test.ts";
  const before = 'it("sum",()=>{expect(add(1,2)).toBe(3);})';
  const after = 'it("sum",()=>{add(1,2);})';
  const { repo, base } = reviewRepository(t, [
    ["start", { [path]: before, "app.ts": "const n=1;" }],
    ["remove", { [path]: after, "app.ts": "try { load('PRIVATE_SOURCE'); } catch(e) { reportFault(e); }" }],
    ["touch", { [path]: after + "\n// changed", "opaque.bin": "a\0b" }],
    ["repair", { [path]: before }],
  ]);
  const cache = auditCache(repo, join(dir.path, "private"));
  const run = (
    head: string,
    after: string,
    expected: number,
    reporters: string[] = [],
    author = "team",
  ) => {
    const { tip, window } = revisionWindow(repo, head, after);
    const factories = {
      attribution: parseAttribution({ authors: [{ email: "test@example.invalid", factory: author }] }),
    };
    const cold = audit(repo, tip, window, [], factories, { reporters });
    let hits = -1;
    const warm = audit(repo, tip, window, [], factories, {
      cache,
      reporters,
      progress: (stage, done, total, cached) => {
        if (stage === "evidence" && done === total) hits = cached;
      },
    });
    assert.equal(hits, expected);
    assert.equal(JSON.stringify(warm), JSON.stringify(cold));
    return warm;
  };
  assert.ok(run("HEAD~1", base, 0).summary.blocking.outstanding);
  const extended = run("HEAD", base, 2);
  assert.equal(extended.summary.blocking.outstanding, 0);
  assert.ok(extended.summary.blocking.resolved);
  assert.equal(run("HEAD", base, 3, [], "new-team").factories!.groups[0]!.id, "new-team");
  run("HEAD", extended.commits[0]!.commit, 2);
  assert.equal(run("HEAD", base, 0, ["reportFault"]).summary.byKind["silent-catch"], undefined);
  const files = readdirSync(join(dir.path, "private")).map((f) => join(dir.path, "private", f));
  assert.equal(files.length, 6);
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /PRIVATE_SOURCE|example\.invalid|new-team/);
    writeFileSync(file, '{"data":null}');
  }
  run("HEAD", base, 0);
  run("HEAD", base, 3);
});

test("a cache cannot be supplied by the audited tree, Git directory or a linked entry", (t) => {
  const { repo, base } = reviewRepository(t);
  for (const target of [repo, join(repo, "cache"), join(repo, ".git", "objects", "cache")]) {
    assert.throws(() => auditCache(repo, target), /cache-must-be-outside-repository/);
  }
  assert.ok(!existsSync(join(repo, "cache")));
  const dir = temporary("checks");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  audit(repo, tip, window, [], undefined, { cache });
  const first = join(dir.path, readdirSync(dir.path)[0]!);
  const backup = readFileSync(first, "utf8");
  linkSync(first, join(dir.path, "other"));
  assert.throws(() => audit(repo, tip, window, [], undefined, { cache }), /unsafe-audit-cache-entry/);
  assert.equal(readFileSync(first, "utf8"), backup);
});

test("weekly progress uses stderr, with warm counts for both periods and identical JSON and exit status", (t) => {
  const { repo, base } = reviewRepository(t);
  const dir = temporary("checks");
  t.after(() => dir.close());
  const middle = git(repo, ["rev-parse", "HEAD~2"]).toString().trim();
  const command = (...flags: string[]) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../src/audit-cli.js", import.meta.url)),
        "--repo",
        repo,
        "--after",
        middle,
        "--previous-after",
        base,
        "--review",
        "--json",
        "--fail-on-open",
        ...flags,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  const plain = command("--no-progress");
  assert.equal(plain.status, 1, plain.stderr);
  assert.equal(plain.stderr, "");
  const args = ["--progress", "--cache", dir.path];
  const cold = command(...args);
  const warm = command(...args);
  for (const result of [cold, warm]) {
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, plain.stdout);
    assert.match(result.stderr, /Current · history/);
    assert.match(result.stderr, /Previous · history/);
    assert.match(result.stderr, /Writing report/);
    assert.doesNotMatch(result.stderr, /\.test\.ts|@|untrusted/);
    assert.ok(JSON.parse(result.stdout).review.previous);
  }
  assert.match(cold.stderr, /2\/2 landings · 0 cached/);
  assert.match(warm.stderr, /2\/2 landings · 2 cached/);
  assert.match(warm.stderr, /3\/3 landings · 3 cached/);
  assert.equal(command("--progress", "--no-progress").status, 2);
});
