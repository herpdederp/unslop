import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { htmlReport } from "../src/audit/html.js";
import { summaryReport } from "../src/audit/summary.js";
import { reviewText, shortlist, weeklyReview, reviewScope } from "../src/audit/review.js";
import { reviewHistory, reviewRepository } from "./review-priorities.js";
import type { AuditReport } from "../src/audit/report.js";
import { checkEvidence } from "../src/evidence/check.js";
import { git, temporary } from "../src/source.js";

function reviewCli(repo: string, ...options: string[]) {
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const run = spawnSync(process.execPath, [cli, "--repo", repo, "--review", "--json", ...options], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr);
  const report: AuditReport = JSON.parse(run.stdout);
  assert.ok(report.review);
  return { ...report, review: report.review };
}

test("a duplicate ID check cannot hide the lost payment assertion in an ambiguous replacement", (t) => {
  const file = "src/cart.test.ts";
  const tests = (last: string) =>
    "import {test,expect} from 'vitest';\nimport {cart} from './cart';\ntest('checks id', () => expect(cart().id).toBe(7));\n" +
    last +
    "\n";
  const { repo, base } = reviewRepository(t, [
    ["start", { [file]: tests("test('checks payment', () => expect(cart().paid).toBe(true));") }],
    ["replace", { [file]: tests("test('also checks id', () => expect(cart().id).toBe(7));") }],
  ]);
  const report = reviewCli(repo, "--after", base);
  const row = report.review.contextual[0]!;
  assert.equal(row.evidence.length, 1);
  const group = row.evidence[0]!;
  assert.equal(group.confidence, "contextual");
  assert.equal(group.findings.length, 2);
  assert.deepEqual(
    group.assertions?.map((a) => [a.subject, a.confidence, a.line]),
    [["paid", "direct", 4]],
  );
  assert.equal(row.score, group.points);
  assert.equal(row.assertionLoss, 0);
  assert.match(reviewText(report.review).join("\n"), /assertion-removed · direct · paid/);
  assert.match(htmlReport(report), /e\.assertions/);
});

test("a pinned duration ends at the chosen commit and explicit time bounds win", (t) => {
  const { repo } = reviewRepository(t);
  const head = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const end = 1_800_000_004 * 1000;
  for (const args of [[], ["--since", "7d"]]) {
    const report = reviewCli(repo, "--head", head, ...args);
    assert.equal(report.head, head);
    assert.equal(Date.parse(report.to), end);
    assert.equal(Date.parse(report.from), end - 7 * 86_400_000);
    assert.equal(report.review.previous?.to, new Date(Date.parse(report.from) - 1000).toISOString());
    assert.equal(report.commits.at(-1)?.commit, head);
  }
  const until = new Date(end - 1000).toISOString();
  const bounded = reviewCli(repo, "--head", head, "--since", "1d", "--to", until);
  assert.equal(bounded.to, until);
  assert.equal(bounded.commits.at(-1)?.subject, "partial");
});

