// Offline integrity check for the frozen analyses. Git replay additionally
// authenticates the mapping from chronological positions to original SHAs.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const json = (name) => JSON.parse(read("benchmarks/" + name + ".json"));
const fixes = json("defect-fixes");
const original = new Map(
  ["confirmation", "panel", "replication"].flatMap((part) =>
    json("defects-" + part).map((p) => [p.repo, p]),
  ),
);

function selection(p) {
  const selected = new Set();
  for (const span of Object.values(p.selection).flatMap((s) => s.split(","))) {
    const [start, end = start] = span.split("-").map(Number);
    assert(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end);
    for (let i = start; i <= end; i++) {
      assert(!selected.has(i), "Duplicate PR in " + p.repo);
      selected.add(i);
    }
  }
  return selected;
}

function verify(plan, sample) {
  const before = json(plan + "-lock");
  const after = json(plan + "-outcomes");
  for (const lock of [before, after]) {
    for (const [path, digest] of Object.entries(lock.digests)) {
      assert.equal(
        createHash("sha256").update(read(path)).digest("hex"),
        digest,
        "Changed since lock " + path,
      );
    }
  }
  assert(Date.parse(before.time) < Date.parse(after.time));
  const file = "defects-" + sample;
  const projects = json(file);
  const expected =
    before.tips ??
    Object.fromEntries(Object.entries(before.projects).map(([repo, project]) => [repo, project.head]));
  for (const name of after.noEligible ?? []) {
    assert(Object.hasOwn(expected, name));
    delete expected[name];
  }
  assert.equal(projects.length, Object.keys(expected).length);
  assert.deepEqual(Object.fromEntries(projects.map((p) => [p.repo, p.head])), expected);
  const entries = read("benchmarks/" + file + "-review.csv")
    .trimEnd()
    .split("\n")
    .slice(1);
  const counts = { eligible: 0, reviewed: entries.length, events: 0, cases: 0, product: 0 };
  const accepted = [];
  for (const p of projects) {
    const selected = selection(p);
    if (plan === "workload") {
      const previous = original.get(p.repo);
      for (const k of ["head", "from", "to", "through"]) assert.equal(previous[k], p[k]);
      assert(selected.isDisjointFrom(selection(previous)), "Repeated PR in " + p.repo);
    }
    if (plan === "triples") assert(!original.has(p.repo));
    if (["priority", "external", "field", "renew"].includes(plan)) {
      const frozen = before.projects[p.repo];
      assert.equal(frozen.eligible, selected.size);
      assert.equal(frozen.digest, p.digest);
      assert(frozen.maxLines <= 1000000);
      for (const [key, time] of Object.entries(before.window)) assert.equal(p[key], time);
    }
    counts.eligible += selected.size;
    counts.events += p.outcomes.length;
    const byPR = Map.groupBy(p.outcomes, (e) => e[0]);
    for (const [id, records] of byPR) {
      assert(selected.has(id));
      counts.cases++;
      if (records.some((e) => e[1] === "product")) counts.product++;
      for (const [, category, date, ref] of records) {
        accepted.push([p.repo, ref, date, category].join(","));
        if (plan === "intent" && ref.startsWith("pull/"))
          assert.match(fixes[p.repo][ref], /^[a-f0-9]{40}$/);
      }
    }
  }
  const logged = [];
  for (const entry of entries) {
    const row = /^"([^"]+)","\d+","[a-f0-9]{40}","([^"]+)","([^"]+)","(product|other|uncertain)","/.exec(
      entry,
    );
    assert(row, "Unrecognized review row");
    if (row[4] !== "uncertain") logged.push(row.slice(1).join(","));
  }
  assert.deepEqual(accepted.sort(), logged.sort());
  for (const [key, n] of Object.entries(counts)) assert.equal(n, after.counts[key], key);
  assert.equal(
    counts.eligible + Object.values(after.exclusions).reduce((a, b) => a + b, 0),
    after.counts.sampled,
  );
  console.log(
    "Verified",
    plan,
    "locks for",
    projects.length,
    "repositories,",
    counts.eligible,
    "PRs and",
    counts.cases,
    "linked changes.",
  );
}

verify("intent", "replication");
verify("workload", "overflow");
verify("triples", "triples");
verify("priority", "priority");

