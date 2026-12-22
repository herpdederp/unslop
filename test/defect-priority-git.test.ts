import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveHead } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";
import { observations, reviewQueue } from "../src/priority/queue.js";
import { historyQueue } from "../src/rank-history.js";
import { editQueue } from "../src/rank-edits.js";
import { changeQueue } from "../src/rank-changes.js";
import { createChangeTokenizer, createEditTokenizer, selectEditReviews } from "../src/edit-api.js";
import { patches } from "../src/defect-model/diff.js";
import { historyInputs } from "../src/recurrence.js";
import { scorer } from "../src/priority/scorer.js";

const weights = new URL("../../benchmarks/priority-model.json", import.meta.url);
const cli = fileURLToPath(new URL("../src/priority/cli.js", import.meta.url));

function fixture(t: TestContext) {
  const out = temporary("priority");
  t.after(() => out.close());
  const repo = out.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const commits = Array.from({ length: 68 }, (_, i) => {
    const title =
      i === 1 ? "Merge pull request #12 from someone/branch\n\nrefresh key cache" : "Set value " + i;
    const body = i === 1 ? "refresh(keyCache);\n" : "const value = " + i + ";\n";
    return (
      "commit refs/heads/main\ncommitter Bot <redacted@example.invalid> " +
      (1740000000 + i) +
      " +0000\n" +
      data(title) +
      "M 100644 inline src/mañana.ts\n" +
      data(body) +
      "\n"
    );
  });
  git(repo, ["fast-import", "--quiet"], Buffer.from(commits.join("") + "done\n"));
  const ids = git(repo, ["rev-list", "--first-parent", "--reverse", "HEAD", "--"])
    .toString()
    .trim()
    .split("\n");
  return { repo, ids, after: ids[0]!, head: resolveHead(repo, "HEAD") };
}

test("in-memory tokenization reproduces the edit queue across a Git batch boundary", (t) => {
  const { repo, ids, after, head } = fixture(t);
  const ranked = editQueue(repo, { after, head });
  const scan = createEditTokenizer();
  const inputs = [];
  const bySha = new Map(ranked.rows.map((r) => [r.commit, r]));
  const messages = git(repo, ["log", "--reverse", "--format=%B", "-z", after + ".." + head, "--"])
    .toString()
    .split("\0");
  assert.equal(messages.pop(), "");
  for (const { commit, files } of patches(repo, ids.slice(1), "queue")) {
    const r = bySha.get(commit)!;
    const message = messages.shift()!;
    const x = scan({ files, message });
    inputs.push({ commit, ...x });
    assert.deepEqual(x.units, r.units);
    assert.deepEqual(x.effects, r.effects);
    assert.equal(x.previousChanges, r.previousChanges);
    assert.equal(x.score, r.score);
    bySha.delete(commit);
  }
  assert.equal(bySha.size, 0);
  const expected = editQueue(repo, { after, head, percent: 10, linePercent: 10 });
  const plan = selectEditReviews(inputs);
  assert.deepEqual(plan.limits, expected.limits);
  assert.equal(plan.changedLines, expected.changedLines);
  assert.deepEqual(
    plan.rows.map((r) => r.commit),
    expected.rows.map((r) => r.commit),
  );
});

test("live scoring and the training extractor match across a Git batch boundary and ignore local edits", (t) => {
  const { repo, ids, after, head } = fixture(t);
  const values = Array.from(observations(repo, ids.slice(1)));
  const score = scorer(JSON.parse(readFileSync(weights, "utf8")));
  assert.equal(values.length, 67);
  assert.equal(values[0]!.counts.inTitle, 3);
  const map = new Map(values.map((r) => [r.commit, score(r).score]));
  writeFileSync(join(repo, "untracked.ts"), "privateLocalEdit();");
  const ranked = reviewQueue(repo, { after, head });
  assert.equal(ranked.opened, 67);
  assert.equal(ranked.totalLines, 134);
  for (const [i, r] of ranked.rows.entries()) {
    assert.equal(r.score, map.get(r.commit));
    assert.equal(r.priority, r.score);
    assert(i === 0 || ranked.rows[i - 1]!.score >= r.score);
  }
  assert.equal(reviewQueue(repo, { head, after: head }).opened, 0);
  assert.throws(() => reviewQueue(repo, { head, base: after, after }), /either/);
  assert.throws(() => reviewQueue(repo, { head, setup: 0 }), /positive/);
  assert.throws(() => reviewQueue(repo, { head, top: -1 }), /positive/);
  assert.equal(reviewQueue(repo, { head, base: after }).totalLines, 2);
  assert.equal(reviewQueue(repo, { head }).rows[0]!.score, map.get(head));
});

