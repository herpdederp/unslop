import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { attribute, parseAttribution } from "../src/audit/attribution.js";
import { history } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const window = { from: 1_800_000_000, to: 1_800_000_100 };
const author = { email: "bot@example.invalid", factory: "nightly", version: "r2", task: "batch-9" };

function repository(t: TestContext, bodies: string[], emails: string[] = []) {
  const temp = temporary("attribution");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const records = bodies.map((body, i) => {
    const date = window.from + i + " +0000\n";
    return (
      "commit refs/heads/main\n" +
      `author Bot <${emails[i] ?? "Bot@Example.invalid"}> ` +
      date +
      "committer Integrator <merge@example.invalid> " +
      date +
      data("Update " + i + "\n\n" + body) +
      (i % 2 ? "" : "M 100644 inline index.txt\n" + data(String(i))) +
      "\n"
    );
  });
  git(repo, ["fast-import", "--quiet"], Buffer.from(records.join("") + "done\n"));
  return repo;
}

test("attribution rejects invalid fields and ambiguous caller mappings", () => {
  const entry = { commit: "a".repeat(40), factory: "release" };
  for (const invalid of [
    null,
    { default: "other" },
    { authors: {} },
    { commits: [entry, { ...entry, factory: "other" }] },
    { authors: [author, { ...author, email: author.email.toUpperCase() }] },
    { authors: [{ ...author, email: "" }] },
    { authors: [{ ...author, email: "<bot@example.invalid>" }] },
    { authors: [{ ...author, email: "<bot@example.invalid" }] },
    { authors: [{ ...author, email: "bot@example.invalid>" }] },
    { authors: [{ ...author, email: " bot@example.invalid" }] },
    { authors: [{ ...author, email: "bot@example.invalid\n" }] },
    { authors: [{ ...author, email: "bot\n@example.invalid" }] },
    { authors: [{ ...author, email: "bot\r@example.invalid" }] },
    { authors: [{ ...author, email: "bot\0@example.invalid" }] },
    { authors: [{ ...author, email: "bot\uD800@example.invalid" }] },
    { authors: [{ ...author, email: "andr\uFFFD@example.invalid" }] },
    { authors: [{ ...author, email: "bot@ex\uFFFDmple.invalid" }] },
    { authors: [{ ...author, email: "b".repeat(239) + "@example.invalid" }] },
    { commits: [{ ...entry, commit: "abc123" }] },
    { commits: [{ ...entry, trusted: true }] },
    { commits: [{ ...entry, factory: "bad label" }] },
    { authors: [{ ...author, version: "a\nb" }] },
    { authors: [{ ...author, task: "" }] },
    { authors: [{ ...author, factory: "x".repeat(97) }] },
  ])
    assert.throws(() => parseAttribution(invalid), /invalid-attribution-map|duplicate-attribution/);
});

test("only an opt-in audit reads real trailer blocks and discards other message content", (t) => {
  const repo = repository(t, [
    "Private details\n\nfactory: build\nFactory-Version: 1.2.3+ci\nSigned-off-by: Reviewer <hidden@example.invalid>",
    "Factory: hidden\n\nPrivate final paragraph",
    "FACTORY: next",
    "Example:\n\nFactory: hidden\nDetails in ordinary prose.",
    "Factory=hidden",
  ]);
  git(repo, ["config", "trailer.separators", "="]);
  const plain = history(repo, "HEAD", window);
  assert.ok(plain.rows.every((row) => !Object.hasOwn(row, "factory")));
  const tagged = history(repo, "HEAD", window, parseAttribution({}));
  assert.deepEqual(
    tagged.rows.map((r) => r.factory),
    [
      { id: "build", version: "1.2.3+ci", source: "trailer" },
      { id: null, version: null, source: "unknown" },
      { id: "next", version: null, source: "trailer" },
      { id: null, version: null, source: "unknown" },
      { id: null, version: null, source: "unknown" },
    ],
  );
  const { rows } = tagged;
  for (const [i, row] of rows.entries()) assert.deepEqual(row, { ...plain.rows[i], factory: row.factory });
  assert.doesNotMatch(JSON.stringify(tagged), /@|hidden|Private|ordinary prose/);
});

