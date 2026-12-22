// Read first-parent replacement edges separately from evidence and scores.
// The cache has only Git IDs, a landing digest and counts. A later reference
// can never influence which additions get followed through the history.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { git } from "../dist/src/source.js";
import { cohort } from "../dist/src/defect-model/cohort.js";
import { patches } from "../dist/src/defect-model/diff.js";
import { trackLines } from "../dist/src/defect-model/repairs.js";
import { linkedCommits } from "../dist/src/defect-model/localization.js";
import { projects, read, repositories } from "./token-data.mjs";

function* chunks(repo, ids) {
  let diff;
  try {
    diff = Array.from(patches(repo, ids, "trace"));
  } catch (error) {
    if (ids.length <= 1 || error.message !== "git-log-failed") throw error;
    const mid = Math.floor(ids.length / 2);
    yield* chunks(repo, ids.slice(0, mid));
    yield* chunks(repo, ids.slice(mid));
    return;
  }
  yield* diff;
}

function commits(repo, head, subjects) {
  const args = [
    "--no-lazy-fetch",
    "log",
    "--no-show-signature",
    "--no-notes",
    "--first-parent",
    "--reverse",
    subjects ? "--format=%H%x00%ct%x00%s" : "--format=%H%x00%ct%x00",
    "-z",
    head,
    "--",
  ];
  const fields = git(repo, args).toString().split("\0");
  assert.equal(fields.pop(), "");
  assert.equal(fields.length % 3, 0);
  const map = new Map();
  for (let i = 0; i < fields.length; i += 3) {
    const commit = fields[i],
      time = Number(fields[i + 1]) * 1000,
      subject = fields[i + 2];
    assert(!map.has(commit) && Number.isSafeInteger(time));
    if (!subjects) assert.equal(subject, "");
    map.set(commit, { commit, time, subject });
  }
  return map;
}

export function replacements(repo, pin, selected) {
  const order = commits(repo, pin.head, false);
  const labels = selected.map(({ commit, time }) => {
    assert.equal(order.get(commit)?.time, time);
    return { commit, time };
  });
  const ids = Array.from(order.keys());
  const start = ids.indexOf(labels[0].commit);
  assert(start >= 0);
  const pairs = new Map();
  const state = trackLines(labels, ({ commit, repair }) => {
    const key = commit + "/" + repair;
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  });
  const current = new Set(labels.map((l) => l.commit));
  let next = 0;
  for (let i = start; i < ids.length; i += 64) {
    let j = i;
    for (const { commit, files } of chunks(repo, ids.slice(i, i + 64))) {
      assert.equal(commit, ids[j++]);
      if (current.has(commit)) assert.equal(commit, labels[next++].commit);
      state.apply(order.get(commit), files);
    }
    assert.equal(j, Math.min(i + 64, ids.length));
  }
  assert.equal(next, labels.length);
  assert.equal(state.events().length, 0);
  return { digest: pin.digest, head: pin.head, exposed: [...state.exposed], pairs: [...pairs] };
}

const checksum = (text) => createHash("sha256").update(text).digest("hex");
export function edges(repo, pin, labels, dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, pin.digest + ".edges.gz");
  if (!existsSync(file)) {
    const text = JSON.stringify(replacements(repo, pin, labels));
    writeFileSync(file, gzipSync(checksum(text) + "\n" + text, { level: 2 }), { flag: "wx" });
  }
  const text = gunzipSync(readFileSync(file)).toString();
  assert.equal(text.slice(0, 64), checksum(text.slice(65)));
  const data = JSON.parse(text.slice(65));
  assert.equal(data.digest, pin.digest);
  assert.equal(data.head, pin.head);
  return data;
}

export function resolveEdges(repo, pin, labels, merges, data) {
  const order = commits(repo, pin.head, true);
  const links = linkedCommits(labels, new Set(order.keys()), merges);
  const any = new Set(),
    matches = [],
    repairs = [];
  const changes = new Set(labels.map((d) => d.commit));
  const exposed = new Set(data.exposed);
  for (const commit of exposed) assert(changes.has(commit));
  for (const [key, n] of data.pairs) {
    const [commit, repair] = key.split("/");
    const next = order.get(repair);
    assert(exposed.has(commit) && next && n > 0 && Number.isInteger(n));
    any.add(commit);
    if (links.refs.get(commit)?.has(repair)) matches.push({ commit, repair, lines: n });
    if (/^(?:\[[^\]]+\]\s*)?(?:fix(?:es|ed)?|bugfix|hotfix|revert|regression)\b/i.test(next.subject))
      repairs.push({ commit, repair, at: new Date(next.time).toISOString(), lines: n });
  }
  return {
    exposed: data.exposed,
    any: [...any],
    matches,
    repairs,
    coverage: {
      repo: pin.repo,
      links: links.listed,
      onBranch: links.exact,
      linkedPRs: links.refs.size,
      exposed: data.exposed.length,
      edited: new Set(matches.map((e) => e.commit)).size,
    },
  };
}

if (import.meta.main) {
  const [file, sample, dir = "reports/token-defects", cache = ".work/line-cache"] = process.argv.slice(2);
  if (!file || !["priority", "external", "field", "renew"].includes(sample))
    throw Error("Use node scripts/token-renew-trace.mjs repos.json sample [results] [cache]");
  const repos = repositories(file);
  const references = read(new URL("../benchmarks/" + sample + "-merges.json", import.meta.url));
  const result = { exposed: [], any: [], matches: [], repairs: [], coverage: [] };
  for (const pin of projects(sample)) {
    const repo = repos[pin.repo],
      { labels } = cohort(repo, pin);
    const data = edges(repo, pin, labels, cache);
    const found = resolveEdges(repo, pin, labels, references[pin.repo], data);
    for (const k of ["exposed", "any", "matches", "repairs"])
      for (const value of found[k]) result[k].push(value);
    result.coverage.push(found.coverage);
    console.log(sample, pin.repo, result.coverage.length, labels.length);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sample + "-replacement-edges.json"), JSON.stringify(result) + "\n");
  if (sample === "renew") {
    const { exposed, repairs, matches } = result;
    writeFileSync(join(dir, sample + "-trace.json"), JSON.stringify({ exposed, repairs, matches }) + "\n");
  }
}
