import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { parseAttribution } from "../src/audit/attribution.js";
import { compareFactories, workCategory } from "../src/audit/factories.js";
import { iso } from "../src/audit/history.js";
import { htmlReport } from "../src/audit/html.js";
import { audit, type AuditReport } from "../src/audit/report.js";
import { git, temporary } from "../src/source.js";

const from = Date.parse("2026-07-01T00:00:00Z") / 1000;
const window = { from, to: from + 159 };
const attribution = parseAttribution({});
const claim = { id: "pilot", source: "trailer", version: null } as const;
const landing = (i: number) => ({
  committedAt: iso(from + i),
  factory: claim,
  work: "source",
  findings: [],
  skipped: [],
});
const flag = (kind: string) => ({ kind, severity: "blocking" });

test("periods count clean work, overlapping rules and versions without counting partial or empty changes as clean", () => {
  const commits = [
    landing(0),
    { ...landing(1), findings: [flag("test-deletion"), flag("test-deletion"), flag("assertion-removed")] },
    { ...landing(2), skipped: ["binary"], findings: [flag("suppression")] },
    { ...landing(3), work: undefined },
    {
      ...landing(80),
      factory: { ...claim, source: "record" as const, version: "2", disputed: true },
      findings: [flag("runner-tamper"), flag("runner"), { kind: "growth", severity: "info" }],
    },
    { ...landing(81), factory: { ...claim, id: null, source: "unknown" as const } },
    { ...landing(83), factory: { ...claim, id: null, source: "conflict" as const } },
    { ...landing(84), factory: { ...claim, id: "second", source: "author" as const } },
  ];
  const report = compareFactories(commits, window, []);
  assert.equal(report.split, iso(from + 80));
  assert.deepEqual(report.coverage, {
    total: 8,
    attributed: 6,
    eligible: 4,
    partial: 1,
    empty: 1,
    unknown: 1,
    conflict: 1,
    disputed: 1,
  });
  assert.equal(report.byPeriod.baseline.eligible, 2);
  assert.equal(report.byPeriod.recent.conflict, 1);
  assert.equal(report.groups.length, 2);
  const pilot = report.groups.find((g) => g.id === "pilot");
  assert.ok(pilot);
  assert.equal(pilot.baseline.eligible, 2);
  assert.equal(pilot.baseline.counts.blocked, 1);
  assert.equal(pilot.baseline.counts.weakened, 1);
  assert.equal(pilot.baseline.counts["test-deletion"], 1);
  assert.equal(pilot.baseline.counts.suppression, 0);
  assert.equal(pilot.recent.counts.runner, 1);
  assert.equal(pilot.recent.counts.growth, 1);
  assert.equal(pilot.drift.status, "insufficient");
  assert.deepEqual(
    pilot.versions.map((v) => [v.version, v.baseline.eligible, v.recent.eligible]),
    [
      [null, 2, 0],
      ["2", 0, 1],
    ],
  );
  assert.deepEqual(pilot.sources, { trailer: 4, record: 1 });
  assert.equal(report.groups[1]?.baseline.eligible, 0);
  const empty = compareFactories([], window, []);
  assert.deepEqual(empty.groups, []);
  assert.equal(empty.coverage.eligible, 0);
  assert.equal(empty.ruleset, report.ruleset);
  assert.notEqual(compareFactories(commits, window, ["prompts/**"]).ruleset, report.ruleset);
});

test("work categories, task labels and provenance constrain comparisons without splitting versions", () => {
  const rows = Array.from({ length: 160 }, (_, i) => ({
    ...landing(i),
    factory: { ...claim, version: i < 80 ? "1" : "2" },
    findings: i < 80 ? [] : [flag("disabled-test")],
  }));
  const run = (data: Parameters<typeof compareFactories>[0]) =>
    compareFactories(data, window, []).groups[0]?.drift.status;
  assert.equal(run(rows), "shift");
  assert.equal(
    run(rows.map((c, i) => ({ ...c, factory: { ...c.factory, task: i < 80 ? "docs" : "fix" } }))),
    "incomparable",
  );
  assert.equal(
    run(rows.map((c, i) => ({ ...c, factory: { ...c.factory, source: i < 80 ? "author" : "trailer" } }))),
    "incomparable",
  );
  const work = (path: string) => workCategory([{ path }]);
  assert.notEqual(work("packages/a/x.ts"), work("packages/b/x.ts"));
  assert.notEqual(work("src/x.ts"), work("src/x.test.ts"));
  assert.notEqual(work("src/x.ts"), workCategory([{ path: "src/x.ts" }, { path: "src/y.ts" }]));
});

