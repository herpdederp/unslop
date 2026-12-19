import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { auditWindow, history } from "../src/audit/history.js";
import { htmlReport } from "../src/audit/html.js";
import { audit } from "../src/audit/report.js";
import { git, temporary } from "../src/source.js";

const at = (time: string) => Date.parse(time) / 1000;
const start = at("2026-07-01T00:00:00Z");
const path = "src/price.test.ts";
const original = "it('price',()=>{expect(amount).toBe(10);expect(total).toBe(20);});\n";
const lost = original.replace("expect(amount).toBe(10);", "");
const off = lost.replace("it(", "it.skip(");
const unblocked = "const extra = 1;\n" + lost;
const restore = "const extra = 1;\n" + original;

type Files = Record<string, string | null | { link: string }>;
function repository(t: TestContext, sequence?: Files[]) {
  const temp = temporary("audit");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (text: string) => "data " + Buffer.byteLength(text) + "\n" + text + "\n";
  function commit(
    mark: number,
    time: number,
    title: string,
    files: Files,
    parent?: number,
    merge?: number,
    branch = "main",
  ) {
    let record =
      "commit refs/heads/" +
      branch +
      "\nmark :" +
      mark +
      "\n" +
      "author Editor " +
      mark +
      " <person@example.invalid> " +
      (time - 80000) +
      " +0000\n" +
      "committer Integration <bot@example.invalid> " +
      time +
      " +0000\n" +
      data(title);
    if (parent) record += "from :" + parent + "\n";
    if (merge) record += "merge :" + merge + "\n";
    for (const [name, text] of Object.entries(files)) {
      if (text === null) record += "D " + name + "\n";
      else if (typeof text === "string") record += "M 100644 inline " + name + "\n" + data(text);
      else record += "M 120000 inline " + name + "\n" + data(text.link);
    }
    return record + "\n";
  }
  // An isolated synthetic DAG. The side-branch commit is visible only in the merge.
  const commands = sequence?.map((files, i) => commit(i + 1, start + i, "change " + i, files, i)) ?? [
    commit(1, start - 1, "base", { [path]: original, "lib.js": "run();" }),
    commit(2, start, "missing price check", { [path]: lost }, 1),
    commit(
      3,
      start + 5,
      "not a separate landing",
      { "lib.js": "// oxlint-disable-next-line\nrun();" },
      2,
      undefined,
      "topic",
    ),
    commit(4, start + 10, "disable", { [path]: off }, 2),
    commit(5, start + 20, "land side change", { "lib.js": "// oxlint-disable-next-line\nrun();" }, 4, 3),
    commit(6, start + 25, "empty", {}, 5),
    commit(7, start + 30, "enable and shift", { [path]: unblocked }, 6),
    commit(8, start + 40, "restore </script><script>bad()</script>", { [path]: restore }, 7),
    commit(
      9,
      start + 45,
      "lose again",
      {
        [path]: restore.replace("expect(total).toBe(20);", ""),
        "space name.ts": "export const x=3;",
        "raw.bin": "A\0B",
      },
      8,
    ),
    commit(10, start + 86400, "later", { "lib.js": "run();" }, 9),
  ];
  git(repo, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  writeFileSync(join(repo, "dirty.test.ts"), "it.only('dirty',()=>expect(true).toBe(true))");
  return repo;
}
test("audit parses UTC days, offsets and exact rolling windows, rejecting invalid and ambiguous inputs", () => {
  assert.deepEqual(auditWindow({ to: "2026-07-03T00:00:00Z" }), { from: start, to: start + 172800 });
  assert.equal(auditWindow({ since: "48h", to: "2026-07-03T02:00:00+02:00" }).from, start);
  assert.equal(auditWindow({ since: "1w" }, (start + 604800) * 1000).from, start);
  assert.deepEqual(auditWindow({ from: "2026-07-01", to: "2026-07-01" }), {
    from: start,
    to: start + 86399,
  });
  for (const bad of [
    { from: "yesterday" },
    { since: "-1d" },
    { since: "0d" },
    { since: "2m" },
    { from: "2026-02-30" },
    { to: "2026-07-01T00:00:00" },
    { from: "2026-07-02", to: "2026-07-01" },
    { since: "1d", from: "2026-07-01" },
  ])
    assert.throws(() => auditWindow(bad));
});
test("audit follows first-parent landings, attributes the author and tracks restoration rather than any touch", (t) => {
  const repo = repository(t);
  const window = auditWindow({ from: "2026-07-01", to: "2026-07-01" });
  const { commits, summary } = audit(repo, "HEAD", window);
  assert.equal(summary.commits, 7);
  assert.equal(summary.skipped, 1);
  assert.equal(commits[0]?.author, "Editor 2");
  assert.equal(commits[0]?.committedAt, "2026-07-01T00:00:00.000Z");
  assert.equal(commits[2]?.parent, commits[1]?.commit);
  assert.equal(commits[2]?.subject, "land side change");
  assert.equal(commits[2]?.findings[0]?.kind, "suppression");
  assert.equal(commits[2]?.findings[0]?.status, "outstanding");
  assert.equal(commits[3]?.paths, 0);
  const removal = commits[0]!.findings[0]!;
  assert.equal(removal.kind, "assertion-removed");
  assert.equal(removal.resolvedBy, commits[5]!.commit);
  assert.equal(commits[1]!.findings[0]!.resolvedBy, commits[4]!.commit);
  assert.equal(summary.byKind["assertion-removed"]?.outstanding, 1);
  assert.equal(summary.blocking.resolved, 2);
  assert.equal(summary.blocking.outstanding, 2);
  assert.ok(!JSON.stringify(commits).includes("dirty.test"));
  assert.ok(!JSON.stringify(commits).includes("example.invalid"));
  assert.equal(audit(repo, "HEAD", { from: start, to: start + 30 }).summary.blocking.resolved, 1);
  assert.equal(audit(repo, "HEAD", { from: start, to: start + 86400 }).summary.blocking.resolved, 3);
  assert.equal(audit(repo, commits[1]!.commit, window).summary.commits, 2);
  assert.equal(audit(repo, "HEAD", { from: start - 2, to: start - 1 }).commits[0]?.parent, null);
  assert.equal(audit(repo, "HEAD", { from: start + 90000, to: start + 90001 }).summary.commits, 0);
  assert.throws(() => history(repo, "--all", window));
  assert.throws(() => history(repo, "does-not-exist", window));
  const html = htmlReport(audit(repo, "HEAD", window));
  assert.ok(!html.includes("</script><script>bad()"));
  assert.ok(html.includes("Open blockers"));
});

test("endpoint counts use actual trees, never summed removals or a later pinned head", (t) => {
  const repo = repository(t, [
    { [path]: original },
    { [path]: lost },
    { [path]: original },
    { [path]: lost },
  ]);
  const restored = audit(repo, "HEAD", { from: start + 1, to: start + 2 });
  assert.equal(restored.summary.byKind["assertion-removed"]?.introduced, 1);
  assert.equal(restored.commits[0]?.counts.net.assertions, -1);
  assert.equal(restored.commits[1]?.counts.net.assertions, 1);
  assert.equal(restored.endpoints.net.assertions, 0);
  assert.equal(restored.endpoints.head, restored.commits[1]?.commit);
  assert.equal(restored.endpoints.base, restored.commits[0]?.parent);
  assert.deepEqual(restored.endpoints.files, []);
  const removed = audit(repo, "HEAD", { from: start + 1, to: start + 3 });
  assert.equal(removed.endpoints.net.assertions, -1);
  assert.equal(removed.endpoints.before.assertions, 2);
  assert.equal(removed.endpoints.after.assertions, 1);
  assert.equal(removed.summary.byKind["assertion-removed"]?.introduced, 2);
  assert.equal(removed.commits[0]?.findings[0]?.review?.subject, "amount");
  const full = audit(repo, "HEAD", { from: start, to: start + 3 });
  assert.equal(full.endpoints.before.tests, 0);
  assert.equal(full.endpoints.after.tests, 1);
  assert.equal(full.endpoints.net.assertions, 1);
  const html = htmlReport(full);
  assert.match(html, /Net change in test evidence/);
  assert.doesNotThrow(() => new Function(html.split("<script>")[1]!.split("</script>")[0]!));
});

test("a parse failure inside the period does not contaminate valid endpoints", (t) => {
  const repo = repository(t, [{ [path]: original }, { [path]: "it('broken', (" }, { [path]: lost }]);
  const result = audit(repo, "HEAD", { from: start + 1, to: start + 2 });
  assert.equal(result.commits[0]?.counts.incomplete, true);
  assert.equal(result.endpoints.incomplete, false);
  assert.equal(result.endpoints.net.assertions, -1);
});

test("timestamp gaps re-read endpoint blobs and skipped source paths mark incomplete totals", (t) => {
  const repo = repository(t, [{ [path]: original }]);
  const parent = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  const records = ["setup", "remove", "cleanup"].map((title, i) => {
    const time = [start + 2, start + 1, start + 3][i]!;
    const content = i === 1 ? lost : i === 2 ? "abc\0def" : "ok";
    const name = i === 1 ? path : i === 2 ? "invalid.test.ts" : "note";
    return (
      "commit refs/heads/main\nmark :" +
      (i + 1) +
      "\ncommitter Test <t@example.invalid> " +
      time +
      " +0000\ndata " +
      title.length +
      "\n" +
      title +
      "\nfrom " +
      (i ? ":" + i : parent) +
      "\nM 100644 inline " +
      name +
      "\ndata " +
      content.length +
      "\n" +
      content +
      "\n\n"
    );
  });
  git(repo, ["fast-import", "--quiet"], Buffer.from(records.join("") + "done\n"));
  const result = audit(repo, "HEAD", { from: start + 2, to: start + 3 });
  assert.equal(result.summary.commits, 2);
  assert.equal(result.endpoints.gaps, true);
  assert.equal(result.endpoints.net.assertions, -1);
  assert.equal(result.endpoints.incomplete, true);
  assert.deepEqual(result.endpoints.skipped, ["invalid.test.ts"]);
  assert.ok(result.commits[1]?.counts.context.some((note) => note.includes("cleanup")));
});

test("custom protected paths stay open across edits until the introducing parent is restored", (t) => {
  const recipe = "automation/recipe.yml";
  const repo = repository(t, [
    { [recipe]: "version: 1" },
    { [recipe]: "version: 2" },
    { [recipe]: "version: 3" },
    { [recipe]: "version: 1" },
  ]);
  const window = { from: start + 1, to: start + 3 };
  assert.equal(audit(repo, "HEAD", window).summary.blocking.introduced, 0);
  const { commits, summary } = audit(repo, "HEAD", window, ["automation/**"]);
  const first = commits[0]?.findings[0];
  assert.ok(first && commits[2]);
  assert.equal(first.kind, "protected");
  assert.equal(first.status, "resolved");
  assert.equal(first.resolvedBy, commits[2].commit);
  assert.equal(summary.blocking.outstanding, 2);
  assert.throws(() => audit(repo, "HEAD", { from: start + 4, to: start + 5 }, [""]));
});

test("audit CLI supports the line dispatcher, historical-only output and opt-in failure", (t) => {
  const repo = repository(t);
  const options = ["--repo", repo, "--from", "2026-07-01", "--to", "2026-07-01"];
  const run = (entry: string, ...args: string[]) =>
    spawnSync(process.execPath, ["dist/src/" + entry + ".js", ...args], {
      windowsHide: true,
      encoding: "utf8",
    });
  const result = run("cli", "audit", ...options, "--json");
  assert.equal(result.status, 0, result.stderr);
  const { summary } = JSON.parse(result.stdout);
  assert.equal(summary.commits, 7);
  assert.equal(summary.byKind.protected, undefined);
  const custom = run("audit-cli", ...options, "--protect", "src/*.{ts,js}", "--protect", "*.js", "--json");
  assert.equal(custom.status, 0, custom.stderr);
  assert.equal(JSON.parse(custom.stdout).summary.byKind.protected.introduced, 6);
  const strict = run("audit-cli", ...options, "--fail-on-open", "--all");
  assert.equal(strict.status, 1, strict.stderr);
  assert.match(strict.stdout, /Editor 2/);
  assert.match(strict.stdout, /Partial coverage/);
  const clear = run(
    "audit-cli",
    "--repo",
    repo,
    "--from",
    "2026-07-02",
    "--to",
    "2026-07-02",
    "--fail-on-open",
  );
  assert.equal(clear.status, 0, clear.stderr);
  assert.match(clear.stdout, /0 outstanding/);
  assert.equal(run("audit-cli", ...options, "--since", "2d").status, 2);
  assert.equal(run("audit-cli", ...options, "--html", "--json").status, 2);
  assert.equal(run("audit-cli", ...options, "--head", "--invalid").status, 2);
  assert.equal(run("audit-cli", ...options, "--github", "owner/repo").status, 2);
  assert.equal(run("audit-cli", ...options, "--html", "--github", "https://example.invalid").status, 2);
  const linked = run("audit-cli", ...options, "--html", "--github", "owner/repo");
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /"github":"owner\/repo"/);
  assert.ok(!linked.stdout.includes("</script><script>bad()"));
});

