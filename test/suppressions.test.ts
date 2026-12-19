import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkEvidence } from "../src/evidence/check.js";
import { git, temporary } from "../src/source.js";

function scan(after: string, before = "", path = "app.tsx") {
  return checkEvidence([{ path, before, after }]).findings.filter((f) => f.kind === "suppression");
}

test("Biome scopes, rule names and line numbers survive block comments and TSX", () => {
  const source = [
    "// biome-ignore-all lint/suspicious: generated",
    "/*",
    " * biome-ignore lint/correctness/useExhaustiveDependencies(user): stable dependency",
    " */",
    "effect();",
    "const el = <p>{/* biome-ignore format: keep spacing */}text</p>;",
    "// biome-ignore assist/source/useSortedKeys: preserve display order",
    "const display = { b: 1, a: 2 };",
    "// biome-ignore lint/style format: replaced eslint-disable-next-line",
    "consume(display);",
  ].join("\r\n");
  assert.deepEqual(
    scan(source).map((f) => [f.line, f.output]),
    [
      [1, "biome-ignore-all [file] lint/suspicious"],
      [3, "biome-ignore [next line] lint/correctness/useExhaustiveDependencies(user)"],
      [6, "biome-ignore [next line] format"],
      [7, "biome-ignore [next line] assist/source/useSortedKeys"],
      [9, "biome-ignore [next line] lint/style format"],
    ],
  );
  assert.deepEqual(scan("// header\n" + source, source), []);
  assert.equal(
    scan(source.replace("lint/suspicious", "lint"), source)[0]?.output,
    "biome-ignore-all [file] lint",
  );
  assert.equal(scan(source.replace("effect();", "other();"), source).length, 1);
});

test("overlapping Biome ranges pair by rule and widening a range remains visible", () => {
  const source = [
    "// biome-ignore-start lint/style: imported file",
    "open();",
    "/* biome-ignore-start format: keep alignment */",
    "work();",
    "// biome-ignore-end lint/style: back to the default",
    "close();",
    "/* biome-ignore-end format: done */",
  ].join("\n");
  assert.deepEqual(
    scan(source).map((f) => [f.line, f.output]),
    [
      [1, "biome-ignore-start [range] lint/style"],
      [3, "biome-ignore-start [range] format"],
    ],
  );
  assert.deepEqual(scan("\n" + source, source), []);
  const wider = source.replace(/(\/\/ biome-ignore-end lint\/style: .*)\nclose\(\);/, "close();\n$1");
  assert.deepEqual(
    scan(wider, source).map((f) => f.output),
    ["biome-ignore-start [range] lint/style"],
  );
  const unmatched = scan(source.replace("end lint/style", "end lint/other"));
  assert.deepEqual(
    unmatched.map((f) => f.output),
    [
      "biome-ignore-start [unmatched start] lint/style",
      "biome-ignore-start [range] format",
      "biome-ignore-end [unmatched end] lint/other",
    ],
  );
});

test("quoted Biome examples and prose never start a range", () => {
  const source = [
    'const text = "// biome-ignore-all lint: example";',
    "const message = `prefix ${value} /* biome-ignore-start lint: example */`;",
    "const el = <p>// biome-ignore format: example</p>;",
    "const pattern = /\\/\\/ biome-ignore lint/;",
    "// Use biome-ignore lint: text in a generated file",
    "// biome-ignore lint guide: example directives",
    "// biome-ignore-typo lint: invalid",
  ].join("\n");
  assert.deepEqual(scan(source), []);
});

test("only expected errors in type test fixtures receive the negative test label", () => {
  const source = "// @ts-expect-error intentionally invalid argument\nsetCount(false);";
  for (const path of ["packages/solid/test/signal.type-tests.ts", "props.type-tests.tsx"]) {
    const [finding] = scan(source, "", path);
    assert.equal(finding?.output, "@ts-expect-error [negative type test]");
    assert.equal(finding?.severity, "blocking");
    assert.equal(scan(source.replace("expect-error", "ignore"), "", path)[0]?.output, "@ts-ignore");
  }
  for (const path of ["src/signal.ts", "signal.test.ts", "signal.type-tests.ts.backup.ts"])
    assert.equal(scan(source, "", path)[0]?.output, "@ts-expect-error");
});

test("both commands protect Biome settings and deduplicate overlapping --protect globs on hidden paths", (t) => {
  const tmp = temporary("biome");
  t.after(() => tmp.close());
  const repo = tmp.path;
  git(repo, ["init", "--quiet"]);
  const base = git(repo, ["write-tree"]).toString().trim();
  mkdirSync(join(repo, "pkg", ".lint"), { recursive: true });
  const paths = ["biome.json", "pkg/biome.jsonc", "pkg/.lint/rules-baseline.json", "pkg/.lint.json"];
  for (const path of paths) writeFileSync(join(repo, path), "{}");
  writeFileSync(
    join(repo, "app.ts"),
    "// biome-ignore-start lint: one\nwork();\n// biome-ignore-end lint: two",
  );
  git(repo, ["add", "--all"]);
  const tree = git(repo, ["write-tree"]).toString().trim();
  const head = git(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit-tree",
    tree,
    "-m",
    "fixture",
  ])
    .toString()
    .trim();
  for (const name of ["evidence", "audit"]) {
    const cli = fileURLToPath(new URL("../src/" + name + "-cli.js", import.meta.url));
    const globs = ["pkg/.lint/**", "pkg/.lint/*-baseline.json", "**/.lint.json", "pkg/.lint.json"];
    const args = [cli, "--repo", repo, "--json", ...globs.flatMap((glob) => ["--protect", glob])];
    const working = name === "evidence";
    args.push(...(working ? ["--base", base] : ["--head", head]));
    const result = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, working ? 1 : 0, result.stderr);
    const report = JSON.parse(result.stdout);
    const findings: { path: string; kind: string; output: string }[] = working
      ? report.findings
      : report.commits[0].findings;
    assert.deepEqual(
      findings
        .filter((f) => f.kind === "protected")
        .map((f) => f.path)
        .sort(),
      [...paths].sort(),
    );
    assert.deepEqual(
      findings.filter((f) => f.kind === "suppression").map((f) => f.output),
      ["biome-ignore-start [range] lint"],
    );
  }
});
