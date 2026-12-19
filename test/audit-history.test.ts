import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { auditWindow, endpointFiles, history, iso, type Window } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const day = 86400;
const at = (time: string) => Date.parse(time) / 1000;

// One byte per character, so that a landing can carry text in a legacy encoding.
const data = (text: string) => "data " + text.length + "\n" + text + "\n";
const file = (path: string, text: string) => "M 100644 inline " + path + "\n" + data(text);
type Landing = { committer?: string; zone?: string; encoding?: string; subject?: string; changes?: string };

// One first-parent landing per committer time, oldest first.
function repository(t: TestContext, times: number[], landing: (i: number) => Landing = () => ({})) {
  const temp = temporary("audit-history");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const commands = times.map((time, i) => {
    const {
      committer = "Integration",
      zone = "+0000",
      encoding,
      subject = "change " + i,
      changes = file("lib.js", "run(" + i + ");"),
    } = landing(i);
    return (
      "commit refs/heads/main\ncommitter " +
      committer +
      " <bot@example.invalid> " +
      time +
      " " +
      zone +
      "\n" +
      (encoding ? "encoding " + encoding + "\n" : "") +
      data(subject) +
      changes +
      "\n"
    );
  });
  git(repo, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n", "latin1"));
  return repo;
}

// UTF-7 writes any text as the base64 of its big-endian UTF-16 form between "+" and "-".
const utf7 = (text: string) =>
  "+" + Buffer.from(text, "utf16le").swap16().toString("base64").replace(/=+$/, "") + "-";

// Cut the history below the commit before the tip, as a clone of depth two does.
function shallow(repo: string) {
  writeFileSync(join(repo, ".git", "shallow"), git(repo, ["rev-parse", "HEAD~1"]));
}

test("windows bounded near the epoch or after 2099 select landings by exact committer second", (t) => {
  const y2100 = at("2100-01-01T00:00:00Z");
  const times = [
    day - 1,
    day,
    99_999_999,
    100_000_000,
    at("2026-07-01T00:00:00Z"),
    y2100 - 1,
    y2100,
    y2100 + day - 1,
    y2100 + day,
  ];
  const repo = repository(t, times);
  const landed = (window: Window) => history(repo, "HEAD", window).rows.map((row) => at(row.committedAt));
  assert.deepEqual(landed(auditWindow({ from: "1970-01-01", to: "2030-01-01" })), times.slice(0, 5));
  assert.deepEqual(landed(auditWindow({ from: "2026-07-01", to: "2100-01-01" })), times.slice(4, 8));
  assert.deepEqual(landed({ from: day, to: 99_999_999 }), times.slice(1, 3));
  assert.deepEqual(landed({ from: y2100, to: y2100 + day }), times.slice(6));
});

test("a repository's log encoding cannot hide a shallow boundary inside the audit window", (t) => {
  const repo = repository(t, [day, day + 1, day + 2]);
  shallow(repo);
  git(repo, ["config", "i18n.logOutputEncoding", "UTF-16"]);
  const window = { from: day + 1, to: day + 2 };
  const refused = /shallow-audit-window-fetch-more-history/;
  assert.throws(() => history(repo, "HEAD", window), refused);
  assert.throws(() => history(repo, "HEAD", window, parseAttribution({}), "attribution"), refused);
  assert.equal(history(repo, "HEAD", { from: day + 2, to: day + 2 }).rows.length, 1);
});

test("a signed shallow boundary is read without running the repository's signature verifier", (t) => {
  const repo = repository(t, [day, day + 1, day + 2]);
  // fast-import cannot write a signature header, so rewrite the last two commits.
  const raw = (rev: string) => git(repo, ["cat-file", "commit", rev]).toString();
  const write = (commit: string) =>
    git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], Buffer.from(commit)).toString().trim();
  const signature =
    "gpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n";
  const unsigned = git(repo, ["rev-parse", "HEAD~1"]).toString().trim();
  const signed = write(raw(unsigned).replace("\n\n", "\n" + signature + "\n"));
  git(repo, ["update-ref", "refs/heads/main", write(raw("HEAD").replace(unsigned, signed))]);
  shallow(repo);
  // A verifier writes its findings to standard error, and Git copies them into the log.
  const verifier = join(repo, "verify.sh");
  const script = '#!/bin/sh\n: > "$0.ran"\necho "gpg: no valid OpenPGP data found." >&2\nexit 1\n';
  writeFileSync(verifier, script, { mode: 0o755 });
  git(repo, ["config", "gpg.program", verifier.replaceAll("\\", "/")]);
  git(repo, ["config", "log.showSignature", "true"]);
  assert.equal(history(repo, "HEAD", { from: day + 2, to: day + 2 }).rows.length, 1);
  assert.throws(
    () => history(repo, "HEAD", { from: day + 1, to: day + 2 }),
    /shallow-audit-window-fetch-more-history/,
  );
  assert.equal(existsSync(verifier + ".ran"), false);
});