const patchSamples = ["priority", "external"];
const frame = json("external-frame");
const history = json("history-lock");
assert(Date.parse(frame.time) < Date.parse(history.time));
for (const [file, digest] of Object.entries(history.digests)) {
  assert.equal(createHash("sha256").update(read(file)).digest("hex"), digest, file);
}
const sample = frame.activity.candidates;
assert.equal(sample.length, frame.activity.eligible);
const volume = (r) => Math.min(r[1], r[2]);
for (const [i, row] of sample.entries()) {
  assert(row[1] >= 800 && row[1] <= 20000 && row[2] >= 800 && row[2] <= 30000);
  if (i) {
    const last = sample[i - 1];
    assert(volume(last) > volume(row) || (volume(last) === volume(row) && last[0] < row[0]));
  }
  if (i < 100) {
    const pin = frame.projects[row[0]];
    assert.deepEqual([pin.changes, pin.merged, pin.language], row.slice(1));
  }
}
assert.equal(Object.keys(frame.projects).length, 100);
for (const [file, digest] of Object.entries(frame.digests)) {
  assert.equal(createHash("sha256").update(read(file)).digest("hex"), digest, file);
}
const external = json("external-lock");
assert(Date.parse(history.time) < Date.parse(external.time));
assert.deepEqual(external.window, frame.window);
assert.deepEqual(external.ruleset, frame.ruleset);
assert.deepEqual(Object.keys(external.projects), Object.keys(frame.projects));
for (const [repo, pin] of Object.entries(external.projects)) {
  assert.equal(pin.head, frame.projects[repo].head);
  assert.equal(pin.branch, frame.projects[repo].branch);
}
verify("external", "external");

const fieldFrame = json("field-frame");
const analysis = json("field-analysis");
const fieldProjects = Object.keys(fieldFrame.projects);
assert.equal(fieldProjects.length, fieldFrame.activity.previous + fieldFrame.activity.additional);
assert.equal(new Set(fieldProjects.map((p) => p.toLowerCase())).size, fieldProjects.length);
assert.deepEqual(fieldFrame.window, frame.window);
assert.equal(fieldFrame.ruleset, frame.ruleset);
assert(Date.parse(json("external-outcomes").time) < Date.parse(fieldFrame.time));
assert(Date.parse(fieldFrame.time) < Date.parse(analysis.time));
for (const lock of [fieldFrame, analysis]) {
  for (const [file, digest] of Object.entries(lock.digests)) {
    assert.equal(createHash("sha256").update(read(file)).digest("hex"), digest, file);
  }
}
for (const p of fieldProjects) {
  const pin = fieldFrame.projects[p];
  assert.match(pin.head, /^[a-f0-9]{40}$/);
  assert(pin.changes >= 800 && pin.changes <= 20000 && pin.merged >= 800 && pin.merged <= 30000);
  assert(!Object.hasOwn(frame.projects, p));
}
// Sort the combined roster by activity, so the earlier projects can
// occur anywhere in the list. Verify membership and the original counts.
assert.equal(sample.length - 100, fieldFrame.activity.previous);
for (const prev of sample.slice(100)) {
  const p = prev[0];
  const pin = fieldFrame.projects[p];
  assert.deepEqual([p, pin.changes, pin.merged, pin.language], prev);
}
if (existsSync(new URL("../benchmarks/field-lock.json", import.meta.url))) {
  const eligible = json("field-lock");
  assert(Date.parse(analysis.time) < Date.parse(eligible.time));
  assert.deepEqual(eligible.window, fieldFrame.window);
  assert.equal(eligible.ruleset, fieldFrame.ruleset);
  assert.deepEqual(Object.keys(eligible.projects), fieldProjects);
  for (const [p, r] of Object.entries(eligible.projects)) {
    assert.equal(r.head, fieldFrame.projects[p].head);
    assert.equal(r.branch, fieldFrame.projects[p].branch);
    assert(r.eligible >= 0 && r.eligible <= r.sampled && r.sampled <= 4500);
    assert(r.maxLines <= 1000000);
  }
  if (existsSync(new URL("../benchmarks/field-outcomes.json", import.meta.url))) {
    verify("field", "field");
    patchSamples.push("field");
  }
}
const prior = new Set(
  [
    "",
    "-reserve",
    "-independent",
    "-validation",
    "-confirmation",
    "-panel",
    "-replication",
    "-overflow",
    "-triples",
  ].flatMap((part) => json("defects" + part).map((p) => p.repo.toLowerCase())),
);
for (const sample of patchSamples) {
  for (const p of json("defects-" + sample)) {
    assert(!prior.has(p.repo.toLowerCase()), "Repeated project " + p.repo);
    prior.add(p.repo.toLowerCase());
  }
}
const fits = json("priority-fits"),
  model = json("priority-model");
