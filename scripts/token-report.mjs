// Build a portable, offline report using only public evidence and aggregate
// scores. No project sources, author data, or raw model inputs go in the page.
import { view } from "./token-view.mjs";
import { edits, addEdits } from "./token-edits.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { allocate } from "../dist/src/defect-model/effort.js";
import { byEffort, setupLines } from "../dist/src/priority/scorer.js";
import { interval } from "../dist/src/defect-model/paired.js";

const folder = process.argv[2] ?? "reports/token-defects";
const read = (part) => readFileSync(new URL(part, import.meta.url), "utf8");
const budget = [
  "5",
  "10",
  "balanced10",
  "20",
  "blockedSlots",
  "blocked",
  "balanced",
  "cap10",
  "cap25",
  "cap50",
  "weakened",
];
const tokenLabels = {
  tokenEdits: "Edit tokenizer · fixed rule",
  tokenPast: "History tokenizer",
  tokenRisk: "Patch tokenizer",
  tokenRules: "Unslop findings",
  tokenBaseline: "Volume + Unslop",
  tokenVolume: "Change + token counts",
  tokenContext: "Message, paths + volume",
  tokenLexical: "Without operations",
  tokenControl: "Context + Unslop",
  tokenCombined: "Patch tokenizer + Unslop",
  tokenCode: "Code + tests + volume",
  tokenSize: "Change size + file mix",
  tokenWithoutPatch: "History · context only",
  tokenWithoutHistoryCode: "History · no past code",
  tokenWithSizes: "History · count current patterns",
  tokenEditCount: "Edit rule · raw counts",
  tokenEditLength: "Edit rule · characters",
  tokenEditTests: "Edit rule · raw counts + test terms",
  tokenEditFresh: "Edit rule · omit code history",
  tokenEditOnly: "Edit units alone",
};
const labels = {
  ...tokenLabels,
  ...Object.fromEntries(
    Object.entries(tokenLabels).map(([key, value]) => [
      key.replace(/^token/, "cost"),
      value + " · by effort",
    ]),
  ),
  patterns: "Role triples",
  rawBpe: "BPE sequences",
  bpeCount: "BPE token count",
  bpeChars: "BPE input length",
  areaCharacters: "Triples · character control",
  areaTokens: "Triples · token count control",
  areaLines: "Triples · line control",
  intent: "Intent tokenizer",
  intentChars: "Intent · character control",
  intentCount: "Intent · token count control",
  intentPlain: "Edit patterns alone",
  intentSize: "Characters + message flags",
  combined: "Intent + Unslop",
  combinedChars: "Characters + Unslop",
  activity: "Operation tokenizer",
  activityChars: "Matched characters",
  activityCount: "Raw token count",
  activityLines: "Added lines by area",
  editPriority: "Replacement tokenizer",
  editCharacters: "Replacement control",
  changeModel: "Edits + findings",
  changeContext: "Change metadata + findings",
  contextModel: "Edits + surrounding code",
  contextBase: "Same model without tokens",
  baseline: "Size + findings",
  detectors: "Unslop findings",
  size: "Size model",
  lines: "Changed lines",
  blocked: "Unslop blocking queue",
  weakened: "Weakened tests",
  smallest: "Smallest change first",
  unranked: "Commit hash order",
};
const result = (name) => JSON.parse(readFileSync(join(folder, name + ".json"), "utf8"));

