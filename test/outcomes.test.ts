import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { git, temporary } from "../src/source.js";
import { iso } from "../src/audit/history.js";
import { outcomeOptions, trackOutcomes } from "../src/audit/outcomes.js";

const day = 86400;
const start = 1800000000;
const window = { from: start, to: start + day * 2 };
const through = iso(start + day * 31);
const landing = (i: number) => ({
  commit: i.toString(16).padStart(40, "0"),
  committedAt: iso(start + i),
  work: "source",
  skipped: [] as string[],
  factory: { id: "shared", source: "github-author" as const, scope: "publisher" as const, version: null },
  findings: i === 1 ? [{ kind: "suppression", severity: "blocking" }] : [],
});
const first = landing(1),
  second = landing(2);
const incident = {
  commit: first.commit,
  at: iso(start + 11),
  source: "case:123",
  kind: "incident",
  confidence: "confirmed",
};
const noDefect = { commit: second.commit, through, source: "assessment-1" };
function study(events: unknown[], negatives: unknown[] = [], rows = [first, second]) {
  return trackOutcomes(
    "",
    "",
    window,
    rows,
    outcomeOptions(undefined, false, { through, events, noDefect: negatives }),
  );
}

test("independent outcomes deduplicate each landing and separate rollback, rework, production and uncertain links", () => {
  const r = study([
    incident,
    { ...incident, kind: "fix", at: iso(start + 30) },
    { ...incident, kind: "incident", source: "another" },
    { ...incident, commit: second.commit, kind: "revert" },
    { ...incident, commit: second.commit, kind: "rework" },
    { ...incident, commit: second.commit, kind: "fix", confidence: "probable" },
  ]);
  const a = r.overall;
  assert.equal(a.total, 2);
  assert.deepEqual(a.baseline.counts, {
    defect: 1,
    reported: 2,
    fix: 1,
    incident: 1,
    "ci-failure": 0,
    revert: 1,
    rework: 1,
    regression: 0,
  });
  assert.equal(a.baseline.flaggedCounts.defect, 1);
  assert.equal(a.medianDaysToDefect, 10 / day);
  assert.equal(a.complete, false);
  assert.equal(a.comparisons.defect![0]!.precision, null);
  assert.equal(a.comparisons.defect![0]!.recall, null);
  assert.equal(
    a.timeline.reduce((n, b) => n + b.counts.incident!, 0),
    1,
  );
  assert.equal(r.groups[0]?.scope, "publisher");
  assert.equal(r.groups[0]?.total, 2);
  assert.equal(r.groups[0]?.drift.status, "insufficient");
  const verified = study([incident], [noDefect]).overall;
  assert.ok(verified.complete);
  assert.equal(verified.comparisons.defect![0]!.precision, 1);
  assert.equal(verified.comparisons.defect![0]!.recall, 1);
  assert.equal(verified.comparisons.revert![0]!.recall, null);
  assert.equal(study([incident], [{ ...noDefect, through: iso(start + day) }]).overall.complete, false);
});

test("every side gets equal follow-up including clean landings, regardless of early hits", () => {
  const pending = landing(day + 1),
    edge = landing(day);
  const last = { ...incident, at: through };
  const r = study(
    [
      { ...last, commit: edge.commit },
      { ...last, commit: pending.commit },
      last,
      { ...last, commit: landing(77).commit },
    ],
    [],
    [first, second, { ...landing(3), skipped: ["binary"] }, { ...landing(4), work: "" }, edge, pending],
  );
  assert.deepEqual(r.excluded, {
    partial: 1,
    empty: 1,
    pending: 1,
    unmatched: 1,
    outside: 1,
    dismissed: 0,
  });
  assert.equal(r.overall.total, 3);
  assert.equal(r.overall.comparisons.defect![0]!.unflagged.positive, 1);
  assert.equal(r.overall.comparisons.defect![0]!.flagged.positive, 0);
  assert.equal(r.records.at(-1)?.status, "pending");
  assert.equal(r.records.at(-1)?.events.length, 1);
  assert.equal(r.records[4]?.daysToDefect, 30);
});

test("reject invalid windows, event origins, times and duplicate or contradictory assessments", () => {
  for (const d of ["0", "-1", "1.5", "30d", "10000"]) assert.throws(() => outcomeOptions(d, true));
  assert.throws(() => outcomeOptions("30", false));
  for (const e of [
    { commit: "tiny" },
    { source: " " },
    { source: "x\ny" },
    { at: "yesterday" },
    { kind: "escaped" },
    { confidence: "maybe" },
    { foo: true },
  ]) {
    assert.throws(() => study([{ ...incident, ...e }]), /invalid-outcome-feed/);
  }
  assert.throws(() => study([{ ...incident, at: first.committedAt }]), /outcome-before-landing/);
  assert.throws(() => study([incident, incident]), /duplicate-outcome-event/);
  assert.throws(() => study([incident], [{ ...noDefect, commit: first.commit }]), /conflicting-outcome/);
  assert.throws(() => study([], [noDefect, noDefect]), /invalid-negative-assessment/);
});