assert.match(fits.trainingDigest, /^[0-9a-f]{64}$/);
const totals = [...original.values()].reduce(
  ([n, p], x) => [n + selection(x).size, p + new Set(x.outcomes.map((e) => e[0])).size],
  [0, 0],
);
assert.deepEqual([model.training, model.cases], totals);
assert.equal(model.projects, original.size);
fits.full.tokenRisk = model;
assert.deepEqual(Object.keys(fits.full).sort(), Object.keys(fits.mature).sort());
for (const period of [fits.full, fits.mature]) {
  const { training, cases, projects } = period.tokenRisk;
  for (const m of Object.values(period))
    assert.deepEqual([m.training, m.cases, m.projects], [training, cases, projects]);
}
const past = json("history-fits");
for (const k of ["full", "mature"]) {
  assert.deepEqual(Object.keys(past[k]), [
    "tokenPast",
    "tokenWithoutPatch",
    "tokenWithoutHistoryCode",
    "tokenWithSizes",
  ]);
  const expected = fits[k].tokenRisk;
  for (const [method, fit] of Object.entries(past[k])) {
    for (const key of ["training", "cases", "projects"]) assert.equal(fit[key], expected[key]);
    const names = fit.fields.map(([, name]) => name);
    const base = (method === "tokenWithoutPatch" ? fits[k].tokenContext : expected).fields.map(
      ([, name]) => name,
    );
    assert.deepEqual(names.slice(0, base.length), base);
    const extra = names.slice(base.length);
    assert.equal(extra.length, method === "tokenPast" ? 77 : method === "tokenWithSizes" ? 53 : 49);
    assert(extra.every((key) => key.startsWith("past.")));
  }
}
// Verify both locks before using any labels. The analysis and selection
// can finish in either order. Include empty projects in the roster checks.
const hasRecord = (name) => existsSync(new URL("../benchmarks/renew-" + name + ".json", import.meta.url));
function checkRenewal() {
  const roster = json("renew-frame");
  const study = json("renew-analysis");
  const earlier = Date.parse(json("field-outcomes").time);
  assert(earlier < Date.parse(roster.time));
  assert(Date.parse(roster.time) < Date.parse(study.time));
  const digest = (path) => createHash("sha256").update(read(path)).digest("hex");
  function signatures(lock) {
    for (const [file, hash] of Object.entries(lock.digests)) assert.equal(digest(file), hash, file);
  }
  signatures(roster);
  signatures(study);
  const names = Object.keys(roster.projects);
  const used = new Set(prior);
  let older = 0,
    newer = 0;
  for (const repo of names) {
    assert(!used.has(repo.toLowerCase()), "Repeated project " + repo);
    used.add(repo.toLowerCase());
    const item = roster.projects[repo];
    assert.match(item.head, /^[a-f0-9]{40}$/);
    assert(item.changes >= 500 && item.changes <= 20000 && item.merged >= 500 && item.merged <= 30000);
    if (item.group === "older") older++;
    else {
      assert.equal(item.group, "newer");
      newer++;
    }
  }
  assert.deepEqual([older, newer], [roster.activity.previous, roster.activity.additional]);
  const expected = ["confirmation", "panel", "replication", ...patchSamples].flatMap((s) =>
    json("defects-" + s),
  );
  assert.equal(new Set(expected.map((p) => p.repo)).size, study.windows.repositories);
  assert.equal(
    expected.reduce((n, p) => n + selection(p).size, 0),
    study.windows.documents,
  );
  assert.equal(
    expected.reduce((n, p) => n + new Set(p.outcomes.map((r) => r[0])).size, 0),
    study.windows.cases,
  );
  if (!hasRecord("lock")) return false;
  const chosen = json("renew-lock");
  signatures(chosen);
  assert(Date.parse(roster.time) < Date.parse(chosen.time));
  assert.deepEqual(chosen.window, roster.window);
  assert.deepEqual(chosen.ruleset, roster.ruleset);
  assert.deepEqual(Object.keys(chosen.projects), names);
  for (const [repo, p] of Object.entries(chosen.projects)) {
    const tip = roster.projects[repo];
    assert.equal(p.branch, tip.branch);
    assert.equal(p.head, tip.head);
    assert(p.eligible >= 0 && p.eligible <= p.sampled && p.sampled <= 4500 && p.maxLines <= 1000000);
  }
  if (!hasRecord("outcomes")) return false;
  const outcomes = json("renew-outcomes");
  assert(Date.parse(study.time) < Date.parse(outcomes.time));
  assert.deepEqual(
    outcomes.noEligible ?? [],
    names.filter((k) => !chosen.projects[k].eligible),
  );
  verify("renew", "renew");
  if (hasRecord("inspection-lock")) {
    const lock = json("renew-inspection-lock");
    signatures(lock);
    assert(Date.parse(outcomes.time) < Date.parse(lock.time));
    const pairs = json("renew-inspections");
    assert.equal(pairs.length, lock.pairs);
    for (const key of ["commit", "repair"])
      assert.equal(new Set(pairs.map((p) => p[key])).size, pairs.length);
    const draw = pairs.map(({ repo, commit, repair }) => ({ repo, commit, repair }));
    assert.equal(
      createHash("sha256")
        .update(JSON.stringify(draw, null, 2) + "\n")
        .digest("hex"),
      lock.draw,
    );
  }
  return true;
}
const renewed = hasRecord("analysis") && checkRenewal();
const includeRenewed =
  renewed &&
  (!process.argv[2] || existsSync(join(process.argv[2], "renew-ranks")) || process.argv[3] === "renew");