test("the CLI exposes aggregate scores and enforces its effort budget on a real repository", (t) => {
  const { repo, head, after } = fixture(t);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [cli, "--repo", repo, "--head", head, "--after", after, ...args], {
      encoding: "utf8",
    });
  const result = run("--percent", "10", "--effort", "--json");
  assert.equal(result.status, 0, result.stderr);
  assert(!/mañana|keyCache|privateLocalEdit|redacted|someone/i.test(result.stdout));
  const data = JSON.parse(result.stdout);
  assert.equal(data.by, "effort");
  assert.equal(data.setupLines, 2);
  assert.equal(data.opened, 6);
  assert.equal(data.changedLines, 12);
  assert.deepEqual(data, reviewQueue(repo, { head, after, effort: true, percent: 10 }));
  assert.equal(reviewQueue(repo, { head, after, percent: 10 }).opened, 7);
  assert.equal(run("--percent", "101").status, 1);
  assert.equal(run("--top", "1.5").status, 1);
  assert.equal(run("--setup-lines", "-1").status, 1);
});

test("the single-file ranker runs outside the checkout and matches the source scores exactly", (t) => {
  const { repo, head, after } = fixture(t);
  const out = temporary("portable-priority");
  t.after(() => out.close());
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const build = spawnSync(process.execPath, ["scripts/token-pack.mjs", out.path], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stderr);
  const run = (file: string, args: string[]) =>
    spawnSync(process.execPath, [file, "--json", "--repo", repo, "--head", head, ...args], {
      cwd: out.path,
      encoding: "utf8",
      env: { ...process.env, NODE_PATH: "" },
    });
  for (const args of [
    ["--after", after],
    ["--after", after, "--setup-lines", "100", "--percent", "10"],
    ["--base", after],
  ]) {
    const source = run(cli, args);
    const packaged = run("rank-tokens.mjs", args);
    assert.equal(source.status, 0, source.stderr);
    assert.equal(packaged.status, 0, packaged.stderr);
    assert.equal(packaged.stdout, source.stdout);
  }
  assert.deepEqual(readdirSync(out.path), ["rank-tokens.mjs"]);
});

test("the history tokenizer retains the original patch measurements across Git batches", (t) => {
  const { repo, ids } = fixture(t);
  const shas = ids.slice(1);
  const baseline = Array.from(observations(repo, shas));
  const rows = shas.map((commit) => ({ commit, files: [] }));
  const history = Array.from(historyInputs(repo, rows));
  assert.equal(history.length, baseline.length);
  for (const [i, { depth, historyClipped, counts, ...rest }] of history.entries()) {
    assert.equal(depth, i);
    assert.equal(historyClipped, false);
    assert.equal(counts["past.file.peak"], i);
    const keep = Object.entries(counts).filter(([k]) => !k.startsWith("past."));
    assert.deepEqual({ ...rest, counts: Object.fromEntries(keep) }, baseline[i]);
  }
  assert.deepEqual(Array.from(historyInputs(repo, rows.slice(0, 3))), history.slice(0, 3));
  assert.deepEqual(Array.from(historyInputs(repo, [])), []);
  assert.throws(() => Array.from(historyInputs(repo, [{ commit: "HEAD", files: [] }])));
});

test("context improves the available history without spending a slot or changing the eligible line budget", (t) => {
  const { repo, ids, head, after } = fixture(t);
  const all = historyQueue(repo, { head, after });
  const options = { head, context: after, after: ids[62]! };
  const recent = historyQueue(repo, options);
  assert.equal(recent.context, 62);
  assert.equal(recent.total, 5);
  assert.equal(recent.totalLines, 10);
  assert.deepEqual(
    recent.rows,
    all.rows.filter((r) => r.previousChanges >= 62),
  );
  assert.equal(historyQueue(repo, { ...options, percent: 10 }).opened, 1);
  assert.equal(historyQueue(repo, { ...options, setup: 10, percent: 10 }).opened, 0);
  assert.equal(historyQueue(repo, { ...options, setup: 10, percent: 20 }).opened, 1);
  assert.equal(historyQueue(repo, { ...options, after: head }).opened, 0);
  assert.throws(() => historyQueue(repo, { ...options, context: head }), /first-parent/);
  assert.throws(() => historyQueue(repo, { ...options, top: 0 }), /positive/);
  assert.throws(() => historyQueue(repo, { ...options, percent: 101 }), /percentage/);
});

