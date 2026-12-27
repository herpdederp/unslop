import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs, isDeepStrictEqual } from "node:util";
import {
  auditWindow,
  auditInstant,
  commitTime,
  resolveHead,
  revisionWindow,
} from "../dist/src/audit/history.js";
import { auditCache } from "../dist/src/audit/cache.js";
import { outcomeOptions } from "../dist/src/audit/outcomes.js";
import { loadProfile, requireExternal } from "../dist/src/evidence/profile.js";
import { LineError, requireThat } from "../dist/src/core.js";
import { temporary } from "../dist/src/source.js";
import { indexHistory, selectCases, summarize } from "./feedback-data.mjs";
import { renderFeedback } from "./feedback-html.mjs";

const usage = `node scripts/feedback.mjs --repo DIR [--out NEW_DIRECTORY] [--compare] [--warm] [--flow [--no-survival]]
  [--head REV] [--since 7d | --from DATE [--to DATE] | --after SHA] [--top 20]
  [--profile FILE] [--protect GLOB ...] [--factory-map FILE] [--github-prs FILE]
  [--ci-records FILE] [--outcomes FILE | --git-outcomes] [--follow-up-days N] [--compare-from DATE]

Runs locally against a trusted Git checkout or bare repository. Uses first-parent history
and known agent mappings. --compare uses the earlier checker bundled in the offline kit.
--flow measures debt, test changes and 7, 14 and 30 day line survival on the current build.
--no-survival skips line history and rework analysis while keeping the other flow measurements.
Choose an older date range with a later head for follow-up.
--warm repeats the current audit with a temporary cache. The default output directory
is ./unslop-feedback. Keep review.html private. Inspect summary.json before sharing.`;

function options() {
  const value = { type: "string" },
    flag = { type: "boolean" };
  return parseArgs({
    options: {
      repo: value,
      out: value,
      head: value,
      after: value,
      since: value,
      from: value,
      to: value,
      top: value,
      profile: value,
      protect: { ...value, multiple: true },
      "factory-map": value,
      "github-prs": value,
      "ci-records": value,
      outcomes: value,
      "git-outcomes": flag,
      "follow-up-days": value,
      "compare-from": value,
      compare: flag,
      warm: flag,
      flow: flag,
      "no-survival": flag,
      help: { ...flag, short: "h" },
    },
  }).values;
}

function pinnedRange(repo, v) {
  if (v.after !== undefined) {
    requireThat(
      [v.from, v.to, v.since].every((x) => x === undefined),
      "choose-after-or-time-window",
    );
    return revisionWindow(repo, v.head ?? "HEAD", v.after);
  }
  const tip = resolveHead(repo, v.head ?? "HEAD");
  const window = auditWindow(
    { ...v, since: v.since ?? (v.from === undefined ? "7d" : undefined) },
    commitTime(repo, tip) * 1000,
  );
  return { tip, window };
}

// A separate process per pass keeps peak RSS and cache timings independent.
// Only small derived records travel through the private pipe. Do not serialize
// or save the full history as a single JSON string.
function run(label, request) {
  console.error("[feedback] " + label);
  const result = spawnSync(process.execPath, [import.meta.filename, "--worker"], {
    input: JSON.stringify(request),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });
  requireThat(result.status === 0, "audit-pass-failed");
  return JSON.parse(result.stdout);
}

const read = (path) =>
  path === undefined ? undefined : JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));

async function worker() {
  const { repo, tip, window, profile, top, v, baseline, previous, cachePath } = read(0);
  const root = baseline ? "../baseline/src/audit/" : "../dist/src/audit/";
  const { audit } = await import(root + "report.js");
  const { parseAttribution } = await import(root + "attribution.js");
  const { shortlist } = await import(root + "review.js");
  const started = performance.now();
  const attribution = parseAttribution(
    baseline ? {} : (read(v["factory-map"]) ?? {}),
    {
      knownAgents: true,
      ...(!baseline && { ci: read(v["ci-records"]), github: read(v["github-prs"]) }),
    },
    profile.policyCleanup.labels,
  );
  const outcomes =
    !baseline && (v.outcomes !== undefined || v["git-outcomes"])
      ? outcomeOptions(v["follow-up-days"], !!v["git-outcomes"], read(v.outcomes))
      : undefined;
  const split = v["compare-from"] === undefined ? undefined : auditInstant(v["compare-from"]);
  requireThat(
    split === undefined || (split > window.from && split <= window.to),
    "invalid-comparison-date",
  );
  let cacheHits = 0,
    last = 0;
  const report = audit(
    repo,
    tip,
    window,
    profile.protect,
    { attribution, outcomes, split },
    {
      ...profile,
      flow: !baseline && v.flow,
      survival: !v["no-survival"],
      flowDetails: false,
      cache: cachePath ? auditCache(repo, cachePath) : undefined,
      progress(stage, done, total, cached) {
        if (stage === "evidence") cacheHits = cached;
        if (stage === "source" && (!done || done === total || performance.now() - last > 5000)) {
          last = performance.now();
          console.error("[feedback] Initial source index · " + done + "/" + total + " files");
        }
        if (stage === "survival" && (!done || done === total || performance.now() - last > 5000)) {
          last = performance.now();
          console.error("[feedback] Line survival · " + done + "/" + total + " files");
        }
        if (stage === "evidence" && (done === total || !done || performance.now() - last > 5000)) {
          last = performance.now();
          console.error("[feedback] " + done + "/" + total + " landings · " + cached + " cached");
        }
      },
    },
  );
  const review = shortlist(report, top);
  const seconds = Number(((performance.now() - started) / 1000).toFixed(3));
  const peakMiB = Math.ceil(process.resourceUsage().maxRSS / 1024);
  const stats = { ...summarize(report, review), seconds, peakMiB, cacheHits };
  if (baseline) return { stats, history: indexHistory(report.commits) };
  const selected = selectCases(report.commits, review, previous, top);
  const fingerprint = createHash("sha256");
  let bytes = 0;
  for (const c of report.commits) {
    const row = JSON.stringify(c);
    bytes += Buffer.byteLength(row);
    fingerprint.update(row).update("\n");
  }
  stats.commitJsonBytes = bytes;
  if (report.flow) fingerprint.update(JSON.stringify(report.flow));
  return { stats, ...selected, fingerprint: fingerprint.digest("hex") };
}

