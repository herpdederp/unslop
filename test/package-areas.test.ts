import assert from "node:assert/strict";
import test from "node:test";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { auditCache } from "../src/audit/cache.js";
import { reviewScope, shortlist } from "../src/audit/review.js";
import { checkEvidence } from "../src/evidence/check.js";
import { scan } from "../src/evidence/scan.js";
import { project } from "../src/review/project.js";
import { checkProject } from "../src/check/check.js";
import { temporary } from "../src/source.js";
import { fixture } from "./review-fixture.js";
import { reviewRepository } from "./review-priorities.js";

const layout = "apps/studio/packages/layout",
  palette = "apps/studio/packages/palette";
const suite = layout + "/src/width.test.ts",
  product = palette + "/src/index.ts",
  local = layout + "/src/index.ts";
const widthLimit = (n: number) => 'it("fits",()=>{expect(width).toBeLessThan(' + n + ")});";
const roots = {
  "apps/studio/package.json": '{"name":"studio"}',
  [layout + "/package.json"]: '{"name":"layout"}',
  [layout + "/src/package.json"]: '{"type":"module"}',
  [palette + "/package.json"]: '{"dependencies":{"pigments":"1"}}',
};
const code = (n: number) => "export const width=" + n + ";\n";

test("a file-scoped scan and project check inherit the same unchanged nested ownership", (t) => {
  const f = fixture(t, { ...roots, [suite]: widthLimit(320), [local]: code(2) });
  f.write(suite, widthLimit(440));
  const scoped = scan({ repo: f.repo, base: f.base, file: [suite] }).report;
  const live = checkProject(project(f.repo, f.base));
  const committed = checkProject(project(f.repo, f.base, f.commit()));
  for (const result of [scoped, live, committed]) {
    assert.equal(result.findings.find((f) => f.kind === "matcher-widened")?.area, layout);
    assert.deepEqual(
      result.counts.packages.map((p) => p.name),
      [layout],
    );
  }
});

test("separate nested packages do not gain review priority or test proximity in flow", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { ...roots, [suite]: widthLimit(320), [product]: code(3) }],
    [
      "loosen",
      {
        [suite]: widthLimit(440) + 'it("measured",()=>{expect(width).toBeDefined()});',
        [product]: code(4),
      },
    ],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const cacheDir = temporary("package-cache");
  t.after(() => cacheDir.close());
  const run = () =>
    audit(repo, tip, window, [], undefined, { flow: true, cache: auditCache(repo, cacheDir.path) });
  const report = run();
  assert.deepEqual(run(), report);
  assert.deepEqual(report.commits[0]!.productionAreas, [palette]);
  const lead = shortlist(report, 5).ranked[0]!;
  assert.equal(lead.evidence[0]!.area, layout);
  assert.deepEqual(lead.coChange, []);
  assert.deepEqual(lead.imports, []);
  assert.equal(report.flow!.overall.coChange.landings, 0);
  assert.equal(report.flow!.overall.lines.withoutTests, 1);
  for (const counts of [report.commits[0]!.counts, report.endpoints]) {
    // Inventories contain test-bearing files only. Production changes are
    // tracked separately in productionAreas and flow.
    assert.deepEqual(
      counts.packages.map((p) => p.name),
      [layout],
    );
    assert.equal(counts.packages[0]!.net.tests, 1);
  }
});

