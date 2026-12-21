import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { join } from "node:path";
import { temporary } from "../src/source.js";
import { htmlReport } from "../src/audit/html.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { render } from "./audit-dom.js";
import { reviewHistory, reviewRepository } from "./review-priorities.js";

const price = "it('works', () => { expect(price()).toBe(1); expect(tax()).toBe(2); });";
const total = "it('works', () => expect(total()).toBe(3));";

test("a deleted test expands to all its checks and filtered children remain visible", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.test.ts": price }],
    ["remove", { "a.test.ts": null }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const nodes = render(htmlReport(audit(repo, tip, window)));
  const list = nodes.get("list")!;
  const visible = (kind: string) => [...list.descendants()].filter((x) => x.textContent === kind).length;
  list.children[0]!.expand();
  assert.equal(visible("test-deletion"), 1);
  assert.equal(visible("assertion-removed"), 0);
  const nested = [...list.descendants()].find((x) => x.className === "loss")!;
  assert.match(nested.children[0]!.textContent, /2 open assertion removals/);
  nested.expand();
  assert.equal(visible("assertion-removed"), 2);
  const rule = nodes.get("rule")!;
  for (const kind of ["assertion-removed", "test-deletion"]) {
    rule.value = kind;
    rule.oninput!();
    list.children[0]!.expand();
    assert.equal(visible("assertion-removed"), kind === "assertion-removed" ? 2 : 0);
    assert.equal(visible("test-deletion"), kind === "test-deletion" ? 1 : 0);
    assert.ok(![...list.descendants()].some((x) => x.className === "loss"));
  }
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  for (const args of [[], ["--all"]]) {
    const result = spawnSync(
      process.execPath,
      [cli, "--repo", repo, "--after", base, "--fail-on-open", ...args],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /1 open review item · 2 assertion removals grouped under 1 test deletion/);
    assert.equal(
      result.stdout.match(/\[blocking \/ outstanding\] assertion-removed/g)?.length ?? 0,
      args.length ? 2 : 0,
    );
  }
});

test("grouping preserves each finding ID within its file and suite on cold and cached audits", (t) => {
  const temp = temporary("loss-groups");
  t.after(() => temp.close());
  const history = reviewHistory(t, [
    [
      "base",
      {
        "a.test.ts": `describe('cart',()=>{ ${price} });\ndescribe('fee',()=>{ ${total} });`,
        "b.test.ts": `describe('cart',()=>{ ${total} });`,
        "c.test.ts": price,
      },
    ],
    [
      "delete tests and weaken another",
      {
        "a.test.ts": null,
        "b.test.ts": null,
        "c.test.ts": price.replace("expect(tax()).toBe(2);", ""),
      },
    ],
  ]);
  const run = () => history("--cache", join(temp.path, "cache"));
  const report = run();
  assert.deepEqual(run(), report);
  assert.equal(report.summary.blocking.outstanding, 8);
  assert.deepEqual(report.summary.grouping, { openItems: 4, groupedDeletions: 3, groupedAssertions: 4 });
  const { findings, lossGroups } = report.commits[0]!;
  assert.equal(findings.length, 8);
  assert.deepEqual(
    lossGroups,
    findings
      .filter((f) => f.kind === "test-deletion")
      .map((d) => ({
        deletion: d.id,
        assertions: findings
          .filter((f) => f.path === d.path && f.output === d.output && f.kind === "assertion-removed")
          .map((f) => f.id),
      })),
  );
  assert.deepEqual(
    report.review.ranked[0]!.evidence.flatMap((e) => e.findings).sort(),
    findings.map((f) => f.id).sort(),
  );
  assert.equal(report.review.current.openItems, 4);
  const filtered = history("--exclude-path", "a.test.ts");
  // The remaining file pair has one grouped deletion and one standalone loss.
  assert.equal(filtered.review.current.open, 3);
  assert.equal(filtered.review.current.openItems, 2);
  assert.deepEqual(filtered.summary, report.summary);
  assert.deepEqual(filtered.commits, report.commits);
});

test("a retained sibling with the same title, dynamic titles, tables and loops stay separate", (t) => {
  const base = {
    "duplicate.test.ts": total + price,
    "name.test.ts": total.replace("'works'", "title"),
    "table.test.ts": price.replace("it(", "it.each([1, 2])("),
    "loop.test.ts": `for (const value of values) { ${total} }`,
  };
  const report = reviewHistory(t, [
    ["base", base],
    [
      "remove cases",
      { "duplicate.test.ts": total, "name.test.ts": null, "table.test.ts": null, "loop.test.ts": null },
    ],
  ])();
  assert.equal(report.summary.byKind["test-deletion"]?.outstanding, 4);
  assert.equal(report.summary.byKind["assertion-removed"]?.outstanding, 6);
  assert.equal(report.summary.grouping, undefined);
  assert.equal(report.commits[0]!.lossGroups, undefined);
});

test("restoring the registration leaves a still-missing assertion as an individual blocker", (t) => {
  const report = reviewHistory(t, [
    ["base", { "price.test.ts": price }],
    ["remove", { "price.test.ts": null }],
    ["restore one assertion", { "price.test.ts": price.replace("expect(tax()).toBe(2);", "") }],
  ])();
  assert.equal(report.summary.byKind["test-deletion"]?.resolved, 1);
  assert.equal(report.summary.byKind["assertion-removed"]?.resolved, 1);
  assert.equal(report.summary.byKind["assertion-removed"]?.outstanding, 1);
  assert.equal(report.commits[0]!.lossGroups, undefined);
  assert.equal(report.summary.grouping, undefined);
});