test("conflicting and invalid trailers stay anonymous even with a mapped author", (t) => {
  const repo = repository(t, [
    "Factory: alpha\nFactory: beta",
    "Factory: alpha\nFactory-Version: 1\nfactory-version: 2",
    "Factory-Version: orphan",
    "Factory: alpha\nFactory-Version:",
    "Factory:",
    "Factory: <private>",
    "Factory: alpha\n extra",
  ]);
  const { rows } = history(repo, "HEAD", window, parseAttribution({ authors: [author] }));
  assert.equal(rows.length, 7);
  for (const row of rows) assert.deepEqual(row.factory, { id: null, version: null, source: "conflict" });
  assert.doesNotMatch(JSON.stringify(rows), /@|private|alpha|beta|orphan|nightly/);
});

test("Git reports configured marker keys once per landing and never exposes marker values", (t) => {
  const repo = repository(t, [
    "OpenClaw-Publication: private-one\nopenclaw-publication: private-two\nBUILD-id: private-three",
    "OpenClaw-Publication: private-body\n\nAn ordinary final paragraph",
    "OpenClaw-Publication=private-configured-separator",
    "OpenClaw-Publication",
    "OpenClaw-Publication:\nFactory-Version: orphan",
    "Factory: build\nBuild-ID: private-run\n continuation",
  ]);
  git(repo, ["config", "trailer.separators", "="]);
  const markers = ["Build-ID", "OpenClaw-Publication"];
  const { rows } = history(repo, "HEAD", window, parseAttribution({ markers }));
  assert.deepEqual(
    rows.map((r) => r.factory?.markers),
    [markers, [], [], [], ["OpenClaw-Publication"], ["Build-ID"]],
  );
  assert.deepEqual(
    rows.map((r) => r.factory?.source),
    ["unknown", "unknown", "unknown", "unknown", "conflict", "trailer"],
  );
  assert.doesNotMatch(JSON.stringify(rows), /private-|ordinary final|continuation|orphan/);
  const ci = rows.map((r) => ({ commit: r.commit, factory: "build" }));
  const metadata = history(
    repo,
    "HEAD",
    window,
    parseAttribution({ ci, markers: ["Factory", "Factory-Version"] }),
    "attribution",
  );
  assert.deepEqual(
    metadata.rows.map((c) => c.factory?.markers),
    [[], [], [], [], ["Factory-Version"], ["Factory"]],
  );
  assert.ok(metadata.rows.every((c) => c.files.length === 0 && c.factory?.source === "ci"));
});

test("repository trailer aliases stop an opt-in audit before Git renames or re-matches its keys", (t) => {
  const repo = repository(t, ["Factory: other", "Fact: abbreviated"]);
  const map = parseAttribution({});
  const claims = () => history(repo, "HEAD", window, map).rows.map((r) => r.factory?.id);
  const refused = /unsupported-trailer-config/;
  for (const [name, value] of Object.entries({
    "trailer.factory-version.key": "Factory-Version",
    "trailer.factory.key": "Factory",
    "trailer.factory.where": "end",
  })) {
    git(repo, ["config", name, value]);
    assert.throws(claims, refused);
    git(repo, ["config", "--unset", name]);
  }
  assert.deepEqual(claims(), ["other", null]);
  writeFileSync(join(repo, "included.cfg"), '[trailer "factory"]\n\tkey = Factory\n');
  git(repo, ["config", "include.path", "../included.cfg"]);
  assert.throws(claims, refused);
  assert.throws(() => history(repo, "HEAD", window, map, "attribution"), refused);
  assert.equal(history(repo, "HEAD", window).rows.length, 2);
});

test("a repository's log output encoding cannot change what an audit reads", (t) => {
  // Dropping the letter that ASCII cannot hold would leave a valid ID.
  const repo = repository(t, ["Factory: café", "Factory: build"]);
  const read = () => ({
    plain: history(repo, "HEAD", window).rows,
    factories: history(repo, "HEAD", window, parseAttribution({})).rows.map((r) => r.factory),
  });
  const unconfigured = read();
  assert.deepEqual(unconfigured.factories, [
    { id: null, version: null, source: "conflict" },
    { id: "build", version: null, source: "trailer" },
  ]);
  for (const [name, value] of [
    ["i18n.logOutputEncoding", "ASCII//IGNORE"],
    ["i18n.commitEncoding", "ASCII//IGNORE"],
    ["i18n.logOutputEncoding", "UTF-16"],
  ] as const) {
    git(repo, ["config", name, value]);
    assert.deepEqual(read(), unconfigured);
    git(repo, ["config", "--unset", name]);
  }
});

