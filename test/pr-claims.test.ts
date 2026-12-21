import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../src/source.js";
import { reviewRepository } from "./review-priorities.js";

const when = "2027-01-15T08:00:00Z";
const pr = (oid: string, number: number, body: string) => ({
  number,
  title: "Checkout change",
  body,
  mergedAt: when,
  lastEditedAt: null as string | null | undefined,
  author: { login: "user" },
  labels: [],
  mergeCommit: { oid },
});
function cli(repo: string, base: string, prs: unknown[], option = "--github-prs", format = "--json") {
  const file = join(repo, "prs.json");
  const data =
    option === "--github-prs"
      ? prs
      : { repository: "owner/shop", through: "2027-01-16T00:00:00Z", issues: [], pullRequests: prs };
  writeFileSync(file, JSON.stringify(data));
  const r = spawnSync(
    process.execPath,
    ["dist/src/audit-cli.js", "--repo", repo, "--after", base, option, file, ...(format ? [format] : [])],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /PRIVATE-PR-TEXT/);
  return r.stdout;
}
const ids = (repo: string, base: string) =>
  git(repo, ["rev-list", "--reverse", base + "..HEAD"])
    .toString()
    .trim()
    .split("\n");

test("an affirmative claim needs a new enabled registration at the exact merge, never a title match alone", (t) => {
  const path = "cart.test.ts",
    original = "test('receipt', () => expect(cart()).toBe(1));";
  const renamed = original.replace("receipt", "total");
  const added = "test('paid', () => expect(paid()).toBe(true));";
  const { repo, base } = reviewRepository(t, [
    ["base", { [path]: original }],
    ["Title mentions #72 only", { [path]: renamed }],
    ["move", { [path]: null, "moved.test.ts": renamed }],
    ["skip only", { "skip.test.ts": added.replace("test(", "test.skip(") }],
    ["add one while deleting one", { "moved.test.ts": added }],
    ["delete", { "moved.test.ts": null }],
    ["malformed", { "bad.test.ts": "it('broken',(" }],
    ["skipped path", { "ambiguous.test.ts": "\0binary" }],
    ["unchanged tests", { "product.ts": "export const n=7;" }],
    ["dynamic", { "more.test.ts": "test(name,()=> expect(x).toBe(3));" }],
    ["new title", { [path]: original }],
    ["same title twice", { [path]: original + "\n" + original.replace("toBe(1)", "toBe(2)") }],
    ["disabled suite", { "disabled.test.ts": "describe.skip('never',()=>{" + added + "})" }],
    ["focused test", { "only.test.ts": added.replace("test(", "test.only(") }],
  ]);
  const hashes = ids(repo, base);
  const prs = hashes.map((sha, i) =>
    pr(sha, i + 1, "- [x] Added regression tests for cart. PRIVATE-PR-TEXT"),
  );
  prs.push(pr("f".repeat(40), 72, "Added tests."));
  for (const flag of ["--github-prs", "--github-outcomes"]) {
    const report = JSON.parse(cli(repo, base, prs, flag));
    const claims = report.testClaims;
    assert.ok(claims);
    assert.deepEqual(
      claims.items.map((r: { status: string }) => r.status),
      [
        "discrepancy",
        "discrepancy",
        "discrepancy",
        "supported",
        "discrepancy",
        "unknown",
        "unknown",
        "discrepancy",
        "unknown",
        "supported",
        "unknown",
        "discrepancy",
        "discrepancy",
      ],
    );
    assert.deepEqual(
      claims.items.map((r: { commit: string }) => r.commit),
      hashes,
    );
    assert.equal(claims.supported, 2);
    assert.equal(claims.discrepancies, 7);
    assert.equal(claims.unknown, 4);
    assert.equal(claims.items[3].added, 1);
    assert.deepEqual(
      report.commits[7].findings.map((f: { kind: string }) => f.kind),
      ["new-export"],
    );
  }
  assert.match(cli(repo, base, prs, "--github-prs", ""), /PR #1.*discrepancy/i);
  const html = cli(repo, base, prs, "--github-prs", "--html");
  assert.match(html, /Test addition claims/i);
  assert.doesNotThrow(() => new Function(html.split("<script>")[1]!.split("</script>")[0]!));
});

test("ignore templates, commands and quotations and withhold conclusions about post-merge edits", (t) => {
  const ignored = [
    "- [ ] Added tests",
    "> Added tests",
    "    Added tests",
    "Tests were not added",
    "Will add tests later",
    "~~Added tests~~",
    '"Added tests"',
    "<!-- Added tests -->",
    "~~~ts\nAdded tests\n~~~",
    "\x60added tests\x60",
    "<blockquote>Added tests</blockquote>",
    "Example: Added 3 tests.",
    "We added test coverage tooling.",
    "Test suite passed.",
    "[Added tests](https://example.com)",
    "- [ ] I have added tests that prove my fix",
  ];
  const expected = [
    "Added tests",
    "Tests were added",
    "- [x] I have added a unit test",
    "Adds 3 regression tests",
    "Added tests",
    "Added tests",
  ];
  const bodies = [...ignored, ...expected];
  const { repo, base } = reviewRepository(t, [
    ["base", { "a.ts": "export const a=0;" }],
    ...bodies.map((_, i): [string, Record<string, string>] => [
      "change " + i,
      { "a.ts": "export const a=" + (i + 1) + ";" },
    ]),
  ]);
  const records = ids(repo, base).map((oid, i) => pr(oid, i + 1, bodies[i]!));
  records.at(-2)!.lastEditedAt = "2027-01-15T08:00:01Z";
  records.at(-1)!.lastEditedAt = undefined;
  records[ignored.length]!.title = "Add tests for checkout";
  records[ignored.length]!.body = "";
  const claims = JSON.parse(cli(repo, base, records)).testClaims;
  assert.deepEqual(
    claims.items.map((x: { pr: number }) => x.pr),
    expected.map((_, i) => i + 1 + ignored.length),
  );
  assert.equal(claims.discrepancies, 4);
  assert.equal(claims.unknown, 2);
  assert.match(claims.items.at(-2).reason, /edited after/i);
});
