// Replay the same pinned landings in separate processes. Only the built
// checker is loaded. All target inputs are read as data using local Git.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, mkdirSync, writeFileSync, cpSync, existsSync } from "node:fs";
import { arch, platform, release, cpus } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const load = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const moduleAt = (dir, name) => import(pathToFileURL(join(dir, name + ".js")).href);

function inventory(dir) {
  const files = readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .sort();
  assert(files.includes("audit-cli.js"));
  return sha(JSON.stringify(files.map((f) => [f.replaceAll("\\", "/"), sha(readFileSync(join(dir, f)))])));
}

// The benchmark keeps compact, source-free references to each disagreement.
// Compare occurrences, including status and confidence changes, even when the
// overall number of findings or blockers stays the same.
export function compareReports(baseline, candidate) {
  const changes = [];
  const compareReview = !!baseline.review && !!candidate.review;
  const transitions = {
    lostLastBlocker: [],
    gainedFirstBlocker: [],
    lostLastOutstanding: [],
    gainedFirstOutstanding: [],
  };
  function snapshot(report, i) {
    const { commit, findings, counts } = report.commits[i];
    const blockers = findings.filter((f) => f.severity === "blocking");
    const rank = compareReview ? report.review.ranked.findIndex((r) => r.commit === commit) : -1;
    const state = {
      blocking: blockers.length,
      outstanding: blockers.filter((f) => f.status === "outstanding").length,
      incomplete: counts.incomplete,
      tests: counts.net.tests,
      assertions: counts.assertions,
      concentratedFiles: counts.concentrated.length,
      rank: rank < 0 ? null : rank + 1,
      contextual: compareReview && report.review.contextual.some((r) => r.commit === commit),
    };
    const items = new Map();
    for (const { id, kind, severity, status, review } of findings) {
      const item = {
        id,
        kind,
        severity,
        status,
        confidence: review?.confidence,
        classification: review?.classification,
      };
      const key = JSON.stringify(item);
      const entry = items.get(key) ?? { ...item, occurrences: 0 };
      entry.occurrences++;
      items.set(key, entry);
    }
    return { commit, state, items };
  }
  function difference(a, b) {
    const delta = [];
    for (const [key, item] of a.items) {
      const occurrences = item.occurrences - (b.items.get(key)?.occurrences ?? 0);
      if (occurrences > 0) delta.push({ ...item, occurrences });
    }
    return delta;
  }
  assert.equal(baseline.commits.length, candidate.commits.length);
  for (let i = 0; i < baseline.commits.length; i++) {
    const a = snapshot(baseline, i),
      b = snapshot(candidate, i);
    const { commit, state: before } = a,
      { state: after } = b;
    assert.equal(commit, b.commit, "Mismatched landing order");
    if (before.blocking && !after.blocking) transitions.lostLastBlocker.push(commit);
    if (!before.blocking && after.blocking) transitions.gainedFirstBlocker.push(commit);
    if (before.outstanding && !after.outstanding) transitions.lostLastOutstanding.push(commit);
    if (!before.outstanding && after.outstanding) transitions.gainedFirstOutstanding.push(commit);
    const removed = difference(a, b),
      added = difference(b, a);
    if (added.length || removed.length || !isDeepStrictEqual(before, after))
      changes.push({ commit, before, after, removed, added });
  }
  return { ...transitions, changes };
}

export function medians(samples) {
  return Object.fromEntries(
    Object.keys(samples[0]).map((key) => {
      const sorted = samples.map((s) => s[key]).sort((a, b) => a - b);
      const i = Math.floor(sorted.length / 2);
      return [key, sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2];
    }),
  );
}

export function passOrder(repeats) {
  assert(Number.isSafeInteger(repeats) && repeats >= 1, "--repeats requires a positive integer");
  return Array.from({ length: repeats }, (_, i) =>
    i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"],
  );
}