if (process.argv[3] === "renew") assert(renewed, "Missing change-tokenizer records");

const linked = new Map();
for (const sample of includeRenewed ? [...patchSamples, "renew"] : patchSamples) {
  const merges = json(sample + "-merges");
  const seen = new Map();
  const entries = read("benchmarks/defects-" + sample + "-review.csv")
    .trimEnd()
    .split("\n")
    .slice(1);
  for (const entry of entries) {
    const [repo, pr, sha, ref, stamp, category] = entry.slice(1, -1).split('","');
    if (category === "uncertain") continue;
    if (ref.startsWith("pull/")) assert.match(merges[repo][ref], /^[a-f0-9]{40}$/);
    const x = linked.get(sha) ?? { sample, repo, pr, product: false, times: [], sources: [] };
    assert.deepEqual([sample, repo, pr], [x.sample, x.repo, x.pr]);
    x.times.push(Date.parse(stamp));
    x.sources.push([category, stamp, ref].join(","));
    x.product ||= category === "product";
    linked.set(sha, x);
    const refs = seen.get(sha) ?? [];
    refs.push([repo, category, stamp, ref].join(","));
    seen.set(sha, refs);
  }
  // A citation for a different PR in the same project must not silently
  // change the outcome. Compare the entire set of follow-ups per PR.
  const expected = json("defects-" + sample).flatMap((p) =>
    [...Map.groupBy(p.outcomes, (o) => o[0]).values()].map((events) =>
      events
        .map((e) => [p.repo, ...e.slice(1)].join(","))
        .sort()
        .join("|"),
    ),
  );
  assert.deepEqual([...seen.values()].map((xs) => xs.sort().join("|")).sort(), expected.sort());
}