test("a repository's trailer separators cannot change which lines an opt-in audit reads", (t) => {
  const repo = repository(t, ["Factory= attractor", "Factory: build\nFactory-Version: 3"]);
  const read = () => history(repo, "HEAD", window, parseAttribution({})).rows.map((r) => r.factory);
  const unconfigured = read();
  assert.deepEqual(unconfigured, [
    { id: null, version: null, source: "unknown" },
    { id: "build", version: "3", source: "trailer" },
  ]);
  for (const separators of [":=", "="]) {
    git(repo, ["config", "trailer.separators", separators]);
    assert.deepEqual(read(), unconfigured);
  }
});

test("a repository's comment character cannot change which lines an opt-in audit reads", (t) => {
  const repo = repository(t, [
    "Factory: other",
    "Factory: build\n# note\nFactory-Version: 2",
    "Factory: build\n; note\nFactory-Version: 3",
  ]);
  const read = () => history(repo, "HEAD", window, parseAttribution({})).rows.map((r) => r.factory);
  const unconfigured = read();
  assert.deepEqual(unconfigured, [
    { id: "other", version: null, source: "trailer" },
    { id: "build", version: "2", source: "trailer" },
    { id: null, version: null, source: "unknown" },
  ]);
  for (const [name, value] of [
    ["core.commentChar", "F"],
    ["core.commentString", "Factory"],
    ["core.commentChar", ";"],
  ] as const) {
    git(repo, ["config", name, value]);
    assert.deepEqual(read(), unconfigured);
    git(repo, ["config", "--unset", name]);
  }
});

test("commit records override conflicting claims and trailers take precedence over author hints", (t) => {
  const repo = repository(t, [
    "Factory: other",
    "Factory: build\nFactory-Version: v1",
    "Factory: bad claim",
    "Factory: build",
    "Factory: build\nFactory-Version: v2",
    "No trailers",
  ]);
  const commits = history(repo, "HEAD", window)
    .rows.slice(0, 4)
    .map(({ commit }, i) => ({
      commit,
      factory: "build",
      ...(i === 1 ? { version: "v2" } : {}),
      task: "fix-7",
    }));
  const { rows } = history(repo, "HEAD", window, parseAttribution({ commits, authors: [author] }));
  const record = { id: "build", version: null, source: "record", task: "fix-7" };
  assert.deepEqual(
    rows.map((r) => r.factory),
    [
      { ...record, disputed: true },
      { ...record, version: "v2", disputed: true },
      { ...record, disputed: true },
      record,
      { id: "build", version: "v2", source: "trailer" },
      { id: "nightly", version: "r2", source: "author", task: "batch-9" },
    ],
  );
  assert.doesNotMatch(JSON.stringify(rows), /@|other|bad claim/);
});

test("author mappings accept the addresses Git records, also for bots and imported histories", (t) => {
  const svn = "6c8d7289-2bf4-0310-a012-ef5d649a1542";
  const emails = [
    "49699333+dependabot[bot]@users.noreply.github.com",
    "ci@buildhost",
    "jdoe@example.invalid@" + svn,
    "(no author)@" + svn,
    "jdoe",
    "b".repeat(238) + "@example.invalid",
    "\u{1F916}@example.invalid",
  ];
  const repo = repository(t, [...emails.map(() => ""), ""], emails);
  const authors = emails.map((email, i) => ({ email, factory: "bot-" + i }));
  const { rows } = history(repo, "HEAD", window, parseAttribution({ authors }));
  assert.deepEqual(
    rows.map((r) => r.factory),
    [
      ...emails.map((_, i) => ({ id: "bot-" + i, version: null, source: "author" })),
      { id: null, version: null, source: "unknown" },
    ],
  );
});

