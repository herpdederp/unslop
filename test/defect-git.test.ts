import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { git, temporary } from "../src/source.js";
import { auditWindow, history, resolveHead, type Revision } from "../src/audit/history.js";
import { cohort, horizon, select, type Project } from "../src/defect-model/cohort.js";
import { patches } from "../src/defect-model/tokens.js";
import { score } from "../src/defect-model/score.js";
import { production } from "../src/defect-model/lines.js";
import { rankPatterns, rankActivity } from "../src/defect-model/queue.js";
import { extract, readCache, writeCache } from "../src/defect-model/cache.js";
import { prepare } from "../src/defect-model/prepare.js";
import { editPriority } from "../src/defect-model/review.js";
import type { Sample } from "../src/defect-model/evaluate.js";
import { fit, fitChannels, classify } from "../src/defect-model/model.js";
import { exportWeights, weights, scoreReview } from "../src/defect-model/weights.js";
import { rankContext } from "../src/defect-model/rank-context.js";
import { prepareIntent, rankIntent } from "../src/defect-model/rank-intent.js";
import { intentScores } from "../src/defect-model/intent.js";

function fixture(t: TestContext) {
  const temp = temporary("defect-git");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const file = (path: string, s: string) => "M 100644 inline " + path + "\n" + data(s);
  const changes = [
    file("lib path.ts", "old()"),
    file("lib path.ts", "const n = call();\n++n;") + file("café.ts", "foo();\n"),
    file("lib path.ts", "let word = readItem(name, other);\n"),
  ];
  const commands = changes.map(
    (f, i) =>
      "commit refs/heads/main\ncommitter A <bot@example.invalid> " +
      (1750000000 + i) +
      " +0000\n" +
      data("test " + i) +
      f +
      "\n",
  );
  git(repo, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  const head = resolveHead(repo, "HEAD");
  const from = "2025-06-15T15:06:41Z",
    to = "2025-06-15T15:06:42Z";
  const { rows } = history(repo, head, auditWindow({ from, to }));
  assert.equal(rows.length, 2);
  const digest = (items: Revision[]) =>
    createHash("sha256")
      .update(JSON.stringify(items.map((r) => [r.commit, r.parent, r.committedAt, "reviewed"])))
      .digest("hex");
  const pin: Project = {
    repo: "example/lib",
    from,
    to,
    head,
    through: "2025-08-15T00:00:00Z",
    selection: { reviewed: "0-1" },
    digest: digest(rows),
    outcomes: [
      [1, "product", new Date(Date.parse(rows[1]!.committedAt) + horizon).toISOString(), "issues/2"],
    ],
  };
  return { repo, head, rows, pin };
}

test("repair tracing keeps every commit and the same source hunks as a full patch", (t) => {
  const { repo, head } = fixture(t);
  const data = (text: string) => "data " + Buffer.byteLength(text) + "\n" + text + "\n";
  const files = [
    ["README.md", "lib/TESTS/helper.ts", "vendor/old.js"],
    ["server.JS", "lib/a b/x.cTsX", "ui/script.MJs", "ui/control.tsx", "testcase/ok.ts"],
    ["DEMO.md", "tests/something.ts"],
  ];
  const commands = files.map(
    (paths, i) =>
      "commit refs/heads/replay\ncommitter A <bot@example.invalid> " +
      (1750000100 + i) +
      " +0000\n" +
      data("change " + i) +
      (i ? "" : "from " + head + "\n") +
      paths.map((p) => "M 100644 inline " + p + "\n" + data("update();\n")).join("") +
      "\n",
  );
  git(repo, ["fast-import", "--quiet"], Buffer.from(commands.join("") + "done\n"));
  const commits = git(repo, ["rev-list", "--reverse", head + "..replay"])
    .toString()
    .trim()
    .split("\n");
  const trace = [...patches(repo, commits, "trace")];
  assert.deepEqual(
    trace.map((d) => d.commit),
    commits,
  );
  assert.deepEqual(
    trace.map((d) => d.files.length),
    [0, 5, 0],
  );
  assert.deepEqual(
    trace.map((d) => d.files.filter(production)),
    [...patches(repo, commits, "queue")].map((d) => d.files.filter(production)),
  );
});

test("an ordinal outcome needs the exact pinned landing, date and complete horizon", (t) => {
  const { repo, rows, pin } = fixture(t);
  const { labels } = cohort(repo, pin);
  assert.deepEqual(
    labels.map((r) => r.product),
    [false, true],
  );
  assert.throws(() => select(pin, rows.toReversed()), /changed/);
  assert.throws(() => select({ ...pin, selection: { a: "0-1", b: "1" } }, rows), /Duplicate/);
  assert.throws(() => select({ ...pin, selection: { reviewed: "0-2" } }, rows), /outside/);
  assert.throws(() => select({ ...pin, through: pin.to }, rows), /Pending/);
  assert.throws(
    () => select({ ...pin, outcomes: [[2, "product", pin.to, "issues/3"]] }, rows),
    /outside selection/,
  );
  for (const offset of [0, horizon + 1]) {
    const time = new Date(Date.parse(rows[0]!.committedAt) + offset).toISOString();
    assert.throws(
      () => select({ ...pin, outcomes: [[0, "other", time, "issues/3"]] }, rows),
      /outside follow-up/,
    );
  }
});

test("Git reads real zero-context diffs in requested order and matches the local review queue", (t) => {
  const { repo, head } = fixture(t);
  const root = resolveHead(repo, "HEAD~2"),
    parent = resolveHead(repo, "HEAD~1");
  const docs = [...patches(repo, [parent, root, head])];
  assert.deepEqual(
    docs.map((r) => r.commit),
    [parent, root, head],
  );
  assert.equal(docs[0]!.files.length, 2);
  assert.equal(docs[0]!.files.find((f) => f.path === "lib path.ts")!.added, 2);
  assert.ok(docs[0]!.files.some((f) => f.path === "café.ts"));
  const result = score(repo, "HEAD", root, "scope");
  const activity = rankActivity(repo, "HEAD", root);
  assert.equal(activity.length, 2);
  assert.deepEqual(
    activity.find((r) => r.commit === head),
    rankActivity(repo, head)[0],
  );
  assert.equal(rankActivity(repo, head, undefined, root)[0]?.base, root);
  for (const mode of ["patterns", "incomingPatterns"] as const) {
    const fast = rankPatterns(repo, "HEAD", root, mode);
    const all = score(repo, "HEAD", root, mode);
    assert.deepEqual(
      fast.map((r) => [r.score, r.commit, r.lines, r.contributions]),
      all.map((r) => [r.score, r.commit, r.lines, r.contributions]),
    );
    assert.ok(fast.every((r) => !("mass" in r)));
  }
  assert.equal(result.length, 2);
  assert.equal(result[0]!.commit, head);
  assert.equal(result[0]!.score, 4);
  assert.equal(result[1]!.score, 3);
  assert.deepEqual(result.slice(0, 1), score(repo, head, undefined, "scope"));
  const pr = score(repo, "HEAD", undefined, "scope", root);
  assert.equal(pr.length, 1);
  assert.equal(pr[0]!.score, 5);
  assert.equal(pr[0]!.base, root);
  assert.equal(score(repo, head, undefined, "scope", head)[0]!.files, 0);
  assert.throws(() => score(repo, head, root, "scope", parent), /Choose either/);
  assert.equal(score(repo, root, undefined, "mass").length, 1);
  assert.deepEqual(score(repo, "HEAD", head, "scope"), []);
  assert.throws(() => score(repo, "--all", undefined, "scope"), /head/);
  writeFileSync(join(repo, ".git", "shallow"), parent + "\n");
  assert.throws(() => score(repo, parent, undefined, "scope"), /parent unavailable/);
});

test("the queue retains empty and mixed binary commits and the study parser rejects both", (t) => {
  const { repo, head } = fixture(t);
  const run = (args: string[], input?: string) =>
    git(repo, args, input === undefined ? undefined : Buffer.from(input))
      .toString()
      .trim();
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const commit = (i: number, changes: string, base: string) =>
    "commit refs/heads/main\ncommitter Test <o@example.invalid> " +
    (1750000000 + i) +
    " +0000\n" +
    data("more " + i) +
    base +
    changes +
    "\n";
  const files =
    "M 100644 inline a.bin\n" + data("\0hello") + "M 100644 inline other.js\n" + data("call()\n");
  run(
    ["fast-import", "--quiet"],
    commit(3, "", "from " + head + "\n") + commit(4, files, "") + commit(5, "", "") + "done\n",
  );
  const ids = run(["rev-list", "--reverse", head + "..HEAD"]).split("\n");
  const intent = rankIntent(repo, "HEAD", head);
  assert.equal(intent.length, 3);
  assert.equal(intent.find((r) => r.commit === ids[1])!.skippedFiles, 1);
  assert.equal(intent.filter((r) => r.files === 0).length, 2);
  assert.throws(() => rankIntent(repo, "HEAD", head, undefined, "combined"), /Incomplete or empty/);
  const queue = score(repo, "HEAD", head, "scope");
  assert.equal(queue.length, 3);
  assert.equal(queue[0]!.binaryFiles, 1);
  assert.equal(queue[0]!.score, 1);
  assert.equal(queue[0]!.files, 2);
  assert.deepEqual(
    queue.slice(1).map((r) => r.files),
    [0, 0],
  );
  assert.equal(score(repo, "HEAD", undefined, "scope", head)[0]!.binaryFiles, 1);
  assert.throws(() => [...patches(repo, [ids[0]!])], /Missing changes/);
  assert.throws(() => [...patches(repo, [ids[1]!])], /Binary/);
  // A link converted to a binary blob produces two patch headers but
  // only one numstat path. A later source file must keep its own diff.
  const link = "M 120000 inline a.bin\n" + data("target.bin");
  const mixed =
    "M 100644 inline a.bin\n" + data("\0asset") + "M 100644 inline z.ts\n" + data("first(second());\n");
  run(
    ["fast-import", "--quiet"],
    commit(6, link, "from " + ids[2] + "\n") + commit(7, mixed, "") + "done\n",
  );
  const change = score(repo, "HEAD", undefined, "scope")[0]!;
  assert.equal(change.skippedFiles, 1);
  assert.equal(change.binaryFiles, 1);
  assert.equal(change.score, 2);
  // Git only probes the beginning of a blob when deciding if it is text.
  const raw =
    "M 100644 inline embedded.ts\n" +
    data("x".repeat(10000) + "\0suffix\n") +
    "M 100644 inline z.ts\n" +
    data("example();\n");
  const base = resolveHead(repo, "HEAD");
  run(["fast-import", "--quiet"], commit(8, raw, "from " + base + "\n") + commit(9, "", "") + "done\n");
  const embedded = score(repo, "HEAD", base, "scope");
  assert.equal(embedded.length, 2);
  assert.equal(embedded[0]!.skippedFiles, 1);
  assert.equal(embedded[0]!.score, 1);
});

test("a cache contains measurements only and checks order, content and truncation", async (t) => {
  const { repo, pin } = fixture(t);
  const { labels, selected } = cohort(repo, pin);
  const data = [...extract(repo, selected, labels)];
  assert.equal(data.length, 2);
  const path = join(repo, "cache.jsonl");
  await writeCache(path, data);
  assert.deepEqual(await readCache(path, labels), data);
  const raw = readFileSync(path, "utf8");
  assert.ok(!raw.includes("issues/2"));
  const fresh = select({ ...pin, outcomes: [] }, selected).labels;
  assert.equal((await readCache(path, fresh))[1]!.label.defect, false);
  await assert.rejects(readCache(path, labels.toReversed()), /order/);
  writeFileSync(path, raw.replace('"scope":', '"other":1,"scope":'));
  await assert.rejects(readCache(path, labels), /checksum/);
  writeFileSync(path, raw.split("\n").slice(0, -2).join("\n"));
  await assert.rejects(readCache(path, labels), /Incomplete/);
});

test("the standalone and combined intent queues agree with historical extraction", (t) => {
  const { repo, head, pin } = fixture(t);
  const { labels, selected } = cohort(repo, pin);
  const data: Sample[] = [...extract(repo, selected, labels)];
  prepare(repo, pin, repo, data, true);
  prepareIntent(repo, data);
  const after = selected[0]!.parent!;
  writeFileSync(join(repo, "lib path.ts"), "broken worktree\n");
  for (const method of ["intent", "combined"] as const) {
    const live = rankIntent(repo, head, after, undefined, method);
    assert.equal(live.length, data.length);
    for (const row of data) {
      const output = live.find((q) => q.commit === row.label.commit)!;
      const values = intentScores(row.editIntent!, row.review!.profile, row.evidence.flags);
      assert.equal(output.score, values[method]);
      assert.equal(
        output.score,
        Object.values(output.effects).reduce((s, n) => s + n, 0),
      );
      assert.deepEqual(output.signals, row.editIntent);
    }
    const end = rankIntent(repo, head, undefined, selected.at(-1)!.parent!, method)[0]!;
    assert.equal(end.score, live.find((r) => r.commit === head)!.score);
    assert.deepEqual(rankIntent(repo, head, head, undefined, method), []);
  }
  assert.throws(() => rankIntent(repo, head, after, after), /Choose either/);
});

test("context uses the pinned parent, with independent caches for different measurements", (t) => {
  const { repo, head, pin } = fixture(t);
  const { labels, selected } = cohort(repo, pin);
  const data: Sample[] = [...extract(repo, selected, labels)];
  writeFileSync(join(repo, "lib path.ts"), "readItem();\n".repeat(27));
  prepare(repo, pin, repo, data, true);
  assert.deepEqual(
    data.map((r) => r.review!.context!.size.lines),
    [0, 0],
  );
  // The write and the call are distinct incoming operations.
  assert.equal(data[1]!.review!.context!.counts.operations.unseen, 2);
  const cold = structuredClone(data.map((r) => r.review));
  const priority = rankActivity(repo, head, undefined, undefined, "priority")[0]!;
  assert.equal(priority.score, editPriority(data[1]!.review!.profile, priority.lines).editPriority);
  prepare(repo, pin, repo, data, false);
  assert(data.every((r) => r.review && !r.review.context));
  const files = readdirSync(repo).filter((f) => f.endsWith(".ops"));
  assert.equal(files.length, 2);
  for (const f of files)
    assert.doesNotMatch(readFileSync(join(repo, f), "utf8"), /readItem|issues\/2|lib path/);
  prepare(repo, pin, repo, data, true);
  assert.deepEqual(
    data.map((r) => r.review),
    cold,
  );
  assert.throws(() => prepare(repo, pin, repo, data.toReversed(), true), /order/);
  for (const f of files) writeFileSync(join(repo, f), "invalid");
  assert.throws(() => prepare(repo, pin, repo, data, true), /checksum/);
});

test("exported coefficients reproduce full benchmark scores on a range and explicit endpoints", (t) => {
  const { repo, head, pin } = fixture(t);
  const { labels, selected } = cohort(repo, pin);
  const samples: Sample[] = [...extract(repo, selected, labels)];
  prepare(repo, pin, repo, samples, true);
  const fitted = fit("contextModel", fitChannels(samples, ["contextModel"]), [0, 1]);
  const model = weights.parse(JSON.parse(JSON.stringify(exportWeights(fitted))));
  const queue = rankContext(repo, head, selected[0]!.parent!, undefined, model);
  assert.equal(queue.length, 2);
  assert.deepEqual(rankContext(repo, head, head, undefined, model), []);
  for (const sample of samples) {
    const { commit } = sample.label;
    const landing = selected.find((r) => r.commit === commit)!;
    const score = classify(fitted, sample);
    assert.equal(queue.find((r) => r.commit === commit)!.score, score);
    assert.equal(rankContext(repo, commit, undefined, landing.parent!, model)[0]!.score, score);
    assert.equal(rankContext(repo, commit, undefined, undefined, model)[0]!.score, score);
  }
  model.groups[0]!.terms[0]![0] = "unknown";
  assert.throws(
    () => scoreReview(model, samples[0]!.review!, samples[0]!.evidence),
    /Unexpected model measurement/,
  );
});