function outputDirectory(repo, name) {
  const path = resolve(name);
  const parent = realpathSync.native(dirname(path));
  requireExternal(repo, parent, "output-must-be-outside-repository");
  const dest = join(parent, basename(path));
  requireThat(!existsSync(dest), "choose-a-new-output-directory");
  return dest;
}

function main() {
  const v = options();
  if (v.help) return console.log(usage);
  requireThat(v.repo?.trim(), "specify-repo");
  requireThat(!v["no-survival"] || v.flow, "no-survival-requires-flow");
  const repo = resolve(v.repo);
  const top = Number(v.top ?? 20);
  requireThat(Number.isInteger(top) && top >= 1 && top <= 100, "choose-top-1-to-100");
  requireThat(
    v["follow-up-days"] === undefined || v.outcomes !== undefined || v["git-outcomes"],
    "supply-outcomes",
  );
  const dest = outputDirectory(repo, v.out ?? "unslop-feedback");
  const { tip, window } = pinnedRange(repo, v);
  const profile = loadProfile(repo, v.profile, v.protect);
  const request = { repo, tip, window, profile, top, v };
  const hasBuilds = existsSync(new URL("../builds.json", import.meta.url));
  requireThat(!v.compare || hasBuilds, "compare-needs-the-offline-kit");
  const earlier = v.compare ? run("Earlier checker", { ...request, baseline: true }) : null;
  const cache = v.warm ? temporary("feedback-cache") : null;
  try {
    const pass = { ...request, previous: earlier?.history, cachePath: cache?.path };
    const current = run("Current checker", pass);
    let warm = null;
    if (cache) {
      const repeat = run("Warm replay", pass);
      const { seconds, peakMiB, cacheHits } = repeat.stats;
      warm = { seconds, peakMiB, cacheHits };
      requireThat(
        isDeepStrictEqual({ ...current, stats: { ...current.stats, ...warm } }, repeat),
        "warm-replay-mismatch",
      );
    }
    const summary = {
      schema: 1,
      top,
      settings: {
        flow: !!v.flow,
        ...(v.flow && { survival: !v["no-survival"] }),
        profile: v.profile !== undefined,
        protect: !!profile.protect.length,
        ci: v["ci-records"] !== undefined,
        customMap: v["factory-map"] !== undefined,
        github: v["github-prs"] !== undefined,
        gitOutcomes: !!v["git-outcomes"],
        externalOutcomes: v.outcomes !== undefined,
      },
      current: current.stats,
      baseline: earlier?.stats ?? null,
      warm,
      comparison: current.comparison,
      sample: current.sample,
    };
    const range = {
      head: tip,
      from: new Date(window.from * 1000).toISOString(),
      to: new Date(window.to * 1000).toISOString(),
      after: window.after,
    };
    const html = renderFeedback(summary, current.cases, range);
    mkdirSync(dest, { mode: 0o700 });
    const save = (file, content) => writeFileSync(join(dest, file), content, { flag: "wx", mode: 0o600 });
    save("review.html", html);
    save("summary.json", JSON.stringify(summary, null, 2) + "\n");
    console.log("Private review · " + join(dest, "review.html"));
    console.log("Aggregate counts · " + join(dest, "summary.json"));
    console.log("Review the counts before sharing. Nothing was uploaded.");
  } finally {
    cache?.close();
  }
}

try {
  if (process.argv[2] === "--worker") process.stdout.write(JSON.stringify(await worker()));
  else main();
} catch (error) {
  const failure =
    error instanceof LineError || error.name === "LineError"
      ? error.code
      : error.code?.startsWith("ERR_PARSE_ARGS")
        ? "invalid-options"
        : "check-inputs-and-local-git-history";
  console.error("[feedback] " + failure);
  if (process.argv[2] !== "--worker") console.error(usage);
  process.exitCode = 2;
}