function evidence(study) {
  const map = new Map();
  const rows = read("../benchmarks/defects-" + study + "-review.csv")
    .trimEnd()
    .split(/\r?\n/);
  assert.equal(rows.shift(), '"repository","pr","sha","evidence","utc","class","basis"');
  for (const line of rows) {
    const cells = line
      .slice(1, -1)
      .split('","')
      .map((s) => s.replaceAll('""', '"'));
    assert.equal(cells.length, 7);
    const [repo, pr, sha, url, date, type, note] = cells;
    if (type === "uncertain") continue;
    assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
    assert.match(sha, /^[a-f0-9]{40}$/);
    assert.match(pr, /^\d+$/);
    assert.match(url, /^(?:(?:pull|issues)\/\d+|commit\/[a-f0-9]{40})$/);
    assert(["product", "other"].includes(type));
    const entry = map.get(sha) ?? { pr, repo, links: [] };
    assert.equal(entry.pr, pr);
    assert.equal(entry.repo, repo);
    entry.links.push([type, url, date, note]);
    map.set(sha, entry);
  }
  return map;
}
function select(sorted, mode, key) {
  if (["5", "10", "20"].includes(mode))
    return sorted.slice(0, Math.ceil((sorted.length * Number(mode)) / 100));
  if (mode === "balanced10") return allocate(sorted, 10, key).chosen;
  const limit = mode.startsWith("cap") ? Number(mode.slice(3)) : mode === "balanced" ? "blocked" : mode;
  return allocate(sorted, limit, mode === "balanced" ? key : undefined).chosen;
}

function withEffort(predictions, keys) {
  for (const group of Map.groupBy(predictions, (r) => r.repo).values()) {
    const setup = setupLines(group.map((r) => r.scores.lines));
    for (const { scores } of group)
      for (const key of keys)
        scores[key.replace(/^token/, "cost")] = byEffort(scores[key], scores.lines, setup);
  }
}
const pastKeys = ["tokenPast", "tokenWithoutPatch", "tokenWithoutHistoryCode", "tokenWithSizes"];
function addHistory(name, predictions) {
  const file = join(folder, name + "-history.json.gz");
  if (!existsSync(file)) return;
  const values = JSON.parse(gunzipSync(readFileSync(file)));
  const summary = result(name + "-history-summary");
  assert.equal(values.length, predictions.length);
  for (const [i, [sha, depth, clipped, ...scores]] of values.entries()) {
    const current = predictions[i];
    assert.equal(sha, current.commit);
    assert(Number.isSafeInteger(depth) && depth >= 0 && depth <= 128);
    assert.equal(typeof clipped, "boolean");
    assert.equal(scores.length, pastKeys.length);
    for (const [j, key] of pastKeys.entries()) {
      assert(Number.isFinite(scores[j]));
      current.scores[key] = scores[j];
    }
  }
  withEffort(predictions, pastKeys);
  return summary;
}