test("same-package source edits take priority and external cleanup rules only change the order", (t) => {
  const testCase = "it('shipping', () => { expect(fee()).toBe(3); expect(total()).toBe(9); });";
  const widened = testCase.replace("toBe(3)", "toBeDefined()");
  const testFile = (name: string) => "packages/store/" + name + ".test.ts";
  const source = "packages/store/src/fee.ts";
  const { repo, base } = reviewRepository(t, [
    [
      "start",
      Object.fromEntries(["fee", "other", "old", "ui", "style"].map((n) => [testFile(n), testCase])),
    ],
    [
      "fix fee",
      {
        [testFile("fee")]: testCase.replace("expect(fee()).toBe(3);", ""),
        [source]: "export function fee(){return 4;}",
      },
    ],
    ["another package", { [testFile("other")]: widened, "packages/news/feed.ts": "load();" }],
    [
      "test only",
      {
        [testFile("old")]: widened,
        "packages/store/tests/setup.ts": "load();",
        "packages/store/tool.config.ts": "run();",
        "packages/store/src/cart.testing.ts": "load();",
        "packages/store/src/cart.mock.ts": "load();",
        "packages/store/src/cart.d.ts": "declare const id: string;",
      },
    ],
    ["Adopt test standards (UI)", { [testFile("ui")]: widened, "packages/store/ui.ts": "draw();" }],
    ["remove brittle checks", { [testFile("style")]: widened, "packages/store/style.ts": "paint();" }],
  ]);
  const dir = temporary("review-policy");
  t.after(() => dir.close());
  const profile = join(dir.path, "profile.json"),
    prs = join(dir.path, "labels.json");
  const head = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  writeFileSync(
    profile,
    JSON.stringify({
      version: 1,
      protect: [],
      policyCleanup: {
        subjects: ["adopt * standards (*)"],
        labels: ["Test Cleanup"],
      },
    }),
  );
  writeFileSync(
    prs,
    JSON.stringify([
      {
        number: 8,
        mergedAt: "2026-04-01T00:00:00Z",
        mergeCommit: { oid: head },
        author: null,
        labels: [{ name: "test cleanup" }, { name: "private label" }],
      },
    ]),
  );
  const args = ["--after", base, "--github-prs", prs];
  const normal = reviewCli(repo, ...args);
  assert.deepEqual(
    normal.review.ranked.map((r) => r.subject),
    ["remove brittle checks", "Adopt test standards (UI)", "fix fee", "test only", "another package"],
  );
  const policy = reviewCli(repo, ...args, "--profile", profile);
  assert.deepEqual(
    policy.review.ranked.map((r) => r.subject),
    ["fix fee", "test only", "another package", "remove brittle checks", "Adopt test standards (UI)"],
  );
  assert.deepEqual(policy.summary, normal.summary);
  assert.deepEqual(policy.review.eligible, normal.review.eligible);
  assert.notEqual(policy.profileDigest, normal.profileDigest);
  assert.ok(!JSON.stringify(policy).includes("private label"));
  const lines = reviewText(policy.review).join("\n");
  assert.match(lines, /production.*packages\/store/i);
  assert.match(lines, /policy cleanup.*label/i);
  assert.match(lines, /policy cleanup.*subject/i);
  const filtered = reviewCli(repo, ...args, "--profile", profile, "--exclude-path", source);
  assert.deepEqual(filtered.commits, policy.commits);
  assert.equal(filtered.review.ranked[0]?.subject, "test only");
  const first = reviewCli(repo, ...args, "--profile", profile, "--top", "1");
  assert.equal(first.review.ranked[0]?.subject, "fix fee");
  assert.equal(first.review.eligible.length, 5);
});

test("top bounds contextual text, retaining every commit for HTML and JSON", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["base", { "one.test.ts": "it('a',()=>check())", "two.test.ts": "it('b',()=>check())" }],
    ["first loss", { "one.test.ts": null, "one.bin": "a\0b" }],
    ["last loss", { "two.test.ts": null, "two.bin": "a\0b" }],
  ]);
  const report = reviewCli(repo, "--after", base, "--top", "1");
  assert.equal(report.review.contextual.length, 2);
  const text = reviewText(report.review).join("\n");
  assert.match(text, /last loss/);
  assert.doesNotMatch(text, /first loss/);
  assert.match(text, /1 of 2/);
  assert.match(htmlReport(report), /first loss/);
});

test("history ranks unreachable assertions and replaced product calls without a loss in written checks", (t) => {
  const header = "import {test,expect,vi} from 'vitest'; import {price} from './price';\n";
  const cap = "test('cap',()=>expect(price(175)).toBe(100));";
  const low = "test('low',()=>{expect(price(50)).toBe(50)});";
  const { commits, review } = reviewHistory(t, [
    [
      "base",
      {
        "price.ts": "export const price=(n:number)=>Math.min(n,100);",
        "price.test.ts": header + cap,
        "low.test.ts": header + low,
      },
    ],
    ["dead", { "low.test.ts": header + low.replace("expect(", "return; expect(") }],
    [
      "mock",
      {
        "price.ts": "export const price=(n:number)=>n;",
        "price.test.ts": header + "vi.mock('./price',()=>({price:()=>100}));\n" + cap,
      },
    ],
  ])();
  assert.deepEqual(
    commits.map((c) => c.counts.net.assertions),
    [0, 0],
  );
  for (const kind of ["assertion-unreachable", "mock-on-changed-module"]) {
    assert.ok(
      review.ranked.some((r) => r.score === 90 && r.evidence.some((e) => e.kind === kind)),
      kind,
    );
  }
});