const sha = "a".repeat(40);
const pull = {
  number: 126,
  author: { login: "shared-bot[bot]", name: "Private name" },
  labels: [{ name: "Project: UI", color: "ffaa00" }, { name: "additional metadata" }],
  mergedAt: "2026-10-01T00:00:00Z",
  mergeCommit: { oid: sha },
  body: "Do not copy into the report",
};
const publish = { author: "SHARED-BOT[bot]", factory: "Shared" };
const refresh = { author: "SHARED-BOT[bot]", label: "project: ui", factory: "UI-refresh" };
const run = { commit: sha, factory: "build", task: "test", version: "3" };

test("external PRs join only by exact merge SHA and retain a PR number without guessing a producer", (t) => {
  const repo = repository(t, ["", "", "", "", ""]);
  const rows = history(repo, "HEAD", window).rows;
  const prs = rows.slice(0, 4).map(({ commit }, i) => ({
    ...pull,
    number: i + 1,
    mergeCommit: { oid: commit },
    author: i === 1 || i === 3 ? { login: "app/other" } : pull.author,
    labels: i === 2 ? [{ name: "NATIVE" }] : pull.labels,
  }));
  const rules = [refresh, { label: "native", factory: "Native-refresh" }];
  const inline = parseAttribution({ github: { rules, pullRequests: prs } });
  const feed = parseAttribution({ github: { rules } }, { github: prs });
  const tagged = history(repo, "HEAD", window, feed).rows.map((c) => c.factory);
  assert.deepEqual(feed, inline);
  assert.deepEqual(tagged, [
    { id: "UI-refresh", version: null, source: "github-author-label", scope: "workflow", pr: 1 },
    { id: null, version: null, source: "unknown", pr: 2 },
    { id: "Native-refresh", version: null, source: "github-label", scope: "workflow", pr: 3 },
    { id: null, version: null, source: "unknown", pr: 4 },
    { id: null, version: null, source: "unknown" },
  ]);
  assert.doesNotMatch(JSON.stringify(tagged), /shared-bot|Private name|metadata|copy into|app\/other/);
  const noRules = parseAttribution({}, { github: [pull] });
  assert.deepEqual(attribute(noRules, sha, "", ""), {
    id: null,
    version: null,
    source: "unknown",
    pr: 126,
  });
});

test("a shared publisher differs from a generating factory and cannot supply its version", () => {
  const input = { github: { rules: [publish] }, authors: [author] };
  const feeds = { github: [pull] };
  const mapped = parseAttribution(input, feeds);
  assert.deepEqual(attribute(mapped, sha, author.email, ""), {
    id: "Shared",
    version: null,
    source: "github-author",
    scope: "publisher",
    pr: 126,
  });
  assert.deepEqual(attribute(mapped, sha, "", "Factory: creator"), {
    id: "creator",
    version: null,
    source: "trailer",
    pr: 126,
  });
  const withRun = parseAttribution(input, { ...feeds, ci: [run] });
  const ci = { id: "build", version: "3", task: "test", source: "ci", scope: "factory", pr: 126 };
  assert.deepEqual(attribute(withRun, sha, author.email, ""), ci);
  assert.deepEqual(attribute(withRun, sha, "", "Factory: build\nFactory-Version: 1"), {
    ...ci,
    disputed: true,
  });
  const withRecord = parseAttribution(
    { ...input, ci: [run], commits: [{ commit: sha, factory: "verified" }] },
    feeds,
  );
  assert.deepEqual(attribute(withRecord, sha, "", ""), {
    id: "verified",
    version: null,
    source: "record",
    disputed: true,
    pr: 126,
  });
});

test("CI wins over a different GitHub attribution and marks disputes only within the same scope", () => {
  const feeds = { github: [pull], ci: [run] };
  const ci = { id: "build", version: "3", task: "test", source: "ci", scope: "factory", pr: pull.number };
  const check = (rule: object) =>
    attribute(parseAttribution({ github: { rules: [rule] } }, feeds), sha, "", "");
  assert.deepEqual(check(refresh), ci);
  const claim = { ...refresh, factory: run.factory, scope: "factory" };
  assert.deepEqual(check(claim), ci);
  assert.deepEqual(check({ ...claim, factory: "second" }), { ...ci, disputed: true });
  assert.deepEqual(check({ ...claim, version: "2" }), { ...ci, disputed: true });
  assert.deepEqual(check({ ...claim, task: "feature" }), { ...ci, disputed: true });
});