function studyData(name) {
  const source = name.replace(/2026$/, "");
  const entries = evidence(source);
  const report = result(name + "-summary");
  const limits = existsSync(join(folder, name + "-limits.json")) ? result(name + "-limits").report : null;
  const trace = existsSync(join(folder, source + "-trace.json")) ? result(source + "-trace") : null;
  const replacements = new Map();
  for (const { commit, repair, lines } of trace?.matches ?? []) {
    assert(entries.has(commit));
    assert.match(repair, /^[a-f0-9]{40}$/);
    assert(Number.isSafeInteger(lines) && lines > 0);
    if (!replacements.has(commit)) replacements.set(commit, []);
    replacements.get(commit).push([repair, lines]);
  }
  const predictions = JSON.parse(gunzipSync(readFileSync(join(folder, name + ".json.gz")))).flatMap(
    (f) => f.rows,
  );
  assert.equal(predictions.length, report.overall.total);
  const history = addHistory(name, predictions);
  const direct = existsSync(join(folder, name + "-edits-summary.json"))
    ? result(name + "-edits-summary")
    : null;
  if (direct) {
    addEdits(folder, name, predictions);
    withEffort(predictions, edits);
  }
  const reasons = existsSync(join(folder, name + "-reasons.json")) ? result(name + "-reasons") : null;
  if (reasons) {
    assert.equal(Object.keys(reasons).length, report.overall.cases);
    for (const r of predictions)
      if (r.positive) {
        const v = reasons[r.commit];
        assert.equal(v.score, r.scores.tokenRisk);
        assert.equal(v.lines, r.scores.lines);
        assert.equal(v.clipped, r.clipped);
        for (const count of [v.lines, v.files, v.operations, v.title, v.tests])
          assert(Number.isSafeInteger(count) && count >= 0);
        assert.equal(
          Object.values(v.effects).reduce((x, y) => x + y, 0),
          v.score,
        );
      }
  }
  const sidecar = join(folder, "priority-frequencies.json.gz");
  const extra = source === "priority" && existsSync(sidecar);
  const bpeKeys = ["rawBpe", "bpeCount", "bpeChars"];
  if (extra) {
    const measures = new Map(JSON.parse(gunzipSync(readFileSync(sidecar))));
    for (const { commit, scores } of predictions) {
      const row = measures.get(commit);
      for (const key of bpeKeys) {
        assert(Number.isFinite(row[key]));
        scores[key] = row[key];
      }
    }
  }
  const bpe = extra || source === "external" || source === "field" ? result(name + "-bpe").slots : null;
  // These are descriptive controls. Neither consumes the outcome labels.
  for (const { scores } of predictions) {
    scores.smallest = -scores.lines;
    scores.unranked = 0;
  }
  const keys = Object.keys(labels).filter((k) => Object.hasOwn(predictions[0].scores, k));
  // A positive safe integer holds 53 selection flags. Bitwise operators
  // would silently truncate the later methods to a 32-bit integer.
  assert(keys.length <= 53);
  const projects = [];
  const totals = budget.map(() => keys.map(() => [0, 0, 0, 0]));
  for (const [repo, rows] of Map.groupBy(predictions, (r) => r.repo)) {
    const cases = new Map();
    for (const row of rows) {
      assert.equal(row.positive, entries.has(row.commit));
      if (!row.positive) continue;
      const { pr, repo: owner, links } = entries.get(row.commit);
      assert.equal(owner, repo);
      assert.equal(
        row.product,
        links.some(([type]) => type === "product"),
      );
      for (const [, , date] of links) {
        const delay = Date.parse(date) - row.time;
        assert(delay > 0 && delay <= 30 * 86400000);
      }
      cases.set(row.commit, {
        time: row.time,
        pr,
        sha: row.commit,
        links,
        repairs: replacements.get(row.commit),
        reason: reasons?.[row.commit],
        units: row.editUnits,
        product: row.product,
        picks: budget.map(() => 0),
        work: [],
      });
    }
    const stats = budget.map(() => []);
    const spending = [];
    const sizes = rows.map((r) => r.scores.lines).sort((a, b) => a - b);
    const cap = sizes[Math.ceil(0.95 * rows.length) - 1];
    const cost = [
      sizes.reduce((n, x) => n + x, 0),
      rows.length,
      sizes.reduce((n, x) => n + Math.min(x, cap), 0),
    ];
    for (const [i, key] of keys.entries()) {
      const sorted = rows.toSorted(
        (a, b) => b.scores[key] - a.scores[key] || (a.commit < b.commit ? -1 : 1),
      );
      // Record the position of each linked case in each complete ranking.
      // Binary findings have no order within the flagged changes.
      if (key !== "blocked" && key !== "weakened") {
        // Include projects with no cases in the review costs. A threshold
        // stops at the last full PR before crossing it, with no skipping.
        const checkpoints = Array.from({ length: 4 }, () => []);
        spending[i] = checkpoints;
        let lines = 0,
          capped = 0;
        for (const [index, row] of sorted.entries()) {
          const previous = lines;
          lines += row.scores.lines;
          capped += Math.min(row.scores.lines, cap);
          const fraction = lines / (cost[0] || 1),
            opened = (index + 1) / rows.length;
          const shares = [fraction, opened, capped / (cost[2] || 1), (fraction + opened) / 2];
          for (const [j, points] of checkpoints.entries()) {
            while (points.length < 21 && points.length / 20 + Number.EPSILON * 4 < shares[j])
              points.push([index, previous]);
          }
          if (row.positive) cases.get(row.commit).work[i] = [lines, index + 1, capped];
        }
        for (const points of checkpoints) while (points.length < 21) points.push([rows.length, lines]);
      }
      for (const [j, mode] of budget.entries()) {
        const choice = select(sorted, mode, key);
        let lines = 0;
        const total = totals[j][i];
        for (const row of choice) {
          lines += row.scores.lines;
          if (row.positive) {
            cases.get(row.commit).picks[j] += 2 ** i;
            total[2]++;
            if (row.product) total[3]++;
          }
        }
        stats[j].push([choice.length, lines]);
        total[0] += choice.length;
        total[1] += lines;
      }
    }
    projects.push({ repo, n: rows.length, stats, cost, spending, cases: [...cases.values()] });
  }
  // Fail on any discrepancy between the displayed queues and the benchmark.
  for (const [j, mode] of budget.entries()) {
    for (const [i, key] of keys.entries()) {
      if (key === "smallest" || key === "unranked") continue;
      const paired =
        limits?.[mode === "balanced10" ? "balanced" : mode === "10" ? "slots" : mode.replace("cap", "")]
          ?.stats[key];
      if (paired && ["10", "balanced10", "cap10", "cap25", "cap50"].includes(mode))
        assert.deepEqual(
          totals[j][i],
          [paired.opened, paired.lines, paired.hits, paired.product],
          name + " " + key + " " + mode,
        );
      const supplement = pastKeys.includes(key.replace(/^cost/, "token"))
        ? history
        : edits.includes(key.replace(/^cost/, "token"))
          ? direct
          : null;
      if (supplement) {
        if (mode === "10" && key.startsWith("token")) {
          const m = supplement.slots.methods[key];
          assert.deepEqual(totals[j][i], [m.visits, m.lines, m.hits, m.product], key);
        }
        continue;
      }
      if (bpe && bpeKeys.includes(key)) {
        if (mode === "10") {
          const m = bpe.methods[key];
          assert.deepEqual(totals[j][i], [m.visits, m.lines, m.hits, m.product], key);
        }
        if (extra) continue;
      }
      let expected;
      if (["5", "10", "20"].includes(mode)) {
        const v = report.overall.methods[key].budgets[mode];
        expected = [v.n, v.lines, v.hits, report.subsets.product.methods[key].budgets[mode].hits];
      } else {
        const r =
          mode === "balanced10"
            ? report.balanced[10]
            : mode === "balanced"
              ? report.balanced.blocked
              : report.effort[mode.replace("cap", "")];
        const v = r.methods[key];
        if (v) expected = [v.n, v.used, v.hits, v.product];
      }
      if (expected) assert.deepEqual(totals[j][i], expected, name + " " + mode + " " + key);
    }
  }
  if (existsSync(join(folder, name + "-workload.json"))) {
    const work = result(name + "-workload");
    for (const [index, base] of ["lines", "visits", "winsorized"].entries()) {
      const check = work[base] ?? (base === "lines" ? work.overall : work.capped);
      for (const [key, { mean }] of Object.entries(check.methods)) {
        const i = keys.indexOf(key);
        if (i < 0 || mean == null) continue;
        const sum = projects
          .flatMap((p) => p.cases.map((c) => c.work[i][index] / (p.cost[index] || 1)))
          .reduce((x, y) => x + y, 0);
        assert(Math.abs(sum / check.cases - mean) < 1e-10, name + " full ranking " + key);
      }
    }
  }
  if (source === "priority" || source === "external" || source === "field") {
    const study = result(name + "-comparisons");
    for (const [label, basis] of [
      ["slots", 1],
      ["mixed", 3],
    ]) {
      const check = study[label];
      assert.equal(check.cases, report.overall.cases);
      const methods = { ...check.methods };
      if (history) for (const key of pastKeys) methods[key] = history[label].methods[key];
      if (direct) for (const key of edits) methods[key] = direct[label].methods[key];
      for (const [key, stats] of Object.entries(methods)) {
        const i = keys.indexOf(label === "mixed" ? key.replace(/^token/, "cost") : key);
        assert(i >= 0, "Unknown ranking " + key);
        let positions = 0,
          hits = 0,
          opened = 0,
          volume = 0;
        for (const p of projects) {
          const [n, l] = p.spending[i][basis][2];
          opened += n;
          volume += l;
          for (const c of p.cases) {
            const [lines, visits] = c.work[i];
            positions += basis === 1 ? visits / p.n : (visits / p.n + lines / (p.cost[0] || 1)) / 2;
            if (visits <= n) hits++;
          }
        }
        assert(Math.abs(positions / check.cases - stats.mean) < 1e-10, "Mean cost " + key);
        if (basis === 3)
          assert.deepEqual([hits, opened, volume], [stats.hits, stats.visits, stats.lines], key);
      }
    }
  }
  const locations = join(folder, name + "-locations-summary.json");
  let lines;
  if (existsSync(locations)) {
    const report = result(name + "-locations-summary");
    lines = {};
    for (const group of ["overall", "product"]) {
      const r = report[group];
      if (!r?.cases) continue;
      const methods = Object.entries(r.methods).map(([k, v]) => [k, v.budgets[10].found, v.budgets[10].n]);
      lines[group] = { cases: r.cases, methods };
    }
  }
  console.log(
    name,
    projects.length,
    "repositories,",
    predictions.length,
    "changes,",
    report.overall.cases,
    "linked",
  );
  if (trace && name === source) {
    const check = result(name + "-trace-summary").linked;
    assert.equal(check.cases, replacements.size);
    const cases = projects.flatMap((p) => p.cases).filter((c) => c.repairs);
    assert.equal(cases.length, check.cases);
    for (const [method, counts] of Object.entries(check.methods)) {
      const i = keys.indexOf(method);
      assert(i >= 0);
      const mask = 2 ** i;
      assert.equal(
        cases.filter((c) => Math.floor(c.picks[budget.indexOf("10")] / mask) % 2).length,
        counts.hits,
      );
    }
  }
  let tests;
  if (name === "field" && existsSync(join(folder, name + "-decision.json"))) {
    const data = result(name + "-decision");
    assert.equal(data.changes, predictions.length);
    assert.equal(data.cases, report.overall.cases);
    for (const [k, v] of Object.entries(data.totals.tokenEdits))
      assert.equal(v, limits.balanced.stats.tokenEdits[k]);
    tests = data.decision.map(({ keys: controls, result }) => ({
      result,
      rows: controls.map((key) => {
        const { hits, recall } = data.results[key];
        assert(keys.includes(key));
        assert.equal(hits, data.totals.tokenEdits.hits - limits.balanced.stats[key].hits);
        assert.deepEqual(recall, limits.balanced.comparisons["tokenEdits-" + key].recall);
        return { key, hits, recall };
      }),
    }));
  }
  return { keys, projects, lines, traced: !!trace, tests };
}
const series = {};
for (const source of [
  "field",
  "external",
  "priority",
  "triples",
  "overflow",
  "replication",
  "panel",
  "confirmation",
]) {
  for (const name of [source, source + "2026"]) {
    if (existsSync(join(folder, name + ".json.gz"))) series[name] = studyData(name);
  }
}
assert(Object.keys(series).length, "Run a token benchmark with a supported study first");
const data = JSON.stringify({ labels, budget, series }).replaceAll("<", "\\u003c");
const html = read("./token-report.html")
  .replace("/* INTERVAL */", () => interval.toString())
  .replace("/* DATA */", () => data)
  .replace("/* VIEW */", () => "(" + view.toString() + ")(document,interval)");
writeFileSync(join(folder, "index.html"), html);