test("syntax-preserving edits, identical occurrences and unambiguous file moves retain attribution", (t) => {
  const renamed = "tests/new price.test.ts";
  const two = "it('x',()=>{expect(true).toBe(true);expect(true).toBe(true);})";
  const one = 'it("x", () => { expect( true ).toBe( true ); })';
  const repo = repository(t, [
    { [path]: two },
    { [path]: null, [renamed]: two },
    { [renamed]: one },
    { [renamed]: one.replace(" true ", " result ") },
  ]);
  const window = { from: start, to: start + 2 };
  const { commits, summary } = audit(repo, "HEAD", window);
  assert.equal(summary.byKind["file-moved"]?.event, 1);
  const flags = commits[0]!.findings.filter((f) => f.kind === "literal-assertion");
  assert.equal(flags.length, 2);
  assert.ok(flags.every((f) => f.currentPath === renamed));
  assert.equal(flags.filter((f) => f.status === "outstanding").length, 1);
  assert.equal(flags.filter((f) => f.resolvedBy === commits[2]!.commit).length, 1);
  const final = audit(repo, "HEAD", { from: start, to: start + 3 });
  assert.equal(final.summary.byKind["literal-assertion"]?.resolved, 2);
  assert.equal(final.summary.byKind["literal-assertion"]?.outstanding, 0);
});