test("a shared package and a unique relative runtime import are separate signals", (t) => {
  const first = 'import {width} from "./index";';
  const { repo, base } = reviewRepository(t, [
    ["base", { ...roots, [suite]: first + widthLimit(320), [local]: code(3), [product]: code(1) }],
    ["linked", { [suite]: first + widthLimit(440), [local]: code(4), [product]: code(2) }],
    [
      "ambiguous",
      { [suite]: first + widthLimit(480), [local]: code(5), [layout + "/src/index.js"]: code(5) },
    ],
    [
      "type only",
      {
        [suite]: 'import type {Value} from "./other";' + widthLimit(520),
        [layout + "/src/other.ts"]: code(3),
      },
    ],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const scope = reviewScope([], [local, layout + "/src/index.js", layout + "/src/other.ts"])!;
  const report = audit(repo, tip, window, [], undefined, { scope, flow: true });
  const ranked = shortlist(report, 5).ranked;
  assert.equal(ranked.length, 3);
  for (const r of ranked) {
    assert.deepEqual(r.coChange, [layout]);
    assert.deepEqual(
      r.imports.map((x) => x.path),
      r.subject === "linked" ? [local] : [],
    );
  }
  const filtered = shortlist({ ...report, commits: scope.select(report) }, 5).ranked;
  assert.ok(filtered.length);
  for (const r of filtered) {
    assert.deepEqual(r.coChange, []);
    assert.deepEqual(r.imports, []);
  }
  assert.equal(report.flow!.overall.coChange.landings, 0);
  const full = audit(repo, tip, window, [], undefined, { flow: true });
  assert.equal(full.flow!.overall.coChange.landings, 3);
  assert.equal(full.flow!.overall.coChange.directImportLandings, 1);
  assert.equal(full.flow!.overall.lines.withoutTests, 1);
  const included = reviewScope([], [], [suite, product])!;
  const partial = audit(repo, tip, window, [], undefined, { flow: true, scope: included });
  assert.equal(partial.flow!.overall.coChange.landings, 0);
  assert.equal(partial.flow!.overall.coChange.directImportLandings, 0);
  assert.equal(partial.flow!.overall.lines.withoutTests, 1);
});

test("a direct import across package boundaries does not turn into an area match", (t) => {
  const statement = 'import { width } from "../../palette/src/index";';
  const { repo, base } = reviewRepository(t, [
    ["base", { ...roots, [suite]: statement + widthLimit(320), [product]: code(2) }],
    ["cross-package", { [suite]: statement + widthLimit(400), [product]: code(3) }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window, [], undefined, { flow: true, survival: false });
  const entry = shortlist(report, 1).ranked[0]!;
  assert.deepEqual(entry.coChange, []);
  assert.deepEqual(
    entry.imports.map((link) => link.path),
    [product],
  );
  assert.equal(report.flow!.overall.coChange.landings, 0);
  assert.equal(report.flow!.overall.coChange.directImportLandings, 1);
  assert.equal(report.flow!.overall.lines.withoutTests, 1);
});

test("package creation, deletion and reparenting use the manifest at each pinned revision", (t) => {
  const manifest = layout + "/package.json";
  const { repo, base } = reviewRepository(t, [
    ["base", { "apps/studio/package.json": roots["apps/studio/package.json"], [suite]: widthLimit(320) }],
    ["nested", { [manifest]: roots[manifest]!, [suite]: widthLimit(360) }],
    ["remove", { [manifest]: null, [suite]: null }],
    ["fallback", { [suite]: widthLimit(400) }],
    ["weaken", { [suite]: widthLimit(440) }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window);
  assert.deepEqual(
    report.commits.map((c) => c.counts.packages.map((p) => p.name)),
    [[layout], [layout], ["apps/studio"], ["apps/studio"]],
  );
  assert.equal(report.commits[1]!.findings.find((f) => f.kind === "test-deletion")?.area, layout);
  assert.equal(
    report.commits.at(-1)!.findings.find((f) => f.kind === "matcher-widened")?.area,
    "apps/studio",
  );
  assert.deepEqual(
    report.endpoints.packages.map((p) => p.name),
    ["apps/studio"],
  );
  const standalone = checkEvidence([
    { path: suite, before: widthLimit(320), after: widthLimit(360) },
    { path: manifest, before: roots[manifest]!, after: roots[manifest]! },
  ]);
  assert.equal(standalone.findings[0]!.area, layout);
});
