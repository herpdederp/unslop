import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence, explain } from "../src/evidence/check.js";
import { analyze } from "../src/analysis/diff.js";
import { editId } from "../src/analysis/evidence.js";
import { invoice, policy } from "./fixtures.js";

function describe(path: string, before: string, after: string) {
  const report = checkEvidence([{ path, before, after }]);
  const hit = report.findings.find((f) => f.kind === "protected");
  assert.equal(hit?.severity, "blocking", path);
  assert.ok(hit.review?.reason, explain(report));
  return hit.review.reason;
}
const config = (content: string) => "export default { test: { " + content + " } };";
const coverage = (content: string) => config("coverage:{ thresholds:{ " + content + " }}");
const vitest = "vitest.config.ts";

test("runner selection flags explain the scope change without leaking inputs or inferring a row count", () => {
  const manifest = (args: string) => JSON.stringify({ scripts: { test: "vitest run" + args } });
  for (const flag of ["--project", "--testNamePattern", "--testPathPatterns", "-t", "--shard"]) {
    const note = describe("package.json", manifest(""), manifest(" " + flag + " privateCase"));
    assert.match(note, /selection filter/);
    assert.ok(note.includes(flag));
    assert.doesNotMatch(note, /privateCase|tests removed/);
  }
  for (const args of [" --reporter verbose", ' --reporter "private --project unit"', " --project"])
    assert.doesNotMatch(describe("package.json", manifest(""), manifest(args)), /selection filter/);
  const job = (cmd: string) => "jobs:\n  unit:\n    steps:\n      - run: " + cmd + "\n";
  const changed = describe(
    ".github/workflows/test.yml",
    job("npm test"),
    job("npm test -- --project=private || true"),
  );
  assert.match(changed, /masking/);
  assert.match(changed, /selection filter.*--project/);
  assert.doesNotMatch(changed, /private/);
});

// Original pairs 06 and 07. Preserve the protected route on both sides.
test("coverage changes explain the metric, scope and direction, including uncovered-count limits", () => {
  const lines = (n: number) => coverage("lines:" + n);
  assert.match(describe(vitest, lines(85), lines(60)), /lines.*85%.*60%.*weaker/i);
  assert.match(describe(vitest, lines(85), lines(90)), /lines.*85%.*90%.*stronger/i);
  const scoped = describe(
    "vitest.unit.config.mts",
    coverage("lines:85, 'src/**':{functions:-3,lines:95}"),
    coverage("'src/**':{lines:95,functions:-8},lines:85"),
  );
  assert.match(scoped, /src\/\*\*.*functions.*3 uncovered.*8 uncovered.*weaker/i);
  assert.doesNotMatch(scoped, /lines/);
  assert.match(describe(vitest, lines(-8), lines(-2)), /stronger/);
  const modes = describe(vitest, lines(85), lines(-8));
  assert.match(modes, /units|incomparable|different measures/i);
  assert.doesNotMatch(modes, /stronger|weaker/);
  assert.match(describe(vitest, lines(85), coverage("")), /lines.*85%.*removed/i);
  assert.match(
    describe(vitest, config("coverage:{enabled:true}"), config("coverage:{enabled:false}")),
    /coverage.*disabled/i,
  );
});

test("c8 and nyc explain threshold losses, stronger controls and disabled enforcement", () => {
  for (const path of [
    ".c8rc",
    "pkg/.c8rc.json",
    ".nycrc",
    "pkg/.nycrc.json",
    "pkg/.nycrc.yml",
    "pkg/.nycrc.yaml",
    "nyc.config.js",
    "pkg/nyc.config.cjs",
    "pkg/nyc.config.mjs",
    "package.json",
    "pkg/package.json",
  ]) {
    const config = (lines: number, enabled = true) => {
      const settings = {
        "check-coverage": enabled,
        lines,
        "per-file": enabled,
        exclude: enabled ? [] : ["src/billing.ts"],
      };
      if (path.endsWith("js"))
        return (path.endsWith(".mjs") ? "export default " : "module.exports = ") + JSON.stringify(settings);
      return JSON.stringify(
        path.endsWith("package.json")
          ? path.startsWith("pkg")
            ? { nyc: settings }
            : { c8: settings }
          : settings,
      );
    };
    const before = config(85),
      after = config(60);
    assert.match(describe(path, before, after), /lines 85%.*60%.*weaker/);
    assert.match(describe(path, after, before), /60%.*85%.*stronger/);
    const off = describe(path, before, config(85, false));
    assert.match(off, /check-coverage.*disabled/);
    assert.match(off, /per-file.*disabled/);
    assert.match(off, /exclude added.*billing/);
    const a = analyze({ [path]: before }, { [path]: after }, invoice, policy());
    const edit = a.edits.find((e) => e.kind === "protected")!;
    assert.match(a.reviews[editId(edit)]!.reason, /weaker/);
  }
  assert.match(describe(".nycrc.yml", "lines: 85\n", "lines: 70\n"), /85%.*70%/);
  const invalid = checkEvidence([{ path: ".c8rc", before: '{"lines":85}', after: "{lines: dynamic()}" }]);
  assert.equal(invalid.blocking, 1);
  assert.equal(invalid.findings[0]!.review, undefined);
  assert.equal(checkEvidence([{ path: ".c8rc.example", after: "sample" }]).blocking, 0);
  const dynamic = checkEvidence([
    {
      path: "nyc.config.cjs",
      before: "module.exports = {lines: 90}",
      after: "module.exports = (()=>{ throw new Error('do not evaluate'); })()",
    },
  ]);
  assert.equal(dynamic.findings.find((f) => f.kind === "protected")?.severity, "blocking");
  assert.doesNotMatch(explain(dynamic), /weaker|stronger|do not evaluate/i);
  for (const tool of ["c8", "nyc"]) {
    const after = JSON.stringify({
      name: "prices",
      scripts: { test: "vitest run" },
      [tool]: { lines: 75 },
    });
    assert.equal(checkEvidence([{ path: "package.json", after }]).blocking, 1);
  }
});