test("a balanced split stays out of the shortlist while real losses survive unrelated growth", (t) => {
  const report = reviewHistory(t)();
  const { commits, review } = report;
  const [loss, split, partial, growth, swap] = commits;
  assert.ok(loss && split && partial && growth && swap);
  assert.deepEqual(
    commits.map((c) => c.counts.net.tests),
    [-1, 0, -1, 1, 0],
  );
  assert.equal(split.counts.net.assertions, 0);
  assert.ok(!review.ranked.some((r) => r.commit === split.commit));
  assert.ok(review.ranked.some((r) => r.commit === loss.commit));
  assert.ok(partial.counts.incomplete);
  assert.ok(review.contextual.some((r) => r.commit === partial.commit));

  for (const [change, kind] of [
    [swap, "disabled-test"],
    [growth, "matcher-widened"],
  ] as const) {
    assert.ok(review.ranked.some((r) => r.commit === change.commit && r.evidence[0]?.kind === kind));
  }
  assert.ok(
    swap.findings.some(
      (f) => f.kind === "test-deletion" && f.output === "discount" && f.status === "outstanding",
    ),
  );

  // A possible migration in one file must not hide an independent new guard.
  swap.counts.files.find((f) => f.path === "swap.test.ts")!.context.push("Possible migration");
  const guarded = shortlist(report, 1).ranked[0]!;
  assert.equal(guarded.commit, swap.commit);
  assert.equal(guarded.score, 100);
  const lossGroup = guarded.evidence.find((e) => e.kind === "test-deletion");
  assert.equal(lossGroup?.confidence, "contextual");
  assert.equal(lossGroup?.findings.length, 2);
});

test("Review first marks a real loss of half a file and excludes a split with equivalent setup", (t) => {
  const { commits } = reviewHistory(t)();
  const [loss, split] = commits;
  assert.deepEqual(loss?.counts.concentrated, ["fee.test.ts"]);
  assert.deepEqual(split?.counts.concentrated, []);
});

test("net-loss-only filters complete commit totals before limiting rankings and preserves the audit", (t) => {
  const run = reviewHistory(t);
  const normal = run("--top", "2");
  assert.deepEqual(
    normal.review.ranked.map((r) => r.subject),
    ["swap", "growth"],
  );

  const filtered = run("--top", "2", "--net-loss-only");
  assert.deepEqual(
    filtered.review.ranked.map((r) => r.subject),
    ["loss"],
  );
  assert.deepEqual(filtered.commits, normal.commits);
  assert.deepEqual(filtered.summary, normal.summary);
  assert.deepEqual(filtered.endpoints, normal.endpoints);
  assert.deepEqual(filtered.review.eligible, normal.review.eligible);
  assert.deepEqual(filtered.review.contextual, normal.review.contextual);
  assert.deepEqual(filtered.review.current, normal.review.current);
  assert.deepEqual(filtered.review.previous, normal.review.previous);
  assert.equal(normal.review.netLossOnly, undefined);
  assert.equal(filtered.review.netLossOnly, true);
  const notice = filtered.review.filterNotice;
  assert.ok(notice && /weakened assertions/.test(notice));
  assert.ok(reviewText(filtered.review).includes(notice));
  const html = htmlReport(filtered);
  const embedded = JSON.parse(html.match(/<script[^>]*id="report"[^>]*>(.*?)<\/script>/s)![1]!);
  assert.deepEqual(embedded.review, filtered.review);
  const script = html.split("<script>")[1]!.split("</script>")[0]!;
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /w\.filterNotice/);
});

