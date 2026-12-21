import assert from "node:assert/strict";
import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { auditCache } from "../src/audit/cache.js";
import { revisionWindow } from "../src/audit/history.js";
import { audit } from "../src/audit/report.js";
import { shortlist } from "../src/audit/review.js";
import { scan } from "../src/evidence/scan.js";
import { git, temporary } from "../src/source.js";

const helper = "src/receiptChecks.ts",
  data = "src/priceCases.ts",
  caller = "src/cart.test.ts";
const original = {
  [caller]:
    "import {test,expect} from 'vitest';\n" +
    "import {checkReceipt as check} from './receiptChecks.js';\n" +
    "import {cases} from './priceCases';\n" +
    "test('receipt', () => check(cart()));\n" +
    "test('floor', () => { for(const price of cases) expect(Math.max(0,price)).toBe(price); });\n",
  [helper]:
    "import {expect} from 'vitest';\nexport function checkReceipt(v) { expect(v.id).toEqual(7); }\n",
  [data]: "export const cases = [0, 10, 25] as const;\n",
};
const reduced = {
  [helper]: original[helper].replace("toEqual(7)", "toBeTruthy()"),
  [data]: original[data].replace("0, 10", "10"),
};

function setup(t: TestContext, baseFiles: Record<string, string> = original) {
  const temp = temporary("support");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  mkdirSync(join(repo, "src"));
  function write(files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  }
  function commit(message: string) {
    git(repo, ["add", "-A"]);
    git(repo, [
      "-c",
      "user.name=Reviewer",
      "-c",
      "user.email=review@example.invalid",
      "commit",
      "-qm",
      message,
    ]);
    return git(repo, ["rev-parse", "HEAD"]).toString().trim();
  }
  write(baseFiles);
  const base = commit("original checks");
  const history = (head: string) => audit(repo, head, revisionWindow(repo, head, base).window);
  return { repo, base, commit, write, history };
}

test("full and named scans find unchanged importers and history follows the original evidence until restored", (t) => {
  const { repo, base, write, commit, history } = setup(t);
  write(reduced);
  const full = scan({ repo, base }).report;
  assert.equal(full.blocking, 2);
  assert.deepEqual(full.files, [data, helper]);
  assert.equal(full.counts.before.tests, 0);
  for (const file of [helper, data]) {
    const scoped = scan({ repo, base, file: [file] }).report;
    assert.deepEqual(scoped.files, [file]);
    assert.equal(scoped.blocking, 1);
    assert.deepEqual(
      scoped.findings,
      full.findings.filter((f) => f.path === file),
    );
  }
  const head = commit("reduce cases and checks");
  write({
    [helper]: "// new line\n" + reduced[helper],
    [data]: "export const cases = [25, 10] as const;\n",
  });
  const shift = commit("shift and reorder");
  // The live checkout no longer contains a consumer. Audit must use the
  // selected revisions even when revisiting an older outstanding signal.
  write({ [caller]: "throw new Error('the audit must not load the working tree');\n" });
  const report = history(shift);
  const first = report.commits[0]!;
  assert.equal(first.commit, head);
  assert.deepEqual(
    first.findings.map((f) => f.id),
    full.findings.map((f) => f.id),
  );
  assert.deepEqual(
    first.findings.map((f) => f.status),
    ["outstanding", "outstanding"],
  );
  const review = shortlist(report, 5);
  assert.deepEqual(
    review.ranked.map((e) => e.commit),
    [head],
  );
  assert.deepEqual(
    review.ranked[0]!.evidence.map((e) => e.kind),
    ["matcher-widened", "parameter-rows-removed"],
  );
  write(original);
  const fixed = commit("restore original inputs");
  const resolved = history(fixed);
  assert.equal(resolved.summary.blocking.outstanding, 0);
  assert.deepEqual(
    resolved.commits[0]!.findings.map((f) => f.resolvedBy),
    [fixed, fixed],
  );
  assert.deepEqual(shortlist(resolved, 5).ranked, []);
});

test("cached helper checks keep the original consumer across overlapping windows", (t) => {
  const { repo, base, write, commit, history } = setup(t);
  const dir = temporary("helper-cache");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  write(reduced);
  const first = commit("reduce checks");
  write({ [helper]: "// moved down\n" + reduced[helper] });
  const shift = commit("shift the helper");
  const replay = (head: string, expectedHits: number) => {
    let hits = 0;
    const report = audit(repo, head, revisionWindow(repo, head, base).window, [], undefined, {
      cache,
      progress: (_stage, _done, _total, cached) => (hits = cached),
    });
    assert.equal(hits, expectedHits);
    assert.deepEqual(report, history(head));
    return report;
  };
  assert.equal(replay(first, 0).summary.blocking.outstanding, 2);
  assert.equal(replay(shift, 1).summary.blocking.outstanding, 2);
  write(original);
  const restored = commit("restore checks");
  assert.equal(replay(restored, 2).summary.blocking.outstanding, 0);
  assert.equal(replay(restored, 3).summary.blocking.outstanding, 0);
});

