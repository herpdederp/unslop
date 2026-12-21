import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coverageReport } from "../src/audit/coverage.js";
import { compareFactories } from "../src/audit/factories.js";
import { iso } from "../src/audit/history.js";
import { git, temporary } from "../src/source.js";

const window = { from: 1_800_000_000, to: 1_800_000_239 };
const split = window.from + 120;
const rows = Array.from({ length: 240 }, (_, i) => ({
  committedAt: iso(window.from + i),
  factory: {
    id: "robot",
    scope: "publisher" as const,
    source: "github-author" as const,
    version: null,
    pr: i + 1,
    markers: i < 120 ? ["Publication"] : [],
  },
}));

test("coverage tracks disappearing keys within a publisher independently of quality and versions", () => {
  const report = compareFactories(
    rows.map((row, i) => ({
      ...row,
      work: i < 120 ? "tests" : "docs",
      skipped: i === 0 ? ["skip"] : [],
      findings: [],
    })),
    window,
    [],
    split,
    ["Publication", "Never"],
  );
  const group = report.groups[0]!;
  assert.equal(group.scope, "publisher");
  assert.equal(group.drift.status, "incomparable");
  assert.equal(group.monitor.baseline.total, 120);
  assert.equal(group.baseline.eligible, 119);
  assert.equal(group.monitor.baseline.counts["pull-request"], 120);
  assert.equal(group.monitor.recent.counts["marker:Never"], 0);
  assert.deepEqual(
    group.monitor.drift.shifts.map((s) => [s.metric, s.direction, s.at]),
    [["marker:Publication", "lower", iso(split)]],
  );
  assert.equal(group.monitor.timeline.length, 8);
  assert.equal(group.monitor.timeline[4]?.counts["marker:Publication"], 0);
  assert.equal(report.monitor.baseline.counts.assigned, 120);
  assert.equal(report.monitor.recent.counts.assigned, 120);
  assert.equal(report.monitor.baseline.counts["scope:publisher"], 120);
  assert.equal(report.monitor.recent.counts["scope:factory"], undefined);
});

test("coverage decline counts unknown and conflicting landings without inventing a quality signal", () => {
  const report = coverageReport(
    rows.map((c, i) =>
      i < 120
        ? c
        : {
            ...c,
            factory: {
              id: null,
              version: null,
              source: i === 120 ? ("conflict" as const) : ("unknown" as const),
            },
          },
    ),
    window,
    split,
  );
  assert.equal(report.monitor.recent.total, 120);
  assert.equal(report.monitor.recent.counts.conflict, 1);
  assert.equal(report.monitor.recent.counts.assigned, 0);
  assert.ok(report.monitor.drift.shifts.some((s) => s.metric === "assigned" && s.direction === "lower"));
  assert.equal(report.groups[0]?.monitor.recent.total, 0);
  const empty = coverageReport([], window, split, ["NoKey"]);
  assert.equal(empty.monitor.drift.status, "insufficient");
  assert.equal(empty.monitor.recent.total, 0);
  assert.equal(empty.monitor.timeline.length, 8);
  assert.throws(
    () =>
      coverageReport(
        [...rows, { ...rows[0]!, factory: { ...rows[0]!.factory, scope: "factory" } }],
        window,
        split,
      ),
    /mixed-attribution-scopes/,
  );
});

test("CLI consumes separate GitHub and CI exports, omits secrets and never treats metadata as a pass", (t) => {
  const dir = temporary("feeds");
  t.after(() => dir.close());
  const repo = dir.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (s: string) => "data " + Buffer.byteLength(s) + "\n" + s + "\n";
  const file = 'it.skipIf(process.platform === "win32")("test",()=>expect(run()).toBe(1));\n';
  git(
    repo,
    ["fast-import", "--quiet"],
    Buffer.from(
      [0, 1]
        .map(
          (i) =>
            "commit refs/heads/main\ncommitter Bot <mail@example.invalid> " +
            (window.from + i) +
            " +0000\n" +
            data("Change " + i + "\n\nPublication: hidden-value\n") +
            "M 100644 inline a" +
            i +
            ".test.ts\n" +
            data(file) +
            "\n",
        )
        .join("") + "done\n",
    ),
  );
  const [last, first] = git(repo, ["rev-list", "HEAD"]).toString().trim().split("\n");
  function feed(name: string, data: unknown) {
    const path = join(repo, name + ".json");
    writeFileSync(path, JSON.stringify(data));
    return path;
  }
  const inputs = [
    "--factory-map",
    feed("rules", {
      github: { rules: [{ author: "automation", label: "private-label", factory: "loc" }] },
      markers: ["Publication"],
    }),
    "--github-prs",
    feed("prs", [
      {
        number: 10,
        mergedAt: iso(window.from),
        author: { login: "automation" },
        labels: [{ name: "private-label" }],
        mergeCommit: { oid: first },
      },
    ]),
    "--ci-records",
    feed("ci", [
      { commit: first, validation: "missing" },
      { commit: last, factory: "internal", task: "fix", validation: "passed" },
    ]),
  ];
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        "dist/src/audit-cli.js",
        "--repo",
        repo,
        "--from",
        iso(window.from),
        "--to",
        iso(window.to),
        ...inputs,
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  const fast = run("--attribution-only", "--json");
  assert.equal(fast.status, 0, fast.stderr);
  assert.doesNotMatch(fast.stdout, /hidden-value|private-label|mail@example|findings|\.test\.ts/);
  const dataOnly = JSON.parse(fast.stdout);
  assert.equal(dataOnly.attributionOnly, true);
  assert.equal(dataOnly.landings[0].factory.source, "github-author-label");
  assert.equal(dataOnly.landings[1].factory.source, "ci");
  assert.deepEqual(
    dataOnly.landings.map((r: { validation: string }) => r.validation),
    ["missing", "passed"],
  );
  assert.equal(dataOnly.monitor.baseline.counts["validation:missing"], 1);
  assert.equal(dataOnly.monitor.baseline.counts["validation:passed"], 1);
  assert.equal(dataOnly.monitor.recent.counts["validation:passed"], 0);
  assert.equal(dataOnly.monitor.baseline.counts["marker:Publication"], 2);
  assert.equal(run("--attribution-only", "--fail-on-open").status, 2);
  const full = run("--json", "--fail-on-open");
  assert.equal(full.status, 1, full.stderr);
  const report = JSON.parse(full.stdout);
  assert.deepEqual(report.factories.monitor, dataOnly.monitor);
  assert.equal(report.summary.blocked, 2);
  assert.equal(report.factories.groups[0].baseline.counts["calibrated-weakening"], 0);
  assert.equal(report.factories.groups[0].baseline.counts["new-conditional"], 1);
  assert.match(run("--all").stdout, /Attribution coverage/);
  assert.doesNotMatch(run("--html").stdout, /hidden-value|private-label/);
});