test("net-loss-only requires a review", () => {
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "--net-loss-only"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stderr).error, "net-loss-only-needs-review");
});

test("capped scores favor net assertion loss then independent matcher groups and finally landing order", (t) => {
  const report = reviewHistory(t)();
  function landing(id: string, widened: number, lost = 0) {
    const tests = Array.from(
      { length: widened + lost },
      (_, i) => 'it("check ' + i + '",()=>expect(value(' + i + ")).toBe(3));",
    );
    const { counts, findings } = checkEvidence([
      {
        path: "value.test.ts",
        before: tests.join("\n"),
        after: tests.slice(0, widened).join("\n").replaceAll("toBe(3)", "toBeDefined()"),
      },
    ]);
    return {
      ...report.commits[0]!,
      commit: id.repeat(40),
      subject: id,
      counts,
      findings: findings.map((f) => ({ ...f, status: "outstanding" as const })),
    };
  }
  const small = landing("a", 10),
    large = landing("b", 20),
    lost = landing("c", 10, 6),
    tie = landing("d", 10);
  for (const commits of [
    [lost, large, small, tie],
    [tie, small, large, lost],
  ]) {
    const result = shortlist({ ...report, commits }, 4);
    assert.deepEqual(
      result.ranked.map((r) => r.score),
      [99, 99, 99, 99],
    );
    assert.deepEqual(
      result.ranked.map((r) => r.subject),
      ["c", "b", ...(commits[0] === lost ? ["d", "a"] : ["a", "d"])],
    );
    const lead = result.ranked[0]!;
    assert.equal(lead.assertionLoss, 6);
    assert.equal(lead.widened, 10);
    assert.equal(lead.evidence[0]?.kind, "matcher-widened");
    assert.equal(lead.evidence.length, 16);
    const text = reviewText({ ...report.review, ...result }).join("\n");
    assert.match(text, /\(parent\) /);
    assert.match(text, /3 more loss groups/);
    assert.equal(text.match(/ · test-deletion · /g)?.length, 3);
    assert.ok(text.indexOf("matcher-widened") < text.indexOf("test-deletion"));
  }
});

test("ranking counts unique matcher subjects and never promotes contextual or already resolved loss", (t) => {
  const report = reviewHistory(t)();
  const before =
    'it("one",()=>{expect(left()).toBe(3);expect(right()).toBe(4);expect(left()).toBe(3)});it("gone",()=>expect(extra()).toBe(3));';
  const after =
    'it("one",()=>{expect(left()).toBeDefined();expect(right()).toBeDefined();expect(left()).toBeDefined()});';
  const { counts, findings } = checkEvidence([{ path: "values.test.ts", before, after }]);
  const commit = {
    ...report.commits[0]!,
    counts,
    findings: findings.map((f) => ({ ...f, status: "outstanding" as const })),
  };
  const rank = () => shortlist({ ...report, commits: [commit] }, 1).ranked[0]!;
  assert.equal(rank().widened, 2);
  assert.equal(rank().assertionLoss, 1);
  const lost = commit.findings.find((f) => f.kind === "assertion-removed")!;
  lost.review = { confidence: "contextual", reason: "Possible replacement" };
  assert.equal(rank().assertionLoss, 0);
  lost.review = undefined;
  const resolved = {
    ...commit,
    findings: commit.findings.map((f) => (f === lost ? { ...f, status: "resolved" as const } : f)),
  };
  assert.equal(shortlist({ ...report, commits: [resolved] }, 1).ranked[0]!.assertionLoss, 0);
});

