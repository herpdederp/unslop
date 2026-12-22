// A separate analysis of repeated changes. No outcome, author, date or
// project vocabulary is passed to the tokenizer. Create one state per repo.
import { operationTokens, operations, section } from "./defect-model/operations.js";
import { sides } from "./defect-model/roles.js";

import { gitSha } from "./core.js";
import { git } from "./source.js";
import { patches, type Patch } from "./defect-model/diff.js";
import { batches } from "./priority/queue.js";
import { reviewTokens, type Observation } from "./priority/tokenizer.js";

export const width = 128;
const limit = 512;
const source = 65_000;
const context = ["title", "body", "path", "file", "src", "folder", "spec"];
const syntax = ["op", "shape", "pair", "phrase"];
const fields = ["n", "peak", "rCommon", "rMost", "rHot", "nearest", "weighted"];
const column = (area: string, k: string) => "past." + area + "." + k;
export const metaColumns = context.flatMap((area) => fields.map((k) => column(area, k)));
export const codeColumns = syntax.flatMap((area) => fields.map((k) => column(area, k)));
const groups = [...context, ...syntax];
type Terms = Observation["terms"];

const names = new Set(["id", "call", "key", "prop"]);
export function sequences(files: Patch[], terms: Terms) {
  const sets: Record<string, Set<string>> = Object.fromEntries(
    groups.map((key) => [key, new Set<string>()]),
  );
  for (const key of ["title", "body", "path"] as const) sets[key] = new Set(terms[key]);
  let clipped = false;
  const push = (key: string, token: string) => {
    const group = sets[key]!;
    if (group.size < limit) group.add(token);
    else if (!group.has(token)) clipped = true;
  };
  let remaining = source;
  for (const file of files) {
    if (file.binary || file.nonRegular) continue;
    const role = section(file),
      path = file.path;
    push("file", path);
    if (role === "tests") push("spec", path);
    if (role !== "existing" && role !== "new") continue;
    push("src", path);
    push("folder", path.slice(0, path.lastIndexOf("/") + 1));
    if (remaining <= 0) {
      clipped = true;
      continue;
    }
    // Both directions spend the character allowance. Only new code contributes
    // triples. Never join different hunks, files, or sides of a replacement.
    for (const [prior, next] of sides(file.diff)) {
      if (remaining < prior.length + next.length) clipped = true;
      remaining -= prior.length;
      if (remaining <= 0) {
        clipped = true;
        break;
      }
      const incoming = next.slice(0, remaining);
      remaining -= incoming.length;
      const { words, kinds } = operationTokens(incoming);
      for (const [i, k] of kinds.entries()) {
        if (names.has(k) && names.has(kinds[i - 2] ?? ""))
          push("pair", words.slice(i - 2, i + 1).join(" "));
        if (k === "punct") continue;
        push("shape", [kinds[i - 1] ?? "_", k, kinds[i + 1] ?? "_"].join(" "));
        const triple = [words[i - 1] ?? "", words[i], words[i + 1] ?? ""].join(" ");
        if (operations.has(k)) push("op", triple);
        if (i && i + 1 < words.length) push("phrase", triple);
      }
      if (remaining <= 0) {
        clipped = true;
        break;
      }
    }
  }
  return { sets, clipped };
}