test("unversioned groups are monitored on mature outcomes with no help from original signals", () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ ...landing(i + 1), findings: [] }));
  const events = rows.slice(150).map((c) => ({ ...incident, commit: c.commit, at: iso(start + 800) }));
  const r = study(events, [], rows);
  assert.ok(r.groups[0]?.drift.shifts.some((s) => s.metric === "defect" && s.direction === "higher"));
  assert.equal(r.overall.comparisons.defect![0]?.unflagged.positive, 150);
  assert.equal(r.overall.comparisons.defect![0]?.flagged.total, 0);
});

test("rare outcome changes remain visible in matched periods below the drift alert threshold", () => {
  const rows = Array.from({ length: 200 }, (_, i) => landing(i + 1));
  const events = [1, 101, 102].map((i) => ({
    ...incident,
    commit: landing(i).commit,
    at: iso(start + 500),
  }));
  const r = trackOutcomes(
    "",
    "",
    window,
    rows,
    outcomeOptions("30", false, { through, events }),
    start + 101,
  );
  const group = r.groups[0]!;
  assert.equal(group.adjustment.rates.defect!.baseline, 0.01);
  assert.equal(group.adjustment.rates.defect!.recent, 0.02);
  assert.equal(group.drift.shifts.length, 0);
});

test("CLI observes later Git history without leaking fixes into the measured cohort or changing exit policy", (t) => {
  const temp = temporary("outcomes");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const add = (message: string, when: number, file: string) => {
    const data = (v: string) => "data " + Buffer.byteLength(v) + "\n" + v + "\n";
    const parent =
      when === start ? "" : "from " + git(repo, ["rev-parse", "HEAD"]).toString().trim() + "\n";
    git(
      repo,
      ["fast-import", "--quiet"],
      Buffer.from(
        "commit refs/heads/main\ncommitter Dev <dev@example.invalid> " +
          when +
          " +0000\n" +
          data(message) +
          parent +
          "M 100644 inline a.ts\n" +
          data(file) +
          "\ndone\n",
      ),
    );
    return git(repo, ["rev-parse", "HEAD"]).toString().trim();
  };
  const commit = add("Start\n\nFactory: work", start, "// @ts-ignore\nrun()");
  const fix = add("repair\n\nThis reverts commit " + commit + ".", start + day, "run()");
  add("later", start + 32 * day, "go()");
  const feed = join(repo, "cases.json");
  const args = [
    "dist/src/audit-cli.js",
    "--repo",
    repo,
    "--from",
    iso(start),
    "--to",
    iso(start),
    "--git-outcomes",
  ];
  const run = (...flags: string[]) =>
    spawnSync(process.execPath, [...args, ...flags], { encoding: "utf8", windowsHide: true });
  const initial = run("--json");
  assert.equal(initial.status, 0, initial.stderr);
  const report = JSON.parse(initial.stdout);
  assert.equal(report.commits.length, 1);
  assert.equal(report.outcomes.overall.total, 1);
  assert.equal(report.outcomes.overall.recent.counts.defect, 0);
  assert.equal(report.outcomes.records[0].events[0].source, "git:" + fix);
  assert.equal(run("--fail-on-open").status, 1);
  const reversal = {
    ...incident,
    commit,
    at: iso(start + day),
    source: "git:" + fix,
    kind: "revert",
    confidence: "dismissed",
  };
  writeFileSync(
    feed,
    JSON.stringify({ through, events: [reversal, { ...incident, commit, source: "</script><bad-tag>" }] }),
  );
  const revised = JSON.parse(run("--json", "--outcomes", feed).stdout);
  assert.equal(revised.outcomes.excluded.dismissed, 1);
  assert.equal(revised.outcomes.overall.recent.counts.incident, 1);
  assert.deepEqual(report.summary, revised.summary);
  const html = run("--html", "--outcomes", feed);
  assert.equal(html.status, 0, html.stderr);
  assert.doesNotMatch(html.stdout, /<bad-tag>/);
  assert.match(html.stdout, /Independent outcomes/);
  assert.match(run().stdout, /Incomplete outcome coverage/);
  assert.match(run("--outcomes", feed).stdout, /precision 1\.00 · recall 1\.00/);
  assert.equal(run("--follow-up-days", "0").status, 2);
  assert.equal(run("--attribution-only").status, 2);
});
