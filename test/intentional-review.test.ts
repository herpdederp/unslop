import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { proposedTargets, sample } from "../src/audit/evaluation.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit, type AuditReport } from "../src/audit/report.js";
import { loadReviewDeclarations } from "../src/audit/review-declarations.js";
import { shortlist } from "../src/audit/review.js";
import { temporary } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", windowsHide: true });
function outside(t: TestContext) {
  const temp = temporary("review-declarations");
  t.after(() => temp.close());
  return join(temp.path, "decisions.json");
}
const declaration = (commit: string, edit: string) => ({
  commit,
  edit,
  reviewer: "reviewer-1",
  reason: "Retired endpoint </script><script>old()</script>",
});
type Commit = AuditReport["commits"][number];
function losses(c: Commit) {
  return c.findings
    .filter((f) => f.kind === "test-deletion" || f.kind === "assertion-removed")
    .map((f) => declaration(c.commit, f.id));
}

test("only declared losses leave review, including contextual entries, before the top limit", (t) => {
  const { repo, base } = reviewRepository(t);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window);
  const before = JSON.stringify(report);
  const [loss, , partial, growth, swap] = report.commits;
  assert.ok(loss && partial && growth && swap);
  const decisions = [
    ...losses(loss),
    ...losses(partial),
    ...losses(swap),
    declaration(growth.commit, growth.findings.find((f) => f.kind === "matcher-widened")!.id),
    declaration(swap.commit, swap.findings.find((f) => f.kind === "disabled-test")!.id),
    declaration(swap.commit, "f".repeat(64)),
  ];
  const rank = (netOnly: boolean) => shortlist(report, 10, undefined, netOnly, undefined, decisions);
  const normal = rank(false);
  assert.deepEqual(
    normal.ranked.map((r) => r.subject),
    ["swap", "growth"],
  );
  assert.deepEqual(
    normal.ranked[0]!.evidence.map((e) => e.kind),
    ["disabled-test"],
  );
  assert.equal(normal.contextual.length, 0);
  assert.equal(normal.eligible.length, 2);
  assert.equal(normal.declarations?.applied.length, 6);
  assert.equal(normal.declarations?.unmatched, 3);
  assert.deepEqual(rank(true).ranked, []);
  assert.equal(JSON.stringify(report), before);
});

const tests = ["a", "b", "c", "d"].map((name) => "it('" + name + "',()=>expect(" + name + "()).toBe(2));");
test("a partial declaration keeps independent assertions and recomputes concentration and tie breaks", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.test.ts": tests.join(""), "b.test.ts": tests.join("") }],
    ["older", { "a.test.ts": tests.slice(2).join("") }],
    ["newer", { "b.test.ts": tests.slice(1).join("") }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window);
  const older = report.commits[0]!;
  const removed = older.findings.find((f) => f.output === "a" && f.kind === "test-deletion")!;
  const assertion = older.findings.find((f) => f.output === "a" && f.kind === "assertion-removed")!;
  const rank = (ids: string[], top = 2) =>
    shortlist(
      report,
      top,
      undefined,
      true,
      undefined,
      ids.map((edit) => declaration(older.commit, edit)),
    ).ranked;
  assert.equal(rank([])[0]!.score, 86);
  const partial = rank([removed.id])[0]!;
  assert.equal(partial.score, 71);
  assert.ok(partial.evidence.every((e) => e.context.every((line) => !/half of/i.test(line))));
  assert.ok(partial.evidence.some((e) => e.findings.includes(assertion.id)));
  const both = rank([removed.id, assertion.id]);
  assert.deepEqual(
    both.map((entry) => [entry.subject, entry.score, entry.assertionLoss]),
    [
      ["newer", 70, 1],
      ["older", 70, 1],
    ],
  );
  assert.equal(both[1]!.net.assertions, -2);
  assert.equal(rank([removed.id, assertion.id], 1)[0]!.subject, "newer");
  assert.deepEqual(older.counts.concentrated, ["a.test.ts"]);
});

