// Measure complete reviews in fresh Node processes. No target code is loaded.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { auditCache } from "../dist/src/audit/cache.js";
import { audit } from "../dist/src/audit/report.js";
import { precedingBase, revisionWindow } from "../dist/src/audit/history.js";
import { weeklyReview } from "../dist/src/audit/review.js";
import { summaryReport } from "../dist/src/audit/summary.js";
import { parseAttribution } from "../dist/src/audit/attribution.js";
import { outcomeOptions } from "../dist/src/audit/outcomes.js";
import { requireExternal } from "../dist/src/evidence/profile.js";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const save = (path, data) =>
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });

export function benchmarkOutput(repo, output) {
  const dest = resolve(output);
  const out = join(realpathSync.native(dirname(dest)), basename(dest));
  requireExternal(repo, out, "benchmark-output-must-be-external");
  return out;
}

export function bounds(repo, tip, period, advance) {
  assert.match(tip, /^[0-9a-f]{40}$/);
  assert(Number.isSafeInteger(period) && period > 0 && period <= 100000, "invalid period");
  assert(Number.isSafeInteger(advance) && advance > 0 && advance <= period, "invalid advance");
  function at(offset) {
    const head = precedingBase(repo, tip, offset);
    const after = precedingBase(repo, tip, offset + period);
    const previousAfter = precedingBase(repo, tip, offset + 2 * period);
    assert(head && after && previousAfter, "insufficient first-parent history");
    return { head, after, previousAfter };
  }
  return { initial: at(advance), shifted: at(0) };
}

function measure({ repo, pin, period, directory }) {
  const start = performance.now();
  const cache = directory ? auditCache(repo, directory) : undefined;
  const { tip, window } = revisionWindow(repo, pin.head, pin.after);
  const profile = { cache, progress: (s) => console.error(s) };
  // Like the CLI, request outcomes at scan time so audit collects changed-line counts.
  const factories = { attribution: parseAttribution({}), outcomes: outcomeOptions("30", true) };
  const report = audit(repo, tip, window, [], factories, profile);
  const audited = performance.now();
  const auditPeakKiB = process.resourceUsage().maxRSS;
  report.review = weeklyReview(
    report,
    repo,
    window,
    { top: 10, previousAfter: pin.previousAfter },
    (head, w) => audit(repo, head, w, [], undefined, profile),
  );
  const reviewed = performance.now();
  const reviewPeakKiB = process.resourceUsage().maxRSS;
  const compact = JSON.stringify(summaryReport(report));
  const full = JSON.stringify(report);
  const finished = performance.now();
  const peakKiB = process.resourceUsage().maxRSS;
  assert.equal(report.commits.length, period);
  assert.equal(report.review.previous?.commits, period);
  assert.equal(report.review.previous.base, pin.previousAfter);
  return {
    ruleset: report.ruleset,
    profileDigest: report.profileDigest,
    auditMs: audited - start,
    reviewMs: reviewed - audited,
    serializeMs: finished - reviewed,
    totalMs: finished - start,
    auditPeakKiB,
    reviewPeakKiB,
    peakKiB,
    mature: report.outcomes.overall.total,
    measuredSizes: report.outcomes.overall.sizeBaseline.measured,
    pending: report.outcomes.excluded.pending,
    fullBytes: Buffer.byteLength(full),
    compactBytes: Buffer.byteLength(compact),
    fullDigest: sha(full),
    compactDigest: sha(compact),
    cache: cache?.stats,
    validation: cache?.validation,
  };
}

export function checkRuns(runs, period, advance) {
  const n = 2 * period;
  for (const [name, hits] of [
    ["cold", 0],
    ["warm", n],
    ["incremental", n - advance],
  ]) {
    assert.equal(runs[name].cache.hits, hits, name + " hits");
    assert.equal(runs[name].cache.misses, n - hits, name + " misses");
  }
  for (const [name, run] of Object.entries(runs)) {
    const ref = name === "incremental" || name === "shifted" ? runs.shifted : runs.initial;
    for (const key of ["fullDigest", "compactDigest", "ruleset", "profileDigest"]) {
      assert.match(run[key], /^[a-f0-9]{64}$/);
      assert.equal(run[key], ref[key], name + " " + key);
    }
    assert.equal(run.ruleset, runs.initial.ruleset);
    assert.equal(run.profileDigest, runs.initial.profileDigest);
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--measure") {
    console.log(JSON.stringify(measure(JSON.parse(process.argv[3]))));
  } else {
    const str = { type: "string" };
    const { values: v } = parseArgs({
      options: { repo: str, head: str, period: str, advance: str, output: str },
    });
    assert(v.repo && v.output && v.head, "--repo DIR --head SHA --period N --advance N --output NEW_DIR");
    const repo = resolve(v.repo),
      out = benchmarkOutput(repo, v.output);
    const period = Number(v.period),
      advance = Number(v.advance);
    const pins = bounds(repo, v.head, period, advance);
    mkdirSync(out, { mode: 0o700 });
    const plan = {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      period,
      advance,
      pins,
    };
    save(join(out, "plan.json"), plan);
    const runs = {};
    for (const name of ["initial", "cold", "warm", "incremental", "shifted"]) {
      console.error("Benchmark " + name);
      const pin = ["incremental", "shifted"].includes(name) ? pins.shifted : pins.initial;
      const directory = name === "initial" || name === "shifted" ? undefined : join(out, "cache");
      const worker = { repo, pin, period, directory };
      const result = execFileSync(
        process.execPath,
        [fileURLToPath(import.meta.url), "--measure", JSON.stringify(worker)],
        {
          windowsHide: true,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      runs[name] = JSON.parse(result);
      save(join(out, name + ".json"), runs[name]);
    }
    checkRuns(runs, period, advance);
    save(join(out, "verified.json"), { ...plan, runs });
    console.log("Reports match for both windows. Verified measurements saved to " + out);
  }
}