test("the encoding a shallow boundary declares cannot change the time the audit compares", (t) => {
  // Git converts a commit from the encoding it declares before it formats a log line. Read as
  // UTF-7, this name ends the committer line and starts another with an earlier time. A plus
  // sign opens an encoded run, so the zones here are written with a minus.
  const earlier = "Z" + utf7("\ncommitter Y <y@example.invalid> 5 -0100\n");
  // As UTF-16 a commit of even length becomes unrelated characters, and one of odd length is
  // left alone. These two differ by one byte.
  for (const boundary of [
    { encoding: "UTF-7", committer: earlier, zone: "-0100" },
    { encoding: "UTF-16", subject: "a" },
    { encoding: "UTF-16", subject: "ab" },
  ]) {
    const repo = repository(t, [day, day + 1, day + 2], (i) => (i === 1 ? boundary : {}));
    shallow(repo);
    assert.throws(
      () => history(repo, "HEAD", { from: day + 1, to: day + 2 }),
      /shallow-audit-window-fetch-more-history/,
    );
    assert.equal(history(repo, "HEAD", { from: day + 2, to: day + 2 }).rows.length, 1);
  }
});

test("an audit started in a subdirectory reads whole paths whatever diff.relative says", (t) => {
  const paths = ["packages/app/src/a.ts", "packages/lib/src/b.ts"];
  const repo = repository(t, [day, day + 1], (i) => ({
    changes: paths.map((path) => file(path, "run(" + i + ");")).join(""),
  }));
  const inner = join(repo, "packages", "app");
  mkdirSync(inner, { recursive: true });
  const read = (dir: string) =>
    history(dir, "HEAD", { from: day, to: day + 1 }).rows.map((row) => row.files.map((f) => f.path));
  git(repo, ["config", "diff.relative", "true"]);
  assert.deepEqual(read(inner), [paths, paths]);
  assert.deepEqual(read(repo), [paths, paths]);
});

test("submodule ignore rules cannot hide a submodule pointer that a landing moved", (t) => {
  // Without a working copy of the file, Git takes these rules from the commit that HEAD names.
  const rules = '[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://example.invalid/lib.git\n';
  const repo = repository(t, [day, day + 1, day + 2], (i) => ({
    changes:
      (i ? "" : file(".gitmodules", rules + "\tignore = all\n")) +
      ("M 160000 " + String(i + 1).repeat(40) + " vendor/lib\n"),
  }));
  const read = () => {
    const { rows } = history(repo, "HEAD", { from: day, to: day + 2 });
    const seen = (files: (typeof rows)[number]["files"]) => files.map((f) => [f.path, f.unsupported]);
    return [...rows.map((row) => seen(row.files)), seen(endpointFiles(repo, rows[1]!, rows[2]!))];
  };
  const pointer = [["vendor/lib", true]];
  const expected = [[[".gitmodules", false], ...pointer], pointer, pointer, pointer];
  assert.deepEqual(read(), expected);
  git(repo, ["config", "diff.ignoreSubmodules", "all"]);
  assert.deepEqual(read(), expected);
});

test("a landing in a legacy encoding that keeps its header readable is converted", (t) => {
  const repo = repository(t, [day, day + 2, day + 1], (i) =>
    i ? { encoding: "ISO-8859-1", committer: "Andr\xe9", subject: "Caf\xe9\n\nFactory: build\n" } : {},
  );
  const rows = history(repo, "HEAD", { from: day, to: day + 2 }, parseAttribution({})).rows;
  assert.deepEqual(
    rows.map((r) => r.committedAt),
    [day, day + 2, day + 1].map(iso),
  );
  const row = rows[2];
  assert.deepEqual(
    [row?.committedAt, row?.author, row?.subject, row?.factory?.id],
    [iso(day + 1), "Andr\u00e9", "Caf\u00e9", "build"],
  );
});

