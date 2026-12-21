// Freeze the registered first-parent sample before any analysis. All Git
// reads are offline. Never print target source, findings or reviewer answers.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { audit } from "../dist/src/audit/report.js";
import { weeklyReview } from "../dist/src/audit/review.js";
import { revisionWindow } from "../dist/src/audit/history.js";
import { sample } from "../dist/src/audit/evaluation.js";
import { ruleset } from "../dist/src/audit/factories.js";
import { effectiveProfile, requireExternal } from "../dist/src/evidence/profile.js";
import { git } from "../dist/src/source.js";
import { sha256, gitSha, digest } from "../dist/src/core.js";

const root = resolve(import.meta.dirname, "..");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const save = (file, data) =>
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const directory = (path) => mkdirSync(path, { mode: 0o700 });
const count = 40;

export function nextWindow(repo, after, tip) {
  gitSha.parse(tip);
  revisionWindow(repo, tip, after); // Reject rewrites, side parents and missing shallow history.
  const rows = git(repo, [
    "--no-lazy-fetch",
    "rev-list",
    "--first-parent",
    "--reverse",
    after + ".." + tip,
    "--",
  ])
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean);
  if (rows.length < count) return { available: rows.length, needed: count - rows.length };
  const commits = rows.slice(0, count);
  return { after, head: commits.at(-1), commits };
}

function plan(repo, project, tip) {
  const pin = read(join(root, "docs/p1-windows.json")).find((p) => p.repo === project);
  assert(pin, "unknown study project");
  const selection = nextWindow(repo, pin.head, tip);
  if (!selection.head) return selection;
  const targets = {
    ...read(join(root, "docs/p1-targets.json")),
    lossHoldout: { after: pin.head, sampleSize: count },
  };
  return {
    project,
    tip,
    ...selection,
    targets,
    top: 10,
    followUpDays: 30,
    node: process.version,
    git: git(repo, ["--version"]).toString().trim(),
    ruleset: ruleset([]),
    profileDigest: effectiveProfile().profileDigest,
    sources: Object.fromEntries(
      [
        "scripts/prepare-holdout.mjs",
        "docs/evaluation.md",
        "package-lock.json",
        "dist/src/audit/evaluation.js",
      ].map((f) => [f, sha256(readFileSync(join(root, f)))]),
    ),
  };
}

export function blindPacket(report, targets, project) {
  assert.match(project, /^[\w.-]+\/[\w.-]+$/);
  const worksheet = sample(report, targets);
  const parents = new Map(report.commits.map((c) => [c.commit, c.parent]));
  const links = worksheet.rows.map(({ commit }) => {
    const parent = gitSha.parse(parents.get(commit));
    return "- [" + commit + "](https://github.com/" + project + "/compare/" + parent + "..." + commit + ")";
  });
  const guide = readFileSync(join(root, "docs/evaluation.md"), "utf8");
  function section(start, end) {
    const from = guide.indexOf(start);
    const to = guide.indexOf(end, from);
    assert(from >= 0 && to > from, "missing reviewer instructions");
    return guide.slice(from, to);
  }
  const rubric = section("## 3. Record", "## 4. Score");
  const losses = section("Both reviewers should fill", "The score reports false alarms");
  assert(rubric.includes("classification") && losses.includes("genuine-loss"));
  const instructions = [
    "# Independent review of " + project,
    "Work alone. Use only your own worksheet. Read the full first-parent diff and relevant context, including alternate coverage. Use only the two revisions as they stood at landing. Avoid later fixes, linked discussions, outcome evidence, scanner output, ranks and the other reviewer's answers. Record your actual review time per change. Leave undecidable changes unresolved. Return your completed worksheet to the coordinator.",
    rubric.trim().replace("## 3. Record", "## Record"),
    losses.trim(),
    "## Changes in worksheet order",
    "Each link compares a commit with its first parent. If GitHub truncates a diff, inspect the two revisions locally.",
    links.join("\n"),
    "",
  ].join("\n\n");
  return { worksheet, instructions };
}

function prepare(repo, out, record) {
  const p = record.plan;
  assert.equal(digest(p), record.planDigest, "study metadata changed");
  assert.deepEqual(plan(repo, p.project, p.tip), p, "study input or runtime changed");
  const { tip, window } = revisionWindow(repo, p.head, p.after);
  const report = audit(repo, tip, window);
  assert.deepEqual(
    report.commits.map((c) => c.commit),
    p.commits,
  );
  assert.equal(report.ruleset, p.ruleset);
  assert.equal(report.profileDigest, p.profileDigest);
  report.review = weeklyReview(report, repo, window, { top: p.top, github: p.project }, (sha, range) =>
    audit(repo, sha, range),
  );
  const packet = blindPacket(report, p.targets, p.project);
  const coordinator = join(out, "coordinator");
  directory(coordinator);
  save(join(coordinator, "audit.json"), report);
  save(join(coordinator, "targets.json"), p.targets);
  for (const who of ["reviewer-a", "reviewer-b"]) {
    const folder = join(out, who);
    directory(folder);
    save(join(folder, "worksheet.json"), packet.worksheet);
    save(join(folder, "README.md"), packet.instructions);
  }
  const last = Math.max(...report.commits.map((c) => Date.parse(c.committedAt)));
  const receipt = {
    study: packet.worksheet.study,
    planDigest: record.planDigest,
    landings: p.commits.length,
    sampled: packet.worksheet.rows.length,
    excluded: p.commits.length - packet.worksheet.rows.length,
    followUpThrough: new Date(last + p.followUpDays * 86400000).toISOString(),
  };
  save(join(coordinator, "receipt.json"), receipt);
  return receipt;
}

if (import.meta.main) {
  const str = { type: "string" };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: { repo: str, project: str, tip: str, output: str },
  });
  assert(positionals.length === 1 && v.repo && v.output, "freeze or prepare --repo DIR --output STUDY_DIR");
  const repo = resolve(v.repo),
    dest = resolve(v.output);
  if (positionals[0] === "freeze") {
    assert(v.project && v.tip, "freeze also requires --project OWNER/NAME --tip SHA");
    const out = join(realpathSync.native(dirname(dest)), basename(dest));
    requireExternal(repo, out, "study-output-must-be-external");
    const p = plan(repo, v.project, v.tip);
    if (p.needed) console.log(JSON.stringify(p));
    else {
      directory(out);
      const record = { frozenAt: new Date().toISOString(), plan: p, planDigest: digest(p) };
      save(join(out, "freeze.json"), record);
      console.log(JSON.stringify({ after: p.after, head: p.head, planDigest: record.planDigest }));
    }
  } else {
    assert(positionals[0] === "prepare" && !v.project && !v.tip, "prepare uses frozen bounds");
    const out = realpathSync.native(dest);
    requireExternal(repo, out, "study-output-must-be-external");
    console.log(JSON.stringify(prepare(repo, out, read(join(out, "freeze.json")))));
  }
}