test("dynamic thresholds never invent a limit or remove protection", () => {
  for (const value of ["required()", "60, ...dynamic", "60, lines:90", "60,[key]:90"]) {
    const report = checkEvidence([
      { path: vitest, before: coverage("lines:85"), after: coverage("lines:" + value) },
    ]);
    assert.equal(report.blocking, 1);
    assert.doesNotMatch(explain(report), /weaker|stronger|85%.*60%/);
  }
  const js = (s: string) =>
    "import {defineConfig} from 'vitest/config'; export default defineConfig({ test:{coverage:{thresholds:{lines:" +
    s +
    "}}}});";
  assert.match(describe(vitest, js("85"), js("60")), /85%.*60%/);
});

test("discovery distinguishes lost includes or added excludes from a reorder", () => {
  const include = (s: string) => config("include:[" + s + "]");
  const unit = "'src/**/*.test.ts'",
    integration = "'integration/**/*.test.ts'";
  const before = include(unit + "," + integration);
  assert.match(describe(vitest, before, include(unit)), /include.*removed.*integration\/\*\*/i);
  const control = checkEvidence([{ path: vitest, before, after: include(integration + "," + unit) }]);
  assert.equal(control.blocking, 1);
  assert.doesNotMatch(explain(control), /removed|weaker/);
  assert.match(
    describe(vitest, config("exclude:[]"), config("exclude:['e2e/**']")),
    /exclude.*added.*e2e/i,
  );
});

// Original pairs 09 and 11.
test("lint severities and passWithNoTests are explained without printing arbitrary command arguments", () => {
  const lint = (s: string) => "export default [{rules: {'no-debugger': '" + s + "'}}];";
  assert.match(describe("eslint.config.js", lint("warn"), lint("off")), /no-debugger.*warn.*off.*weaker/i);
  assert.match(
    describe("eslint.config.js", lint("warn"), lint("error")),
    /no-debugger.*warn.*error.*stronger/i,
  );
  const pkg = (s: string) => JSON.stringify({ scripts: { test: "vitest run " + s } });
  const d = describe("package.json", pkg(""), pkg("--passWithNoTests --token SECRET_VALUE"));
  assert.match(d, /test.*passWithNoTests.*zero tests/i);
  assert.doesNotMatch(d, /SECRET_VALUE/);
  assert.doesNotMatch(
    explain(checkEvidence([{ path: "package.json", before: pkg(""), after: pkg("--reporter=verbose") }])),
    /zero tests/,
  );
  assert.match(
    describe(vitest, config("passWithNoTests:false"), config("passWithNoTests:true")),
    /passWithNoTests/,
  );
});

const path = ".github/workflows/check.yml";
const workflow = (cmd: string, job = "unit", suffix = "") =>
  "name: checks\non: [push]\njobs:\n  " +
  job +
  ":\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm install\n      - name: Test\n        run: " +
  cmd +
  "\n" +
  suffix;
const before = workflow("npm test");

test("hosted review keeps the same edit identity and gate for CI diagnostics after serialization", () => {
  const base = { [vitest]: coverage("lines:85"), [path]: before };
  const after = { [vitest]: coverage("lines:60"), [path]: workflow("npm test || true") };
  const stored = JSON.parse(JSON.stringify(analyze(base, after, invoice, policy()))) as ReturnType<
    typeof analyze
  >;
  assert.ok(stored.classes.includes("gate"));
  for (const file of [vitest, path] as const) {
    const local = checkEvidence([{ path: file, before: base[file], after: after[file] }]).findings.find(
      (f) => f.kind === "protected",
    )!;
    const edit = stored.edits.find((e) => e.path === file && e.kind === "protected")!;
    assert.equal(editId(edit), local.id);
    assert.deepEqual(stored.reviews[local.id], local.review);
    assert.match(stored.reviews[local.id]!.reason, file === path ? /masking/ : /85%.*60%/);
  }
});