async function run({ build, repo, pin, profile, output, review, targets }) {
  const { audit } = await moduleAt(build, "audit/report");
  const { parseAttribution } = await moduleAt(build, "audit/attribution");
  const { auditWindow } = await moduleAt(build, "audit/history");
  const window = auditWindow(pin);
  // maxRSS is the cumulative high-water mark for this worker, excluding Git.
  // Keep disk writes and digest checks outside the timed sections.
  const timings = {};
  function measure(name, fn) {
    const start = performance.now();
    const value = fn();
    timings[name] = performance.now() - start;
    return value;
  }
  const result = measure("scanMs", () =>
    audit(
      repo,
      pin.head,
      window,
      profile.protect,
      { attribution: parseAttribution({}) },
      { unprotect: profile.unprotect },
    ),
  );
  timings.scanPeakKiB = process.resourceUsage().maxRSS;
  const commits = result.commits.map((c) => c.commit);
  assert.equal(result.endpoints.base, pin.after);
  assert.equal(result.endpoints.head, pin.head);
  assert.equal(result.endpoints.gaps, false);
  const measurement = {
    ruleset: result.factories.ruleset,
    profileDigest: profile.profileDigest,
    commits,
    mode: review ? "review" : "audit",
    findings: result.summary.all.introduced,
    blocked: result.summary.blocked,
    skipped: result.summary.skipped,
  };
  let sheet;
  if (review) {
    assert.equal(result.profileDigest, profile.profileDigest);
    const { weeklyReview } = await moduleAt(build, "audit/review");
    const { sample } = await moduleAt(build, "audit/evaluation");
    const { trackOutcomes } = await moduleAt(build, "audit/outcomes");
    result.after = pin.after;
    const start = performance.now();
    result.review = weeklyReview(
      result,
      repo,
      { ...window, after: pin.after },
      { top: 10, github: pin.repo, previousAfter: pin.previousAfter },
      (head, w) =>
        measure("previousMs", () =>
          audit(repo, head, w, profile.protect, undefined, { unprotect: profile.unprotect }),
        ),
    );
    timings.reviewMs = performance.now() - start - timings.previousMs;
    assert.equal(result.review.previous?.base, pin.previousAfter);
    assert.equal(result.review.previous?.head, pin.after);
    timings.reviewPeakKiB = process.resourceUsage().maxRSS;
    result.outcomes = measure("outcomesMs", () =>
      trackOutcomes(repo, pin.head, window, result.commits, { days: 30, git: true }),
    );
    sheet = measure("worksheetMs", () => sample(result, targets));
    Object.assign(measurement, {
      ranked: result.review.ranked.length,
      contextual: result.review.contextual.length,
      recent: result.review.eligible.slice(0, 10),
      shortlist: result.review.ranked.map((e) => e.commit),
      worksheet: sheet.rows.length,
      pending: result.outcomes.excluded.pending,
      unattributed: result.factories.coverage.total - result.factories.coverage.attributed,
      current: result.review.current,
      previous: result.review.previous,
    });
  }
  const { htmlReport } = await moduleAt(build, "audit/html");
  const json = measure("jsonMs", () => JSON.stringify(result));
  const html = measure("htmlMs", () => htmlReport(result, pin.repo));
  timings.peakKiB = process.resourceUsage().maxRSS;
  Object.assign(measurement, {
    jsonBytes: Buffer.byteLength(json),
    htmlBytes: Buffer.byteLength(html),
    reportDigest: sha(json),
    htmlDigest: sha(html),
    ...(sheet && { worksheetDigest: sha(JSON.stringify(sheet, null, 2) + "\n") }),
  });
  if (output) {
    writeFileSync(output + ".json", json, { flag: "wx" });
    writeFileSync(output + ".html", html, { flag: "wx" });
    if (sheet) save(output + ".worksheet.json", sheet);
  }
  return { measurement, timings };
}