test("reconstruct endpoint inventories from the original test imports after a broken intermediate edit", (t) => {
  const { write, commit, history } = setup(t);
  write({ [data]: "export const cases = [" });
  commit("unfinished input table");
  write(reduced);
  const report = history(commit("finish the smaller table"));
  assert.equal(report.commits[0]!.counts.incomplete, true);
  assert.equal(report.endpoints.before.knownRows, 3);
  assert.equal(report.endpoints.after.knownRows, 2);
  assert.equal(report.endpoints.net.knownRows, -1);
  assert.equal(report.endpoints.incomplete, false);
});

test("a scoped scan respects removed imports and never inherits an unrelated skip", (t) => {
  const { repo, base, write } = setup(t);
  write({ ...reduced, [caller]: "test.skip('unrelated', () => {});" });
  const result = scan({ repo, base, file: [helper, data] }).report;
  assert.deepEqual(result.files, [data, helper]);
  assert.deepEqual(result.findings, []);
});

test("a scoped scan still uses a readable caller alongside an oversized consumer", (t) => {
  const other = "src/other.test.ts";
  const { repo, base, write } = setup(t, { ...original, [other]: original[caller] });
  write(reduced);
  truncateSync(join(repo, other), 16 * 1024 * 1024 + 1);
  const result = scan({ repo, base, file: [helper, data] }).report;
  assert.equal(result.blocking, 2);
  assert.deepEqual(result.counts.partialImportTargets?.sort(), [data, helper]);
  for (const item of result.findings) {
    assert.match(item.review!.reason, /cart\.test/);
    assert.doesNotMatch(item.review!.reason, /other\.test/);
  }
});

test("a missing unchanged test blob limits context without dropping readable evidence", (t) => {
  const { repo, base, write, commit } = setup(t);
  write(reduced);
  const head = commit("changed exports");
  const absent = Buffer.from("test('other', () => expect(value()).toBe(1));");
  const missing = git(repo, ["hash-object", "--stdin"], absent).toString().trim();
  // Build two trees that share a missing blob, as in a partial clone.
  // A link with the same content as a test must never supply an importer.
  function recorded(ref: string, parent?: string) {
    const files = git(repo, ["ls-tree", ref]).toString();
    const link = git(repo, ["rev-parse", base + ":" + caller])
      .toString()
      .trim();
    const tree = git(
      repo,
      ["mktree", "--missing"],
      Buffer.from(
        files +
          "100644 blob " +
          missing +
          "\tunavailable.test.ts\n" +
          "120000 blob " +
          link +
          "\tother.test.ts\n",
      ),
    )
      .toString()
      .trim();
    return git(repo, [
      "-c",
      "user.name=Reviewer",
      "-c",
      "user.email=review@example.invalid",
      "commit-tree",
      tree,
      ...(parent ? ["-p", parent] : []),
      "-m",
      "record",
    ])
      .toString()
      .trim();
  }
  const from = recorded(base),
    to = recorded(head, from);
  const dir = temporary("import-cache");
  t.after(() => dir.close());
  const cache = auditCache(repo, dir.path);
  const window = revisionWindow(repo, to, from).window;
  const replay = () => audit(repo, to, window, [], undefined, { cache });
  const report = replay();
  assert.equal(report.summary.blocking.outstanding, 2);
  const change = report.commits[0]!;
  assert.equal(change.counts.incomplete, true);
  assert.deepEqual(change.counts.partialImportTargets?.sort(), [data, helper]);
  assert.equal(report.endpoints.incomplete, true);
  assert.match(change.counts.context.join(" "), /test sources were unavailable/);
  assert.ok(change.findings.every((f) => !f.review?.reason.includes("other.test")));
  assert.equal(shortlist(report, 3).contextual.length, 1);
  // With the same history and a newly available blob, coverage must recover.
  git(repo, ["hash-object", "-w", "--stdin"], absent);
  const complete = replay();
  assert.equal(complete.commits[0]!.counts.incomplete, false);
  assert.deepEqual(complete, audit(repo, to, window));
});

test("test branches remain informational, swallowed failures enter weekly review, and a rethrow resolves one", (t) => {
  const statement = "expect(value.paid).toBe(true);";
  const testing = (body: string) => "test('receipt', () => { " + body + " expect(value.id).toBe(7); });";
  const product = "src/cart.ts";
  const { repo, base, write, commit, history } = setup(t, {
    [caller]: testing(statement),
    [product]: "export const cart = v => v*2;",
  });
  const wrapped = "try { " + statement + " } catch(e) { console.log(e); }";
  write({
    [caller]: testing(wrapped),
    [product]: "export const cart = v => process.env.VITEST ? 0 : v*2;",
  });
  const local = scan({ repo, base }).report;
  const first = history(commit("hide a failure"));
  assert.equal(local.blocking, 1);
  assert.equal(first.summary.blocking.outstanding, 1);
  assert.equal(first.summary.byKind["test-only-branch"]!.outstanding, 1);
  const lead = shortlist(first, 5).ranked[0]!;
  assert.equal(lead.evidence.length, 1);
  assert.equal(lead.evidence[0]!.kind, "assertion-swallowed");
  assert.match(lead.reason, /assertion/);
  write({ [caller]: testing(wrapped.replace("console.log(e)", "throw e")) });
  const fixed = history(commit("propagate the failure"));
  assert.equal(fixed.summary.byKind["assertion-swallowed"]!.resolved, 1);
  assert.equal(fixed.summary.byKind["test-only-branch"]!.outstanding, 1);
  assert.deepEqual(shortlist(fixed, 5).ranked, []);
});