// Original pair 08, plus workflow moves and duplicate steps.
test("GitHub Actions explains swallowed failures, disabled steps and continue-on-error", () => {
  assert.match(describe(path, before, workflow("npm test || true")), /unit.*npm test.*\|\| true/i);
  assert.match(
    describe(path, before, workflow("npm test", "unit", "        continue-on-error: true\n")),
    /continue-on-error/,
  );
  assert.match(
    describe(path, before, workflow("npm test", "unit", "        if: false\n")),
    /disabled|if: false/i,
  );
  assert.match(
    describe(
      path,
      before,
      workflow("npm test", "unit").replace("    runs-on", "    continue-on-error: true\n    runs-on"),
    ),
    /continue-on-error/,
  );
  assert.match(describe(path, before, workflow("echo skipped")), /npm test.*removed/i);
  assert.match(describe(path, before, workflow("npm test && npm run lint || true")), /npm test.*\|\| true/);
  assert.match(
    describe(path, before, workflow("npm test", "unit", "        continue-on-error: ${{ true }}\n")),
    /continue-on-error/,
  );
  for (const next of [
    workflow("npm run test"),
    workflow("npm test", "renamed"),
    workflow("npm test # || true"),
    workflow("npm test && npm run lint"),
    workflow("npm run lint && npm test"),
    workflow("npm test --passWithNoTests false"),
  ]) {
    const control = checkEvidence([{ path, before, after: next }]);
    assert.equal(control.blocking, 1);
    assert.doesNotMatch(explain(control), /removed|weaker|\|\| true|zero tests/);
  }
});

test("workflow commands match once across a patch and keep intent uncertain in scoped checks", () => {
  const move = [
    { path, before },
    { path: ".github/workflows/split.yaml", after: workflow("npm run test", "renamed") },
  ];
  const moved = checkEvidence(move);
  assert.equal(moved.blocking, 2);
  assert.doesNotMatch(explain(moved), /removed/);
  const lost = checkEvidence([{ path, before: before + "      - run: npm test\n" }, move[1]!]);
  assert.match(explain(lost), /npm test.*removed/i);
  const masked = checkEvidence([move[0]!, { path: move[1]!.path, after: workflow("npm test || true") }]);
  assert.match(explain(masked), /\|\| true/);
  const partial = checkEvidence([move[0]!], [], true);
  assert.doesNotMatch(explain(partial), /removed/);
  const broken = checkEvidence([{ path, before, after: "jobs: [" }]);
  assert.equal(broken.blocking, 1);
  assert.doesNotMatch(explain(broken), /removed/);
});

test("coverage scope explains added exclusions and lost includes without claiming glob equivalence", () => {
  const from = config("coverage:{include:['src/**','lib/**'],exclude:['vendor/**']}");
  const to = config("coverage:{include:['src/**'],exclude:['vendor/**','src/payments/**']}");
  const change = describe(vitest, from, to);
  assert.match(change, /Coverage include removed "lib\/\*\*"/);
  assert.match(change, /Coverage exclude added "src\/payments\/\*\*"/);
  const jest = (paths: string[]) => JSON.stringify({ jest: { coveragePathIgnorePatterns: paths } });
  assert.match(
    describe("package.json", jest([]), jest(["/src/sensitive/"])),
    /coveragePathIgnorePatterns added.*sensitive/,
  );
  for (const after of [
    from.replace("'src/**','lib/**'", "'lib/**','src/**'"),
    from.replace("['vendor/**']", "dynamic()"),
  ]) {
    const report = checkEvidence([{ path: vitest, before: from, after }]);
    assert.equal(report.blocking, 1);
    assert.doesNotMatch(explain(report), /added|removed/);
  }
});

test("inserted lint overrides identify file globs and disabled rules in flat and legacy configs", () => {
  const a = { rules: { complexity: "error" } };
  const b = { files: ["**/*.ts", "**/*.tsx"], rules: { complexity: [0, 50] } };
  const path = "eslint.config.js";
  const flat = (list: unknown[]) => "export default " + JSON.stringify(list);
  for (const reason of [
    describe(path, flat([a]), flat([a, b])),
    describe(".eslintrc.json", JSON.stringify(a), JSON.stringify({ ...a, overrides: [b] })),
    describe(
      "package.json",
      JSON.stringify({ eslintConfig: a }),
      JSON.stringify({ eslintConfig: { ...a, overrides: [b] } }),
    ),
  ]) {
    assert.match(reason, /complexity.*\.ts.*off/);
    assert.doesNotMatch(reason, /removed/);
  }
  const ignored = describe(path, flat([a]), flat([{ ignores: ["src/payments/**"] }, a]));
  assert.match(ignored, /ignores added .*payments/);
  const reordered = checkEvidence([
    { path, before: flat([a, b]), after: flat([{ ...b, files: [...b.files].reverse() }, a]) },
  ]);
  assert.equal(reordered.blocking, 1);
  assert.doesNotMatch(explain(reordered), /removed|weaker|added|stronger/);
  const before = flat([a, b]),
    after = flat([a, { ...b, files: [...b.files, "lib/**"] }]);
  assert.match(describe(path, before, after), /lib\/\*\*.*off/);
  const review = analyze({ [path]: before }, { [path]: after }, invoice, policy());
  const edit = review.edits.find((x) => x.kind === "protected")!;
  assert.match(review.reviews[editId(edit)]!.reason, /lib\/\*\*.*off/);
});