test("renaming a test and adding a different check leaves a previous loss unresolved", (t) => {
  const renamed = lost
    .replace("'price'", "'checkout'")
    .replace("expect", "expect(currency).toBe('USD');expect");
  const repo = repository(t, [{ [path]: original }, { [path]: lost }, { [path]: renamed }]);
  const result = audit(repo, "HEAD", { from: start + 1, to: start + 2 });
  assert.equal(result.summary.byKind["test-renamed"]?.event, 1);
  assert.equal(result.summary.byKind["test-deletion"], undefined);
  assert.equal(result.summary.byKind["assertion-removed"]?.introduced, 1);
  assert.equal(result.summary.byKind["assertion-removed"]?.unknown, 1);
});

test("a later rename, binary file or invalid manifest cannot masquerade as a fix", (t) => {
  const repo = repository(t, [
    { [path]: original, "lib.ts": "run();", "package.json": "{}" },
    { [path]: lost, "lib.ts": "// @ts-ignore\nrun();", "package.json": '{"scripts":{"test":"vitest"}}' },
    { [path]: lost.replace("'price'", "'checkout'"), "lib.ts": "\0", "package.json": "{" },
    { "package.json": "{}", "other.ts": "// @ts-ignore\nrun();" },
  ]);
  const result = audit(repo, "HEAD", { from: start + 1, to: start + 3 });
  assert.deepEqual(
    result.commits[1]!.skipped.map((o) => o.reason),
    ["binary", "invalid-manifest"],
  );
  assert.equal(result.summary.skipped, 3);
  assert.equal(result.summary.blocking.unknown, 3);
  assert.equal(result.summary.blocking.resolved, 0);
  assert.equal(result.summary.blocking.outstanding, 1);
  assert.equal(result.summary.byKind["test-renamed"]?.event, 1);
});