// An actual Git history. The producer never mentions a version. No change
// reuses a path, so findings represent independent landing events here.
function repository(t: TestContext, trailer: (i: number) => string = () => "Factory: pilot\n") {
  const temp = temporary("factories");
  t.after(() => temp.close());
  const repo = temp.path;
  git(repo, ["init", "--quiet", "--initial-branch=main"]);
  const data = (value: string) => "data " + Buffer.byteLength(value) + "\n" + value + "\n";
  const records = Array.from(
    { length: 160 },
    (_, i) =>
      "commit refs/heads/main\ncommitter Worker <private@example.invalid> " +
      (from + i) +
      " +0000\n" +
      data("Edit " + i + "\n\n" + trailer(i)) +
      "M 100644 inline src/file-" +
      i +
      ".ts\n" +
      data((i < 80 ? "" : "// @ts-ignore\n") + "run();\n") +
      "\n",
  );
  git(repo, ["fast-import", "--quiet"], Buffer.from(records.join("") + "done\n"));
  return repo;
}

test("a sustained jump in unversioned Git history survives a different display split and leaves normal audits intact", (t) => {
  const repo = repository(t);
  const plain = audit(repo, "HEAD", window);
  assert.ok(!Object.hasOwn(plain, "factories"));
  assert.ok(!Object.hasOwn(plain.commits[0] ?? {}, "factory"));
  const result = audit(repo, "HEAD", window, [], { attribution, split: from + 60 });
  assert.deepEqual(result.summary, plain.summary);
  const group = result.factories?.groups[0];
  assert.ok(group);
  assert.equal(group.baseline.eligible, 60);
  assert.equal(group.recent.eligible, 100);
  assert.equal(group.recent.counts.suppression, 80);
  assert.deepEqual(
    group.timeline.map((bin) => bin.counts.suppression),
    [0, 0, 0, 0, 20, 20, 20, 20],
  );
  assert.ok(group.timeline.every((bin) => bin.eligible === 20));
  assert.deepEqual(
    group.versions.map((v) => v.version),
    [null],
  );
  assert.equal(group.drift.status, "shift");
  assert.deepEqual(
    group.drift.shifts.map((s) => [s.metric, s.direction, s.at]),
    [
      ["blocked", "higher", iso(from + 80)],
      ["suppression", "higher", iso(from + 80)],
      ["calibrated-blocked", "higher", iso(from + 80)],
    ],
  );
});

test("the timeline covers every UTC second once and distinguishes a gap from zero findings", () => {
  const rows = [landing(0), landing(3), landing(9), landing(10)];
  const bins = compareFactories(rows, { from, to: from + 10 }, []).groups[0]?.timeline;
  assert.ok(bins);
  const seconds = bins.flatMap((bin) =>
    Array.from(
      { length: (Date.parse(bin.to) - Date.parse(bin.from)) / 1000 + 1 },
      (_, i) => Date.parse(bin.from) / 1000 + i,
    ),
  );
  assert.deepEqual(
    seconds,
    Array.from({ length: 11 }, (_, i) => from + i),
  );
  assert.equal(bins.at(-1)?.eligible, 2);
  assert.ok(bins.some((bin) => bin.eligible === 0));
  assert.ok(bins.some((bin) => bin.eligible === 1 && bin.counts.blocked === 0));
  const one = compareFactories([landing(0)], { from, to: from }, []);
  assert.equal(one.groups[0]?.timeline.length, 1);
});

test("CLI maps squashed landings, reports both periods in text, JSON and HTML and leaves exit policy alone", (t) => {
  const repo = repository(t);
  const file = join(repo, "explicit-caller-map.json");
  const sha = git(repo, ["rev-parse", "HEAD"]).toString().trim();
  writeFileSync(file, JSON.stringify({ commits: [{ commit: sha, factory: "recorded", version: "2.4" }] }));
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["dist/src/cli.js", "audit", "--repo", repo, "--from", iso(from), "--to", iso(window.to), ...args],
      { encoding: "utf8", windowsHide: true },
    );
  const result = run("--factory-map", file, "--compare-from", "2026-07-01T00:01:00Z", "--json");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private@example/);
  const report: AuditReport = JSON.parse(result.stdout);
  assert.equal(report.factories?.split, iso(from + 60));
  assert.equal(report.factories?.coverage.disputed, 1);
  assert.equal(report.factories?.groups.length, 2);
  assert.deepEqual(report.commits.at(-1)?.factory, {
    id: "recorded",
    version: "2.4",
    source: "record",
    disputed: true,
  });
  const text = run("--factories");
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /pilot · trailer 160/);
  assert.match(text.stdout, /Suppression higher/);
  const html = run("--factories", "--html", "--fail-on-open");
  assert.equal(html.status, 1, html.stderr);
  assert.match(html.stdout, /"direction":"higher"/);
  assert.doesNotMatch(html.stdout, /private@example|recorded.*2\.4/);
  assert.equal(run("--compare-from", iso(from)).status, 2);
  assert.equal(run("--compare-from", iso(window.to + 1)).status, 2);
  writeFileSync(file, '{"authors":[{"email":"private@example.invalid","factory":"bad tag"}]}');
  const invalid = run("--factory-map", file);
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private@example|bad tag/);
});