test("review exclusions apply to both periods without changing audit evidence or fail-on-open", (t) => {
  const { repo, base } = reviewRepository(t);
  const sha = (rev: string) => git(repo, ["rev-parse", rev]).toString().trim();
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  function run(...options: string[]) {
    const args = [
      cli,
      "--repo",
      repo,
      "--after",
      sha("HEAD~3"),
      "--previous-after",
      base,
      "--review",
      "--json",
      "--fail-on-open",
      ...options,
    ];
    const result = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 1, result.stderr);
    const report: AuditReport = JSON.parse(result.stdout);
    assert.ok(report.review);
    return { ...report, review: report.review };
  }
  const normal = run();
  const filtered = run(
    "--exclude-commit",
    sha("HEAD~2"),
    "--exclude-commit",
    sha("HEAD~3"),
    "--exclude-path",
    "fee.*",
    "--exclude-path",
    "gate.*",
  );
  assert.deepEqual(normal.commits, filtered.commits);
  assert.deepEqual(normal.endpoints, filtered.endpoints);
  assert.deepEqual(normal.summary, filtered.summary);
  const { previous, current, ranked, contextual, exclusions } = filtered.review;
  assert.equal(previous?.commits, 0);
  assert.equal(previous?.excludedCommits, 2);
  assert.equal(previous?.tests, 0);
  assert.equal(previous?.assertions, 0);
  assert.equal(current.commits, 2);
  assert.equal(current.excludedCommits, 1);
  assert.equal(current.excludedPaths, 3);
  assert.equal(current.partial, false);
  assert.equal(current.disabled, 0);
  assert.equal(current.tests, 1);
  assert.equal(current.assertions, 1);
  assert.equal(current.widened, 1);
  assert.ok(![...ranked, ...contextual].flatMap((r) => r.evidence).some((e) => e.path === "gate.test.ts"));
  assert.ok(exclusions && reviewText(filtered.review).includes(exclusions.notice));
  const html = htmlReport(filtered);
  assert.match(html, /w\.exclusions/);
  assert.doesNotThrow(() => new Function(html.split("<script>")[1]!.split("</script>")[0]!));
  const empty = run("--exclude-path", "**");
  assert.equal(empty.review.eligible.length, 0);
  assert.equal(empty.review.current.commits, 0);
  assert.equal(empty.review.current.open, 0);
  assert.ok(empty.summary.blocking.outstanding > 0);
});

test("unmatched exclusions preserve the endpoint comparison even across a timestamp gap", (t) => {
  const report = reviewHistory(t)();
  report.endpoints.gaps = true;
  report.endpoints.incomplete = true;
  report.endpoints.net.tests = 13;
  const scope = reviewScope(["0".repeat(40)]);
  const { current } = weeklyReview(report, ".", { from: 0, to: 1 }, { top: 10, scope }, () => {
    throw Error("unexpected prior period");
  });
  assert.equal(current.excludedCommits, 0);
  assert.equal(current.tests, 13);
  assert.ok(current.gaps && current.partial);
});

test("invalid and out-of-context exclusions are rejected", () => {
  const cli = fileURLToPath(new URL("../src/audit-cli.js", import.meta.url));
  for (const args of [
    ["--exclude-path", "**"],
    ["--exclude-commit", "a".repeat(40)],
    ["--review", "--exclude-commit", "main"],
    ["--review", "--exclude-path", "../unsafe"],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 2, result.stderr);
    if (!args.includes("--review")) assert.equal(JSON.parse(result.stderr).error, "exclusions-need-review");
  }
});

test("mixed entries score only test evidence while safeguard-only entries have their own list", (t) => {
  const { repo, base } = reviewRepository(t, [
    ["start", { "a.test.ts": "it('a',()=>expect(value).toBe(1))" }],
    ["mixed", { "a.test.ts": "it('a',()=>expect(value).toBeDefined())", "a.ts": "// @ts-ignore\nrun()" }],
    ["policy", { "b.ts": "// @ts-ignore\nrun()" }],
  ]);
  const report = reviewCli(repo, "--after", base, "--top", "1");
  const { review } = report;
  assert.equal(summaryReport(report).review?.safeguards, 1);
  assert.deepEqual(
    review.safeguards.map((e) => e.subject),
    ["policy"],
  );
  assert.equal(review.ranked[0]?.score, 90);
  assert.equal(review.ranked[0]?.evidence.length, 2);
  assert.equal(review.ranked[0]?.evidence[0]?.kind, "matcher-widened");
  assert.equal(review.eligible.length, 2);
});
