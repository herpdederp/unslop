import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { auditCache, type AuditCache } from "../src/audit/cache.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { checkEvidence } from "../src/evidence/check.js";
import { temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

function replay(t: TestContext, history: NonNullable<Parameters<typeof reviewRepository>[1]>) {
  const { repo, base } = reviewRepository(t, history);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const dir = temporary("growth-rechecks");
  t.after(() => dir.close());
  const scan = (cache?: AuditCache) => audit(repo, tip, window, [], undefined, { cache });
  const raw = scan();
  const cold = auditCache(repo, dir.path);
  assert.equal(JSON.stringify(scan(cold)), JSON.stringify(raw));
  assert.equal(cold.stats.misses, raw.commits.length);
  const warm = auditCache(repo, dir.path);
  assert.equal(JSON.stringify(scan(warm)), JSON.stringify(raw));
  assert.equal(warm.stats.hits, raw.commits.length);
  assert.equal(warm.stats.misses, 0);
  return { ...raw, rechecks: warm.stats.rechecks };
}

test("growth requires more than 100 added lines and counts blank lines and a final unterminated line", () => {
  for (const [before, after, expected] of [
    [undefined, "", []],
    ["", "\n".repeat(100), []],
    ["", "\n".repeat(100) + "last", ["+101 lines"]],
    [undefined, "\n".repeat(101), ["+101 lines"]],
    ["first", "first\n" + "\n".repeat(100), []],
    ["first\n", "first\n" + "\n".repeat(101), ["+101 lines"]],
    ["\n", "\n".repeat(101), []],
  ] as const) {
    const { findings } = checkEvidence([{ path: "notes.txt", before, after }]);
    assert.deepEqual(
      findings.filter((f) => f.kind === "growth").map((f) => f.output),
      expected,
    );
  }
});

test("growth-only rechecks use each original parent until its own threshold is crossed", (t) => {
  const file = "manifest.mjs";
  const body = (extra: number) => "export const data = 1;\r\n" + "\r\n".repeat(extra);
  const { commits, rechecks } = replay(t, [
    ["base", { [file]: body(0), "empty.txt": "" }],
    ["first", { [file]: body(101), "empty.txt": "\n".repeat(101) }],
    ["second", { [file]: body(202), "empty.txt": "\n".repeat(100) }],
    ["trim second", { [file]: body(200) + "// end" }],
    ["keep first", { [file]: body(100) + "// end" }],
    ["trim first", { [file]: body(100) }],
  ]);
  const [first, second, trimSecond, , trimFirst] = commits;
  assert.ok(first && second && trimSecond && trimFirst);
  for (const [landing, path, resolved] of [
    [first, file, trimFirst],
    [second, file, trimSecond],
    [first, "empty.txt", second],
  ] as const) {
    const growth = landing.findings.find((f) => f.path === path && f.kind === "growth")!;
    assert.equal(growth.output, "+101 lines");
    assert.equal(growth.status, "resolved");
    assert.equal(growth.resolvedBy, resolved.commit);
  }
  assert.equal(rechecks, 0);
});

test("growth follows an exact move through later edits and deletion while skipped data stays unknown", (t) => {
  const grown = "const count = 1;\n" + "// note\n".repeat(101);
  const { commits, rechecks } = replay(t, [
    ["base", { "initial.ts": "const count = 1;\n" }],
    ["grow", { "initial.ts": grown, "notes.txt": "\n".repeat(102) }],
    ["move", { "initial.ts": null, "moved.ts": grown }],
    ["edit", { "moved.ts": grown + "// later", "notes.txt": "a\0b" }],
    ["delete", { "moved.ts": null }],
  ]);
  const grow = commits[0]!;
  const moved = grow.findings.find((f) => f.kind === "growth" && f.path === "initial.ts")!;
  assert.equal(moved.currentPath, "moved.ts");
  assert.equal(moved.status, "resolved");
  assert.equal(moved.resolvedBy, commits[3]!.commit);
  const skipped = grow.findings.find((f) => f.kind === "growth" && f.path === "notes.txt")!;
  assert.equal(skipped.status, "unknown");
  assert.equal(skipped.resolvedBy, undefined);
  assert.equal(rechecks, 0);
});

test("growth and a new export in one change resolve independently in either order", (t) => {
  const expanded = "export const value = 1;\n" + "\n".repeat(101);
  const { commits, rechecks } = replay(t, [
    ["base", { "a.mjs": "// a", "b.mjs": "// b" }],
    ["extend", { "a.mjs": expanded, "b.mjs": expanded }],
    ["one remains", { "a.mjs": "export const value = 2;", "b.mjs": expanded.replace("export ", "") }],
    ["clear", { "a.mjs": "// done", "b.mjs": "" }],
  ]);
  const [extend, middle, last] = commits;
  assert.ok(extend && middle && last);
  const resolved = (path: string, kind: string) =>
    extend.findings.find((f) => f.path === path && f.kind === kind)!.resolvedBy;
  assert.equal(resolved("a.mjs", "growth"), middle.commit);
  assert.equal(resolved("a.mjs", "new-export"), last.commit);
  assert.equal(resolved("b.mjs", "new-export"), middle.commit);
  assert.equal(resolved("b.mjs", "growth"), last.commit);
  assert.ok(rechecks > 0);
});