// The inverted index contains exactly the preceding width observations,
// including empty ones. Eviction happens after measuring the new change.
function windowScores() {
  const docs = new Map<number, Set<string>>(),
    freq = new Map<string, Set<number>>();
  let at = 0;
  return (tokens: Set<string>) => {
    const len = docs.size,
      n = tokens.size;
    const matches = new Uint32Array(len),
      weights = new Float64Array(len);
    let common = 0,
      peak = 0,
      hot = 0,
      most = 0,
      nearest = 0,
      weighted = 0,
      total = 0;
    for (const key of tokens) {
      const ids = freq.get(key);
      const count = ids?.size ?? 0;
      const weight = Math.log((len + 2) / (count + 1));
      total += weight;
      if (!ids || !count) continue;
      common++;
      peak = Math.max(count, peak);
      let recent = false;
      for (const i of ids) {
        const age = at - i;
        if (age <= 8) recent = true;
        matches[age - 1]!++;
        weights[age - 1]! += weight;
      }
      if (recent) hot++;
    }
    for (let j = 0; j < len; j++) {
      const shared = matches[j];
      if (!shared) continue;
      most = Math.max(shared, most);
      const prev = docs.get(at - j - 1)!;
      nearest = Math.max(nearest, shared / Math.sqrt((n + 1) * (prev.size + 1)));
      weighted = Math.max(weighted, weights[j]! / (total + 2));
    }
    if (len === width) {
      for (const key of docs.get(at - width)!) {
        const ids = freq.get(key)!;
        ids.delete(at - width);
        if (!ids.size) freq.delete(key);
      }
      docs.delete(at - width);
    }
    for (const key of tokens) {
      if (!freq.has(key)) freq.set(key, new Set());
      freq.get(key)!.add(at);
    }
    docs.set(at++, tokens);
    return [n, peak, common / (n + 3), most / (n + 3), hot / (n + 3), nearest, weighted];
  };
}

export function recurrence() {
  const past = groups.map(() => windowScores());
  const keys = [...metaColumns, ...codeColumns];
  return (files: Patch[], terms: Terms) => {
    const { sets, clipped } = sequences(files, terms);
    const counts: Record<string, number> = {};
    let j = 0;
    for (const [i, area] of groups.entries())
      for (const value of past[i]!(sets[area]!)) counts[keys[j++]!] = value;
    return { counts, clipped };
  };
}

// Fetch the original Git message and patch once per batch. Wait until the
// entire batch is readable before advancing the history, including on retry.
type Revision = { commit: string; files: readonly unknown[] };
function readBatch(repo: string, batch: Revision[]) {
  const ids = batch.map((r) => gitSha.parse(r.commit));
  const raw = git(
    repo,
    [
      "--no-lazy-fetch",
      "log",
      "--no-walk=unsorted",
      "--stdin",
      "--no-notes",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--format=%H%x00%s%x00%B",
      "-z",
      "--",
    ],
    Buffer.from(ids.join("\n") + "\n"),
  )
    .toString()
    .split("\0");
  if (raw.pop() !== "" || raw.length !== ids.length * 3) throw new Error("Invalid message batch");
  const changes = Array.from(patches(repo, ids, "queue"));
  if (changes.length !== ids.length) throw new Error("Missing patch");
  return changes.map(({ commit, files }, i) => {
    if (commit !== ids[i] || commit !== raw[i * 3]) throw new Error("Misaligned messages");
    return { commit, files, subject: raw[i * 3 + 1]!, message: raw[i * 3 + 2]! };
  });
}
function* readable(repo: string, rows: Revision[]): Generator<ReturnType<typeof readBatch>[number]> {
  let result;
  try {
    result = readBatch(repo, rows);
  } catch (error) {
    if (rows.length < 2 || !(error instanceof Error) || error.message !== "git-log-failed") throw error;
    const mid = Math.floor(rows.length / 2);
    yield* readable(repo, rows.slice(0, mid));
    yield* readable(repo, rows.slice(mid));
    return;
  }
  yield* result;
}
export function* historyInputs(repo: string, rows: Revision[]) {
  const advance = recurrence();
  let depth = 0;
  for (const batch of batches(rows)) {
    for (const { commit, files, subject, message } of readable(repo, batch)) {
      const change = reviewTokens(files, subject, message);
      const past = advance(files, change.terms);
      Object.assign(change.counts, past.counts);
      yield { commit, ...change, depth, historyClipped: past.clipped };
      depth = Math.min(depth + 1, width);
    }
  }
}