// The DOM members that the report's script uses, so it can run without a browser.
class Stub {
  textContent = "";
  children: Stub[] = [];
  style = {};
  selectedIndex = 0;
  open = false;
  ontoggle?: () => void;
  onchange?: () => void;
  oninput?: () => void;
  constructor(
    readonly id = "",
    public value = "",
  ) {}
  get selectedOptions() {
    return this.children;
  }
  append(...nodes: Stub[]) {
    this.children.push(...nodes);
  }
  prepend(...nodes: Stub[]) {
    this.children.unshift(...nodes);
  }
  replaceChildren(...nodes: Stub[]) {
    this.children = nodes;
  }
  setAttribute() {}
  addEventListener() {}
}

// Run the report's script and return the elements it looked up, by ID.
function render(html: string) {
  const [, data, script] = /id="report">(.*?)<\/script>\s*<script>(.*)<\/script>/s.exec(html) ?? [];
  // A browser preselects the first signal. The other filters start on an empty value.
  const nodes = new Map([["factoryMetric", new Stub("factoryMetric", "blocked")]]);
  const document = {
    getElementById: (id: string) => nodes.get(id) ?? nodes.set(id, new Stub(id)).get(id),
    createElement: () => new Stub(),
  };
  document.getElementById("report")!.textContent = data!;
  runInNewContext(script!, { document });
  return nodes;
}

// Choose an option value in the report's Group filter and count the commits it lists.
function groupFilter(html: string) {
  const nodes = render(html);
  return (value: string) => {
    const select = nodes.get("factory")!;
    select.value = value;
    select.oninput!();
    return Number(/(\d+) commits/.exec(nodes.get("count")!.textContent)?.[1]);
  };
}

test("the HTML group filter keeps a factory named null apart from unassigned commits", (t) => {
  const repo = repository(t, (i) => (i < 10 ? "Factory: null\n" : ""));
  const listed = groupFilter(htmlReport(audit(repo, "HEAD", window, [], { attribution })));
  assert.equal(listed("id:null"), 10);
  assert.equal(listed("none"), 150);
  assert.equal(listed(""), 160);
});

test("weekly flow tables filter every measure, including unassigned work and immature cohorts", (t) => {
  const repo = repository(t, (i) => (i < 10 ? "Factory: null\n" : ""));
  const report = audit(repo, "HEAD", window, [], { attribution }, { flow: true });
  const nodes = render(htmlReport(report));
  const panel = nodes.get("flow")!;
  assert.match(nodes.get("flow-title")!.textContent, /product lines/);
  panel.open = true;
  panel.ontoggle!();
  const [controls, table] = panel.children;
  const [factory, metric] = controls!.children.map((label) => label.children[0]!);
  const rows = table!.children[0]!.children[1]!;
  const cells = () => rows.children[0]!.children.map((cell) => cell.textContent);
  assert.equal(cells()[1], "160");
  for (const option of factory!.children.slice(1)) {
    factory!.value = option.value;
    factory!.onchange!();
    for (const view of metric!.children) {
      metric!.value = view.value;
      metric!.onchange!();
      assert.equal(cells()[1], option.textContent === "Unassigned" ? "150" : "10");
      if (view.textContent === "Line survival") assert.equal(cells()[2], "—");
    }
  }
});

test("every report from a shallow clone names the commit that ends its view of the history", (t) => {
  const repo = repository(t);
  const boundary = git(repo, ["rev-parse", "HEAD~10"]).toString().trim();
  writeFileSync(join(repo, ".git", "shallow"), boundary + "\n");
  const recent = { from: window.to - 9, to: window.to };
  const note = new RegExp("Shallow clone\\. History ends at " + boundary.slice(0, 12) + "\\.");
  const report = audit(repo, "HEAD", recent);
  assert.equal(report.commits.length, 10);
  assert.equal(report.shallowBoundary, boundary);
  assert.match(render(htmlReport(report)).get("shallow")!.textContent, note);
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        "dist/src/cli.js",
        "audit",
        "--repo",
        repo,
        "--from",
        iso(recent.from),
        "--to",
        iso(recent.to),
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  assert.match(run().stdout, note);
  assert.match(run("--attribution-only").stdout, note);
  assert.equal(JSON.parse(run("--attribution-only", "--json").stdout).shallowBoundary, boundary);
  rmSync(join(repo, ".git", "shallow"));
  const whole = audit(repo, "HEAD", recent);
  assert.ok(!Object.hasOwn(whole, "shallowBoundary"));
  assert.ok(!render(htmlReport(whole)).has("shallow"));
});

test("the text report keeps a factory named unknown or conflict apart from unassigned landings", (t) => {
  // In turn: two valid names, no trailer, and a name that is not valid.
  const trailers = ["Factory: unknown\n", "Factory: conflict\n", "", "Factory: bad label\n"];
  const repo = repository(t, (i) => trailers[i % 4]!);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      "dist/src/cli.js",
      "audit",
      "--repo",
      repo,
      "--from",
      iso(window.to - 3),
      "--to",
      iso(window.to),
      "--factories",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(status, 0, stderr);
  for (const [i, label] of ["unknown", "conflict", "unassigned: unknown", "unassigned: conflict"].entries())
    assert.ok(stdout.includes("  [" + label + "]  Edit " + (156 + i)), label);
});