test("a landing whose declared encoding hides its header stops the audit", (t) => {
  // As UTF-16 a commit of even length becomes unrelated characters with no committer line.
  // These two differ by one byte, so Git converts exactly one of them.
  const repo = repository(t, [day, day + 1, day + 2, day + 3], (i) =>
    i === 1 || i === 2 ? { encoding: "UTF-16", subject: "a".repeat(i) } : {},
  );
  const refused = /unsupported-commit-encoding/;
  assert.throws(() => history(repo, "HEAD", { from: 0, to: day + 3 }), refused);
  assert.throws(
    () => history(repo, "HEAD", { from: day + 1, to: day + 2 }, parseAttribution({}), "attribution"),
    refused,
  );
  assert.equal(history(repo, "HEAD", { from: day, to: day }).rows.length, 1);
  assert.equal(history(repo, "HEAD", { from: day + 3, to: day + 3 }).rows.length, 1);
});

test("a landing whose declared encoding decodes to another committer time stops the audit", (t) => {
  const repo = repository(t, [day, day + 1], (i) =>
    i
      ? {
          encoding: "UTF-7",
          committer: "Z" + utf7("\ncommitter Y <y@example.invalid> 5 -0100\n"),
          zone: "-0100",
          subject: utf7("\u00e9"),
        }
      : {},
  );
  // musl's iconv has no UTF-7. Git then reads the commit as written.
  const subject = git(repo, ["log", "-1", "--encoding=UTF-8", "--format=%s", "HEAD"]).toString().trim();
  if (subject !== "\u00e9") return t.skip("this Git cannot convert UTF-7");
  assert.throws(() => history(repo, "HEAD", { from: day, to: day + 1 }), /unsupported-commit-encoding/);
  // Both the actual landing and its decoded time fall inside this window.
  const wide = { from: 0, to: day + 1 };
  assert.throws(() => history(repo, "HEAD", wide), /unsupported-commit-encoding/);
  assert.throws(
    () => history(repo, "HEAD", wide, parseAttribution({}), "attribution"),
    /unsupported-commit-encoding/,
  );
});

test("a landing whose committer line has no readable time stops the audit", (t) => {
  const repo = repository(t, [day, day + 1]);
  // Git reads the leading digits when it selects by time, but formats no time without a zone.
  const tip = git(repo, ["cat-file", "commit", "HEAD"])
    .toString()
    .replace(/^(committer .*) \+0000$/m, "$1");
  const written = git(
    repo,
    ["hash-object", "-t", "commit", "-w", "--literally", "--stdin"],
    Buffer.from(tip),
  );
  git(repo, ["update-ref", "refs/heads/main", written.toString().trim()]);
  assert.throws(() => history(repo, "HEAD", { from: day, to: day + 1 }), /invalid-audit-commit-time/);
  assert.equal(history(repo, "HEAD", { from: day, to: day }).rows.length, 1);
});

test("a failed Git call is reported under the command's name, not under a leading option", (t) => {
  const repo = repository(t, [day]);
  assert.throws(() => history(repo, "missing", { from: day, to: day }), /git-rev-parse-failed/);
  const options = ["-c", "core.abbrev=40", "--no-lazy-fetch"];
  assert.throws(() => git(repo, [...options, "cat-file", "-e", "missing"]), /git-cat-file-failed/);
});

test("a shallow clone that ends before the window is audited and names the commit it cannot see behind", (t) => {
  // The committer times run backwards once, so the second landing is newer than the third.
  const repo = repository(t, [day + 100, day + 300, day + 200, day + 400]);
  const [root, third] = ["HEAD~3", "HEAD~1"].map((rev) => git(repo, ["rev-parse", rev]).toString().trim());
  const read = () => history(repo, "HEAD", { from: day + 250, to: day + 400 });
  const times = (rows: ReturnType<typeof read>["rows"]) => rows.map((row) => at(row.committedAt));
  const whole = read();
  assert.deepEqual(times(whole.rows), [day + 300, day + 400]);
  assert.equal(whole.shallowBoundary, undefined);
  // Cut below the third landing, which is older than the window. The second one is out of sight.
  shallow(repo);
  const cut = read();
  assert.deepEqual(times(cut.rows), [day + 400]);
  assert.equal(cut.shallowBoundary, third);
  // A shallow file that names the root hides nothing.
  writeFileSync(join(repo, ".git", "shallow"), root + "\n");
  assert.deepEqual(read(), whole);
});
