// The training and held-out feature passes share the scoring implementation.
// The optional cache contains unlabelled measurements and message/path terms.
// Keep it local. Neither annotations nor scores are recovered from it.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { join } from "node:path";
import { z } from "zod";
import { cachePath, extract as raw, readCache, writeCache } from "../dist/src/defect-model/cache.js";
import { project, cohort } from "../dist/src/defect-model/cohort.js";
import { batches, inputs } from "../dist/src/priority/queue.js";
import { indicators } from "../dist/src/priority/recipe.js";

export const read = (file) => JSON.parse(readFileSync(file, "utf8"));
export const repositories = (file) => z.record(z.string(), z.string().min(1)).parse(read(file));
export const projects = (part) =>
  z
    .array(project)
    .nonempty()
    .parse(read(new URL("../benchmarks/defects-" + part + ".json", import.meta.url)));
export const development = ["confirmation", "panel", "replication"].flatMap(projects);
export const boundary = Date.parse("2026-01-01T00:00:00Z");

async function collect(repo, pin, dir) {
  const { selected, labels } = cohort(repo, pin);
  const file = cachePath(dir, pin);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    function* records() {
      let at = 0;
      for (const group of batches(selected)) {
        yield* raw(repo, group, labels.slice(at, at + group.length));
        at += group.length;
      }
    }
    await writeCache(file, records());
  }
  const rows = await readCache(file, labels);
  return { selected, rows };
}

// Bind the training outcomes and both source fingerprints to the model.
// No held-out data enter these keys or the fit. They are only needed to
// audit repeated patches and the time split in a benchmark replay.
export function trainingKey({ label: l, tokens: t }) {
  return [l.repo, l.commit, l.time, l.defect, t.fingerprint, t.profile.fingerprint];
}
const digestOf = (data) => createHash("sha256").update(data).digest("hex");
const keyFile = (dir, digest) => join(dir, "training-" + digest + ".json.gz");
export function saveKeys(dir, keys) {
  const data = JSON.stringify(keys),
    digest = digestOf(data);
  writeFileSync(keyFile(dir, digest), gzipSync(data, { level: 1 }));
  return digest;
}
export async function trainingKeys(repos, dir, digest) {
  assert.match(digest, /^[0-9a-f]{64}$/);
  const path = keyFile(dir, digest);
  if (existsSync(path)) {
    const data = gunzipSync(readFileSync(path));
    assert.equal(digestOf(data), digest, "Changed training manifest");
    return JSON.parse(data);
  }
  const keys = [];
  for (const pin of development) {
    if (!repos[pin.repo]) throw new Error("Missing training Git path for " + pin.repo);
    const { rows } = await collect(repos[pin.repo], pin, dir);
    for (const row of rows) keys.push(trainingKey(row));
  }
  assert.equal(saveKeys(dir, keys), digest, "Different training set");
  return keys;
}
const version = createHash("sha256");
for (const part of [
  "priority/tokenizer",
  "priority/structure",
  "priority/queue",
  "defect-model/operations",
]) {
  version.update(readFileSync(new URL("../dist/src/" + part + ".js", import.meta.url)));
}
const tag = version.digest("hex");

export function saveFeatures(dir, pin, rows) {
  const path = cachePath(dir, pin) + "-" + tag + ".reviews.gz";
  const tmp = path + "." + randomUUID() + ".tmp";
  const payload = JSON.stringify(rows);
  const digest = createHash("sha256").update(payload).digest("hex");
  writeFileSync(tmp, gzipSync(digest + "\n" + payload, { level: 2 }), { flag: "wx" });
  renameSync(tmp, path);
}

function extract(repo, pin, dir, selected) {
  const path = cachePath(dir, pin) + "-" + tag + ".reviews.gz";
  if (existsSync(path)) {
    const data = gunzipSync(readFileSync(path)).toString("utf8");
    assert.equal(data[64], "\n");
    assert.equal(
      createHash("sha256").update(data.slice(65)).digest("hex"),
      data.slice(0, 64),
      "Changed feature cache",
    );
    return JSON.parse(data.slice(65));
  }
  const values = Array.from(inputs(repo, selected));
  saveFeatures(dir, pin, values);
  return values;
}

export async function* measurements(pins, repos, dir) {
  const seen = new Set(),
    owners = new Set();
  for (const pin of pins) {
    const repo = repos[pin.repo];
    if (!repo) throw new Error("Missing Git path for " + pin.repo);
    assert(!owners.has(pin.repo.toLowerCase()), "Repeated project");
    owners.add(pin.repo.toLowerCase());
    const { rows: samplesHere, selected } = await collect(repo, pin, dir);
    for (const { tokens } of samplesHere) tokens.bpe = tokens.syntax = new Uint32Array();
    const values = extract(repo, pin, dir, selected);
    assert.equal(values.length, samplesHere.length);
    for (const [i, { label, evidence, tokens }] of samplesHere.entries()) {
      const observation = values[i];
      assert.equal(observation.commit, label.commit);
      assert(!seen.has(label.commit), "Repeated commit");
      seen.add(label.commit);
      assert.equal(observation.skippedFiles, 0);
      assert.equal(observation.counts.lines, tokens.size.added + tokens.size.removed);
      assert.equal(observation.counts.added, tokens.size.added);
      Object.assign(observation.counts, indicators(evidence));
      yield { observation, label, evidence, tokens };
    }
    console.error("Measured", pin.repo, values.length);
  }
}