test("explicit null GitHub authors retain PR coverage but can match only label-only rules", () => {
  const feeds = { github: [{ ...pull, author: null }] };
  const github = { rules: [publish, refresh] };
  assert.deepEqual(attribute(parseAttribution({ github }, feeds), sha, "", ""), {
    id: null,
    source: "unknown",
    version: null,
    pr: pull.number,
  });
  const rules = [...github.rules, { label: refresh.label, factory: refresh.factory }];
  assert.deepEqual(attribute(parseAttribution({ github: { rules } }, feeds), sha, "", ""), {
    id: refresh.factory,
    source: "github-label",
    scope: "workflow",
    version: null,
    pr: pull.number,
  });
});

test("ambiguous PR rules stay unassigned regardless of order unless a direct record resolves the conflict", () => {
  const feeds = { github: [pull] };
  const conflict = { id: null, source: "conflict", version: null, pr: 126 };
  for (const rules of [
    [refresh, publish],
    [publish, refresh],
    [refresh, { ...refresh, version: "3" }],
  ]) {
    const input = { github: { rules }, authors: [author] };
    const mapped = parseAttribution(input, feeds);
    assert.deepEqual(attribute(mapped, sha, author.email, ""), conflict);
    const recorded = parseAttribution({ ...input, ci: [run] }, feeds);
    assert.equal(attribute(recorded, sha, "", "").disputed, true);
  }
  const corroborates = { label: refresh.label, factory: refresh.factory };
  for (const rules of [
    [refresh, corroborates],
    [corroborates, refresh],
  ]) {
    const mapped = parseAttribution({ github: { rules } }, feeds);
    assert.equal(attribute(mapped, sha, "", "").source, "github-author-label");
  }
  const rules = [{ ...refresh, scope: "factory" }];
  const mapped = parseAttribution({ github: { rules } }, feeds);
  assert.deepEqual(attribute(mapped, sha, "", "Factory: other"), conflict);
  assert.deepEqual(attribute(mapped, sha, "", "Factory-Version: orphan"), conflict);
});

test("caller rules, feeds and marker names reject malformed or duplicate input", () => {
  const github = { rules: [refresh], pullRequests: [pull] };
  for (const input of [
    { ci: [run, run] },
    { ci: [{ ...run, scope: "unknown" }] },
    { ci: [{ ...run, commit: sha.slice(0, 8) }] },
    { github: { rules: [publish] } },
    { github: { ...github, rules: [{ factory: "catch-all" }] } },
    { github: { ...github, rules: [{ ...publish, lable: "typo" }] } },
    { github: { ...github, rules: [{ ...publish, author: "*" }] } },
    { github: { ...github, rules: [{ ...publish, label: "  " }] } },
    { github: { ...github, pullRequests: [pull, { ...pull, number: 127 }] } },
    { github: { ...github, pullRequests: [pull, { ...pull, mergeCommit: { oid: "b".repeat(40) } }] } },
    { markers: ["Published", "published"] },
    { markers: ["unsafe,key=Settings"] },
    { markers: ["x".repeat(65)] },
    { markers: Array.from({ length: 17 }, (_, i) => "a" + i) },
  ])
    assert.throws(() => parseAttribution(input), /invalid-attribution-map|duplicate-attribution/);
  assert.deepEqual(parseAttribution({ markers: ["Build-Id"] }).markers, ["Build-Id"]);
  for (const fields of [
    { mergeCommit: { oid: "abc" } },
    { mergedAt: null },
    { author: undefined },
    { author: { login: "" } },
    { number: 1.5 },
    { labels: ["user"] },
  ])
    assert.throws(
      () => parseAttribution({}, { github: [{ ...pull, ...fields }] }),
      /invalid-attribution-map/,
    );
  assert.throws(() => parseAttribution({ github }, { github: [pull] }), /duplicate-attribution/);
  assert.throws(() => parseAttribution({ ci: [run] }, { ci: [run] }), /duplicate-attribution/);
});