test("an approval cannot follow a repeated edit after restoration, or override the selected scope", (t) => {
  const original = tests.join("");
  const reduced = tests.slice(1).join("");
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.test.ts": original }],
    ["first", { "a.test.ts": reduced }],
    ["restore", { "a.test.ts": original }],
    ["again", { "a.test.ts": reduced }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const report = audit(repo, tip, window);
  const first = report.commits[0]!,
    again = report.commits[2]!;
  assert.deepEqual(
    losses(first).map((d) => d.edit),
    losses(again).map((d) => d.edit),
  );
  const result = shortlist(report, 10, undefined, false, undefined, losses(first));
  assert.equal(result.declarations?.unmatched, 2);
  assert.deepEqual(result.eligible, [again.commit]);
  const file = outside(t);
  writeFileSync(file, JSON.stringify([...losses(first), ...losses(again)]));
  const args = ["--repo", repo, "--after", base, "--review", "--review-declarations", file];
  const filtered = run(...args, "--exclude-path", "a.test.ts", "--json");
  assert.equal(filtered.status, 0, filtered.stderr);
  const scoped = JSON.parse(filtered.stdout);
  assert.equal(scoped.review.declarations.unmatched, 4);
  assert.deepEqual(scoped.review.declarations.applied, []);
  assert.doesNotMatch(filtered.stdout, /Retired endpoint/);
  assert.deepEqual(scoped.commits, JSON.parse(JSON.stringify(report.commits)));
});

test("declared weekly losses preserve raw blockers, both periods and exit status and stay out of evaluation", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.test.ts": tests.join("") }],
    ["previous", { readme: "prior" }],
    ["current", { "a.test.ts": tests.slice(1).join("") }],
  ]);
  const { tip, window } = revisionWindow(repo, "HEAD", base);
  const [previous, current] = audit(repo, tip, window).commits;
  assert.ok(previous && current);
  const file = outside(t);
  const decisions = losses(current);
  writeFileSync(file, JSON.stringify(decisions));
  const args = [
    "--repo",
    repo,
    "--after",
    previous.commit,
    "--previous-after",
    base,
    "--review",
    "--fail-on-open",
  ];
  const initial = run(...args, "--json");
  assert.equal(initial.status, 1, initial.stderr);
  const raw = JSON.parse(initial.stdout);
  assert.doesNotThrow(() => sample(raw, proposedTargets()));
  const render = (...flags: string[]) => {
    const r = run(...args, "--review-declarations", file, ...flags);
    assert.equal(r.status, 1, r.stderr);
    return r.stdout;
  };
  const declared = JSON.parse(render("--json"));
  assert.deepEqual(declared.review.ranked, []);
  assert.equal(declared.review.current.open, 2);
  assert.deepEqual(declared.review.previous, raw.review.previous);
  assert.deepEqual(declared.review.current, raw.review.current);
  assert.deepEqual(declared.commits, raw.commits);
  assert.deepEqual(declared.summary, raw.summary);
  assert.deepEqual(declared.endpoints, raw.endpoints);
  assert.equal(declared.review.declarations.applied[0].reason, decisions[0]!.reason);
  assert.equal(declared.review.declarations.applied[0].test, "a");
  assert.throws(() => sample(declared, proposedTargets()), /use-unfiltered-review/);
  const summary = render("--summary");
  assert.equal(JSON.parse(summary).review.declarations.applied, 2);
  assert.doesNotMatch(summary, /Retired endpoint|reviewer-1/);
  const text = render("--all");
  assert.match(text, /2 intentional losses omitted from priorities/);
  assert.match(text, /reviewer-1 · Retired endpoint/);
  assert.match(text, /a\.test\.ts:1 \(parent\)/);
  assert.ok(text.includes(decisions[0]!.edit));
  const html = render("--html");
  assert.doesNotMatch(html, /<script>old\(\)<\/script>/);
  assert.match(html, /Intentional losses/);
  assert.doesNotThrow(() => new Function(html.split("<script>")[1]!.split("</script>")[0]!));
  const data = JSON.parse(html.match(/<script[^>]*id="report"[^>]*>(.*?)<\/script>/s)![1]!);
  assert.deepEqual(data.review, declared.review);
});

test("review declarations require a trusted external file, full IDs, a reviewer and a distinct decision", (t) => {
  const { repo } = reviewRepository(t);
  const file = outside(t);
  const row = declaration("a".repeat(40), "b".repeat(64));
  const wrongMode = run("--repo", repo, "--review-declarations", file);
  assert.equal(wrongMode.status, 2);
  assert.equal(JSON.parse(wrongMode.stderr).error, "declarations-need-review");
  for (const local of [join(repo, "local.json"), join(repo, ".git", "local.json")]) {
    writeFileSync(local, JSON.stringify([row]));
    assert.throws(() => loadReviewDeclarations(repo, local), /review-declarations-must-be-outside/);
  }
  for (const invalid of [
    [row, { ...row, reviewer: "another" }],
    [{ ...row, reason: " " }],
    [{ ...row, reviewer: "" }],
    [{ ...row, commit: row.commit.slice(0, 8) }],
    [{ ...row, edit: "*" }],
    [{ ...row, path: "*.ts" }],
  ]) {
    writeFileSync(file, JSON.stringify(invalid));
    assert.throws(() => loadReviewDeclarations(repo, file), /invalid-review-declarations/);
  }
});
