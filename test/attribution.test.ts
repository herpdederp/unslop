import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { parseAttribution } from "../src/audit/attribution.js";
import { history } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const window = { from: 1_800_000_000, to: 1_800_000_100 };
const author = { email: "bot@example.invalid", factory: "nightly", version: "r2", task: "batch-9" };

function repository(t: TestContext, bodies: string[]) {
  const temp = temporary("attribution");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const records = bodies.map((body, i) => {
    const date = window.from + i + " +0000\n";
    return (
      "commit refs/heads/main\n" +
      "author Bot <Bot@Example.invalid> " +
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
    { authors: [{ ...author, email: "bot" }] },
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