// Check one disjoint partition. Later models and slices can reuse PRs from
// this partition, so only count the first copy of each evaluation cohort.
function checkScores(directory) {
  const seen = new Set(),
    projects = new Set();
  const original = json("defects");
  const groups = {
    development: [...original.filter((p) => !p.selection.openclaw), ...json("defects-reserve")],
    openclaw: original.filter((p) => p.selection.openclaw),
  };
  for (const key of [
    "independent",
    "validation",
    "confirmation",
    "panel",
    "replication",
    "overflow",
    "triples",
  ])
    groups[key] = json("defects-" + key);
  for (const name of patchSamples) groups[name] = json("defects-" + name);
  const mature = [];
  const cutoff = Date.parse("2026-01-01T00:00:00Z");
  const load = (path) => JSON.parse(gunzipSync(readFileSync(path))).flatMap((f) => f.rows);
  // Both queues use the same history. Filtering to a later year must not
  // reset the vocabulary or include any future change in a prior count.
  function checkHistory(key, rows, annual) {
    const inputs = (name) =>
      JSON.parse(gunzipSync(readFileSync(join(directory, name + "-history.json.gz"))));
    const depth = new Map();
    const all = inputs(key);
    const dated = inputs(key + "2026");
    assert.equal(all.length, rows.length);
    assert.equal(dated.length, annual.length);
    let j = 0;
    for (const [i, r] of rows.entries()) {
      const n = depth.get(r.repo) ?? 0;
      depth.set(r.repo, Math.min(n + 1, 128));
      const verify = (record) => {
        const [sha, count, clipped, ...scores] = record;
        assert.equal(sha, r.commit);
        assert.equal(count, n);
        assert.equal(typeof clipped, "boolean");
        assert.equal(scores.length, Object.keys(past.full).length);
        assert(scores.every(Number.isFinite));
      };
      verify(all[i]);
      if (r.time >= cutoff) {
        assert.equal(annual[j].commit, r.commit);
        verify(dated[j]);
        assert.equal(dated[j][2], all[i][2]);
        j++;
      }
    }
    assert.equal(j, dated.length);
  }
  // The independently re-tokenized patch must reproduce the baseline
  // and all six fixed rules must be identical on overlapping rows.
  function checkEdits(key, rows, annual) {
    const readEdits = (suffix) =>
      JSON.parse(gunzipSync(readFileSync(join(directory, key + suffix + "-edits.json.gz"))));
    const full = readEdits(""),
      part = readEdits("2026");
    assert.equal(full.length, rows.length);
    assert.equal(part.length, annual.length);
    let j = 0;
    for (const [i, a] of full.entries()) {
      assert.equal(a.length, 12);
      assert.equal(a[0], rows[i].commit);
      assert.equal(a[1], rows[i].scores.tokenRisk);
      assert.equal(a[2], rows[i].scores.lines);
      assert(a.slice(3, 9).every(Number.isFinite));
      assert(a.slice(9).every((v) => Number.isSafeInteger(v) && v >= 0));
      assert.equal(a[8], 0.5 * Math.log1p(a[9]) + 0.5 * Math.log1p(a[10]) + 0.25 * Math.log1p(a[11]));
      if (rows[i].time >= cutoff) {
        const b = part[j];
        assert.equal(a[0], b[0]);
        assert.equal(b[1], annual[j].scores.tokenRisk);
        assert.equal(b[2], annual[j].scores.lines);
        assert.deepEqual(a.slice(2), b.slice(2));
        j++;
      }
    }
    assert.equal(j, part.length);
  }
  for (const [key, pins] of Object.entries(groups)) {
    const expected = new Map();
    for (const p of pins) {
      const n = selection(p).size,
        linked = new Set(p.outcomes.map((e) => e[0])).size;
      const entry = expected.get(p.repo) ?? [0, 0];
      entry[0] += n;
      entry[1] += linked;
      expected.set(p.repo, entry);
    }
    const rows = load(join(directory, key + ".json.gz"));
    const recent = new Map();
    for (const r of rows) {
      assert.match(r.commit, /^[a-f0-9]{40}$/);
      assert(!seen.has(r.commit), "Repeated SHA " + r.commit);
      seen.add(r.commit);
      projects.add(r.repo);
      const b = expected.get(r.repo);
      assert(b, "Unexpected project " + r.repo);
      assert.equal(typeof r.positive, "boolean");
      b[0]--;
      if (r.positive) b[1]--;
      assert(Number.isSafeInteger(r.time));
      if (["confirmation", "panel", "replication"].includes(key) && r.time + 30 * 86400000 < cutoff)
        mature.push(r);
      if (patchSamples.includes(key)) {
        const e = linked.get(r.commit);
        assert.equal(r.positive, !!e);
        assert.equal(r.product, e?.product ?? false);
        if (e) {
          assert.equal(e.repo, r.repo);
          assert.equal(e.sample, key);
          for (const t of e.times) assert(t > r.time && t <= r.time + 30 * 86400000);
          linked.delete(r.commit);
        }
        for (const name of Object.keys(fits.full)) assert(Number.isFinite(r.scores[name]));
      }
      if (r.time >= cutoff) recent.set(r.commit, [r.repo, r.time, r.positive, r.product]);
    }
    for (const [name, value] of expected) assert.deepEqual(value, [0, 0], "Counts for " + name);
    const dated = join(directory, key + "2026.json.gz");
    if (patchSamples.includes(key)) assert(existsSync(dated));
    if (existsSync(dated)) {
      const annual = load(dated);
      if (patchSamples.includes(key)) {
        checkHistory(key, rows, annual);
        checkEdits(key, rows, annual);
      }
      for (const r of annual) {
        assert.deepEqual(recent.get(r.commit), [r.repo, r.time, r.positive, r.product]);
        recent.delete(r.commit);
      }
      assert.equal(recent.size, 0, "Incomplete annual slice of " + key);
    }
  }
  if (includeRenewed) {
    const refs = json("renew-references");
    const clocks = json("renew-merge-times");
    const pins = json("defects-renew");
    assert.deepEqual(
      Object.keys(refs),
      pins.map((p) => p.repo),
    );
    assert.deepEqual(Object.keys(clocks), Object.keys(refs));
    const fileDigest = createHash("sha256")
      .update(readFileSync(join(directory, "sequence-weights.json"), "utf8").replaceAll("\r\n", "\n"))
      .digest("hex");
    assert.equal(fileDigest, json("renew-analysis").windows.sha256);
    // One project at a time. Verify actual IDs across all studies, exact
    // mapping of follow-ups to landing positions and clock/mention digests.
    for (const p of pins) {
      const target = join(directory, "renew-ranks", p.digest + ".json.gz");
      const rows = JSON.parse(gunzipSync(readFileSync(target)));
      const indices = [...selection(p)].sort((a, b) => a - b);
      const links = Map.groupBy(p.outcomes, (e) => e[0]);
      const [ids, mask] = refs[p.repo];
      const [clock, offsets] = clocks[p.repo];
      assert.equal(rows.length, indices.length);
      assert.equal(rows.length, offsets.length);
      assert.equal(rows.length, mask.length);
      assert.match(mask, /^[012]+$/);
      const digests = [createHash("sha256"), createHash("sha256")];
      projects.add(p.repo);
      for (const [i, r] of rows.entries()) {
        assert.equal(r.repo, p.repo);
        assert.match(r.commit, /^[a-f0-9]{40}$/);
        assert(!seen.has(r.commit), "Repeated SHA " + r.commit);
        seen.add(r.commit);
        assert(Number.isSafeInteger(r.time) && Number.isSafeInteger(offsets[i]));
        digests[0].update(r.commit);
        digests[1].update(r.commit + ":" + r.time + "\n");
        assert.equal(r.depth, Math.min(i, 128));
        assert(Object.values(r.scores).every(Number.isFinite));
        for (const k of [
          "tokenRules",
          "tokenBaseline",
          "tokenChanges",
          "bpeHistory",
          "tfidfHistory",
          "rawBpe",
        ])
          assert(Object.hasOwn(r.scores, k));
        const e = linked.get(r.commit);
        const events = links.get(indices[i]) ?? [];
        assert.equal(r.positive, events.length > 0);
        assert.equal(r.positive, !!e);
        assert.equal(
          r.product,
          events.some((o) => o[1] === "product"),
        );
        if (e) {
          assert.notEqual(mask[i], "0");
          assert.equal(e.sample, "renew");
          assert.equal(e.repo, p.repo);
          assert.equal(e.product, r.product);
          assert.deepEqual(e.sources.sort(), events.map((o) => o.slice(1).join(",")).sort());
          for (const t of e.times) assert(t > r.time && t <= r.time + 30 * 86400000);
          linked.delete(r.commit);
        }
      }
      assert.deepEqual(
        digests.map((h) => h.digest("hex")),
        [ids, clock],
        p.repo,
      );
    }
  }
  assert.equal(linked.size, 0);
  const early = fits.mature.tokenRisk;
  assert.deepEqual(
    [early.training, early.cases, early.projects],
    [mature.length, mature.filter((r) => r.positive).length, new Set(mature.map((r) => r.repo)).size],
  );
  console.log("Verified", seen.size, "distinct commits across", projects.size, "repositories.");
}
if (process.argv[2]) checkScores(process.argv[2]);