test("large blobs and symlinks are counted, omitted and never followed", (t) => {
  const repo = repository(t, [
    {
      "linked.test.ts": { link: "../outside.test.ts" },
      "large.txt": "x".repeat(16 * 1024 * 1024 + 1),
      "regular.ts": "export const number = 1;",
    },
    { "large.txt": null },
  ]);
  const { summary, commits } = audit(repo, "HEAD", { from: start, to: start + 1 });
  assert.equal(summary.paths, 4);
  assert.equal(summary.skipped, 3);
  assert.deepEqual(
    commits[0]!.skipped.map((f) => f.reason),
    ["oversize", "not-regular"],
  );
  assert.equal(commits[1]!.skipped[0]?.reason, "oversize");
  assert.equal(summary.byKind["new-export"]?.introduced, 1);
});

test("a shallow root in the requested period cannot masquerade as a whole-project addition", (t) => {
  const repo = repository(t);
  const root = git(repo, ["rev-parse", "HEAD~3"]).toString();
  writeFileSync(join(repo, ".git", "shallow"), root);
  assert.throws(() => history(repo, "HEAD", { from: start, to: start + 40 }), /shallow-audit-window/);
  assert.equal(history(repo, "HEAD", { from: start + 31, to: start + 40 }).rows.length, 1);
});