async function main() {
  const str = { type: "string" };
  const { values: v } = parseArgs({
    options: {
      baseline: str,
      candidate: str,
      output: str,
      targets: str,
      repeats: str,
      profile: str,
      plan: str,
      repo: { ...str, multiple: true },
    },
  });
  assert(
    v.baseline && v.output && v.targets && v.repo,
    "Supply --baseline DIST --output NEW_DIR --targets FILE and --repo DIR for each repository in plan order",
  );
  const plan = load(v.plan ?? "docs/p1-windows.json");
  const order = passOrder(Number(v.repeats ?? 2));
  assert.equal(plan.length, v.repo.length);
  const dir = resolve(v.output);
  const targets = load(v.targets);
  const builds = { baseline: resolve(v.baseline, "src"), candidate: resolve(v.candidate ?? "dist", "src") };
  const { loadProfile } = await moduleAt(builds.candidate, "evidence/profile");
  const profiles = v.repo.map((repo) => loadProfile(repo, v.profile));
  mkdirSync(dir);
  const environment = {
    node: process.version,
    git: execFileSync("git", ["--version"], { encoding: "utf8" }).trim(),
    system: [platform(), arch(), release()],
    cpu: cpus()[0]?.model,
    lock: sha(readFileSync("package-lock.json")),
  };
  const versions = {};
  for (const [tag, path] of Object.entries(builds)) {
    const snapshot = join(dir, "builds", tag);
    versions[tag] = inventory(path);
    cpSync(path, snapshot, { recursive: true });
    assert.equal(inventory(snapshot), versions[tag]);
    builds[tag] = snapshot;
  }
  save(join(dir, "targets.json"), targets);
  // P0 has no review modules. Its scan remains comparable to the candidate,
  // but only a P1 or newer baseline can compare full report costs and ranks.
  const reviewBaseline = existsSync(join(builds.baseline, "audit/review.js"));
  const setup = {
    versions,
    targets: sha(JSON.stringify(targets)),
    environment,
    plan,
    profiles,
    order,
    reviewBaseline,
  };
  save(join(dir, "freeze.json"), setup);
  const records = [];
  for (const [i, pin] of plan.entries()) {
    const repo = resolve(v.repo[i]);
    assert(/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(pin.repo));
    for (const key of ["after", "previousAfter", "head"]) assert(/^[a-f0-9]{40}$/.test(pin[key]));
    const project = pin.repo.replace("/", "-");
    const pair = { repo: pin.repo };
    const passes = { baseline: [], candidate: [] };
    for (const [pass, tags] of order.entries())
      for (const tag of tags) {
        const build = builds[tag];
        const output = join(dir, project + "." + tag);
        const data = {
          repo,
          build,
          output: pass === 0 ? output : undefined,
          profile: profiles[i],
          pin,
          targets,
          review: tag === "candidate" || reviewBaseline,
        };
        const raw = execFileSync(process.execPath, [import.meta.filename, "worker"], {
          input: JSON.stringify(data),
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        });
        assert.equal(inventory(build), versions[tag]);
        const { measurement, timings } = JSON.parse(raw);
        if (!pass) pair[tag] = measurement;
        else
          assert.equal(
            sha(JSON.stringify(measurement)),
            sha(JSON.stringify(pair[tag])),
            "Replay output changed between passes",
          );
        passes[tag].push(timings);
        console.log(
          project,
          tag,
          pass + 1,
          measurement.commits.length + " commits",
          Math.round(timings.scanMs) + " ms",
        );
      }
    assert.deepEqual(pair.baseline.commits, pair.candidate.commits);
    for (const [tag, samples] of Object.entries(passes)) {
      const median = medians(samples);
      Object.assign(pair[tag], {
        passes: samples,
        median,
        wallMs: median.scanMs,
        peakKiB: median.scanPeakKiB,
      });
    }
    const report = (tag) => load(join(dir, project + "." + tag + ".json"));
    const { changes, ...transitions } = compareReports(report("baseline"), report("candidate"));
    const file = project + ".changes.json";
    save(join(dir, file), { ...transitions, changes });
    pair.diff = { file, changedCommits: changes.length, ...transitions };
    records.push(pair);
  }
  save(join(dir, "manifest.json"), { ...setup, records });
}
if (import.meta.main) {
  if (process.argv[2] === "worker") console.log(JSON.stringify(await run(load(0))));
  else await main();
}