test("a standalone edit tokenizer uses only the specified history and no fitted vocabulary", (t) => {
  const { repo, head, after, ids } = fixture(t);
  const out = temporary("portable-edits");
  t.after(() => out.close());
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const packed = spawnSync(process.execPath, ["scripts/token-pack.mjs", out.path, "edits"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, packed.stderr);
  const options = { head, after: ids[58]!, context: after };
  const all = editQueue(repo, { head, after });
  const partial = editQueue(repo, options);
  assert.equal(partial.total, 9);
  assert.deepEqual(
    partial.rows,
    all.rows.filter((r) => r.previousChanges >= 58),
  );
  const sample = editQueue(repo, { ...options, percent: 20, linePercent: 25 });
  assert.equal(sample.opened, 2);
  assert.deepEqual(sample.limits, { slots: 2, lines: 4 });
  assert.equal(sample.changedLines, 4);
  assert.equal(editQueue(repo, { ...options, percent: 20, linePercent: 10 }).opened, 0);
  assert.equal(editQueue(repo, { ...options, top: 1, linePercent: 100 }).opened, 1);
  assert.equal(historyQueue(repo, { ...options, percent: 50, linePercent: 25 }).opened, 2);
  assert.throws(() => editQueue(repo, { ...options, linePercent: -1 }), /line percentage/);
  assert.throws(() => editQueue(repo, { ...options, linePercent: NaN }), /line percentage/);
  assert.throws(() => editQueue(repo, { ...options, linePercent: 50, effort: true }), /separate line/);
  assert.throws(() => editQueue(repo, { ...options, linePercent: 50, setup: 1 }), /separate line/);
  const run = spawnSync(
    process.execPath,
    [
      "rank-edits.mjs",
      "--json",
      "--repo",
      repo,
      "--after",
      options.after,
      "--context",
      after,
      "--percent",
      "20",
      "--line-percent",
      "25",
    ],
    { cwd: out.path, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), JSON.parse(JSON.stringify(sample)));
  assert.deepEqual(readdirSync(out.path), ["rank-edits.mjs"]);
  assert.doesNotMatch(run.stdout, /keyCache|refresh|ma[ñ]ana|redacted/);
  assert.ok(sample.rows.every((r) => Number.isFinite(r.score) && !!r.units));
  const imported = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      'import { tokenizeCode, createEditTokenizer, selectEditReviews, splitIdentifier } from "./rank-edits.mjs";' +
        'const x = createEditTokenizer()({files:[{path:"src/unit/value.ts",diff:"@@ -0,0 +1 @@\\n+save(id);\\n"}]});' +
        'console.log(JSON.stringify([tokenizeCode("return 0").kinds,x.counts.lines,x.ambiguousTestPaths,selectEditReviews([{commit:"id",...x}]).opened,splitIdentifier("loadID")]));',
    ],
    { cwd: out.path, encoding: "utf8" },
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(JSON.parse(imported.stdout), [["exit", "empty"], 1, 1, 0, ["load", "id"]]);
});

test("a standalone history command gives identical results and rejects a missing range", (t) => {
  const { repo, head, after, ids } = fixture(t);
  const out = temporary("portable-history");
  t.after(() => out.close());
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const result = spawnSync(process.execPath, ["scripts/token-pack.mjs", out.path, "history"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const run = (args: string[]) =>
    spawnSync(process.execPath, ["rank-history.mjs", "--json", "--repo", repo, "--head", head, ...args], {
      cwd: out.path,
      encoding: "utf8",
    });
  const options = { head, after: ids[57]!, context: after, percent: 20, effort: true };
  const expected = historyQueue(repo, options);
  const r = run(["--after", options.after, "--context", after, "--effort", "--percent", "20"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), JSON.parse(JSON.stringify(expected)));
  assert.deepEqual(readdirSync(out.path), ["rank-history.mjs"]);
  assert.equal(run([]).status, 1);
});

test("regional tokenization reproduces the change queue across a Git batch boundary", (t) => {
  const { repo, ids, after, head } = fixture(t);
  const ranked = changeQueue(repo, { after, head });
  const scan = createChangeTokenizer();
  const inputs = [];
  const bySha = new Map(ranked.rows.map((r) => [r.commit, r]));
  const messages = git(repo, ["log", "--reverse", "--format=%B", "-z", after + ".." + head, "--"])
    .toString()
    .split("\0");
  assert.equal(messages.pop(), "");
  for (const { commit, files } of patches(repo, ids.slice(1), "queue")) {
    const r = bySha.get(commit)!;
    const message = messages.shift()!;
    const x = scan({ files, message });
    inputs.push({ commit, ...x });
    assert.deepEqual(x.units, r.units);
    assert.deepEqual(x.effects, r.effects);
    assert.deepEqual(x.regions, r.regions);
    assert.equal(x.previousChanges, r.previousChanges);
    assert.equal(x.score, r.score);
    bySha.delete(commit);
  }
  assert.equal(bySha.size, 0);
  const warmed = changeQueue(repo, { after: ids[50]!, head, context: after });
  assert.equal(warmed.context, 50);
  for (const change of warmed.rows)
    assert.equal(change.score, inputs.find((r) => r.commit === change.commit)!.score);
  const expected = changeQueue(repo, { after, head, percent: 10, linePercent: 10 });
  const plan = selectEditReviews(inputs);
  assert.deepEqual(plan.limits, expected.limits);
  assert.equal(plan.changedLines, expected.changedLines);
  assert.deepEqual(
    plan.rows.map((r) => r.commit),
    expected.rows.map((r) => r.commit),
  );
});
