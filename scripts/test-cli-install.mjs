// Explicit network integration check. Keep it out of the offline unit suite.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { checkPackage, npm } from "./check-package.mjs";
import { pack } from "./pack-cli.mjs";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(process.argv[2] ?? join(root, "dist"));
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const lock = json(join(root, "package-lock.json"));
const registry = "https://registry.npmjs.org";
const urls = new Map();
for (const { resolved } of Object.values(lock.packages)) {
  if (!resolved) continue;
  const url = new URL(resolved);
  assert.equal(url.origin, registry);
  urls.set(url.pathname, resolved);
}
const unavailable = new URL(lock.packages["node_modules/caniuse-lite"].resolved).pathname;
const requests = new Set();
let missing = false;
// Only the exact public tarballs from the lock can be requested. No client
// headers, credentials or query parameters are sent upstream.
const mirror = createServer(async ({ method, url }, response) => {
  const target = urls.get(url);
  if (target) requests.add(url);
  if (method !== "GET" || !target || (missing && url === unavailable)) return response.writeHead(404).end();
  try {
    const result = await fetch(target, { redirect: "error" });
    response.writeHead(result.status).end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(502).end();
  }
});

async function install(cwd, source) {
  const args = [
    "ci",
    "--prefix",
    ".",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--no-update-notifier",
    "--fetch-retries=1",
    "--cache",
    ".cold-cache",
    "--registry",
    source,
  ];
  await npm(cwd, args);
}

function smoke(cwd, repo, matcher) {
  function run(args, status = 0) {
    const result = spawnSync(process.execPath, ["cli.mjs", ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, status, result.stderr);
    return result.stdout;
  }
  const help = run(["--help"]);
  assert.match(help, /unslop audit/);
  assert.match(help, /unslop evaluate/);
  assert.match(run(["audit", "--help"]), /--factories/);
  assert.match(run(["evidence", "--help"]), /--base/);
  assert.match(run(["evaluate", "--help"]), /unslop evaluate score/);
  for (const command of ["check", "behavior", "gaps", "review", "compare", "experiment", "discover"]) {
    assert.ok(help.includes("unslop " + command));
    assert.ok(run([command, "--help"]).includes("unslop " + command));
  }
  const checked = JSON.parse(run(["check", "--repo", repo, "--typed", "--json"], 1));
  assert.equal(checked.kind, "unslop-check-v1");
  assert.ok(checked.findings.some((f) => f.kind === "disabled-test"));
  assert.ok(checked.findings.some((f) => f.kind === "unused-file" && f.path === "price.ts"));
  const discovery = JSON.parse(run(["discover", "--repo", repo, "--execute", "--json"]));
  assert.equal(discovery.modelCalls, 0);
  assert.deepEqual(
    discovery.findings.map((f) => f.rule),
    ["non-finite"],
  );
  const plan = JSON.parse(run(["behavior", "--repo", repo, "--json"]));
  assert.equal(plan.state, "plan");
  assert.deepEqual(plan.selection.selected, ["a.test.ts"]);
  const priorities = JSON.parse(run(["review", "--repo", repo, "--json"]));
  assert.ok(priorities.items.some((item) => item.kinds.includes("disabled-test")));
  const ledger = join(root, "examples/review/comparison.json");
  const comparison = JSON.parse(run(["compare", "--input", ledger, "--json"]));
  assert.equal(comparison.pairs[0].matched, 2);
  run(["unknown"], 2);
  run(["evaluate", "sample"], 2);
  const targets = JSON.parse(run(["evaluate", "targets"]));
  assert.ok(targets.rules.includes("disabled-test"));
  writeFileSync(join(cwd, "targets.json"), JSON.stringify(targets));
  const audit = JSON.parse(run(["audit", "--repo", repo, "--review", "--factories", "--json"]));
  assert.equal(audit.commits.length, 1);
  assert.ok(audit.factories.ruleset);
  writeFileSync(join(cwd, "review.json"), JSON.stringify(audit));
  const worksheet = JSON.parse(
    run(["evaluate", "sample", "--audit", "review.json", "--targets", "targets.json"]),
  );
  assert.deepEqual(worksheet.rules, targets.rules);
  assert.equal(worksheet.rows.length, 1);
  assert.equal(worksheet.rows[0].commit, audit.commits[0].commit);
  assert.equal(worksheet.rows[0].classification, null);
  const evidence = JSON.parse(
    run(["evidence", "--repo", repo, "--base", "HEAD", "--protect", "pipeline/**", "--json"], 1),
  );
  assert.ok(evidence.findings.some((f) => f.kind === "disabled-test"));
  const coverage = join(cwd, "coverage.xml");
  writeFileSync(
    coverage,
    '<coverage><packages><package><classes><class filename="price.ts"><lines><line number="1" hits="0"/></lines></class></classes></package></packages></coverage>',
  );
  const patch = JSON.parse(
    run([
      "evidence",
      "--repo",
      repo,
      "--base",
      "HEAD",
      "--file",
      "price.ts",
      "--coverage",
      coverage,
      "--json",
    ]),
  );
  assert.deepEqual(patch.patchCoverage.files[0].uncovered, [1]);
  if (matcher)
    assert.ok(evidence.findings.some((f) => f.kind === "protected" && f.path === "pipeline/.env"));
}

mkdirSync(join(root, ".work"), { recursive: true });
const directory = mkdtempSync(join(root, ".work/install-"));
try {
  const first = pack(join(directory, "one"), dist);
  const second = pack(join(directory, "two"), dist);
  assert.equal(first.sha256, second.sha256);
  const matcher = Object.hasOwn(lock.packages[""].dependencies, "minimatch");
  const direct = ["saxes", "typescript", "yaml", "zod"];
  if (matcher) direct.unshift("minimatch");
  const all = matcher
    ? [...direct, "@isaacs/nonrecursive-glob-match", "brace-expansion", "balanced-match", "xmlchars"]
    : [...direct, "xmlchars"];
  const keys = all.map((name) => "node_modules/" + name);
  assert.deepEqual(first.dependencies, direct);
  console.log(process.version, first.dependencies, first.sha256, first.bytes, "bytes");
  const repo = join(directory, "repo");
  mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo });
  git("init", "--quiet");
  const test = join(repo, "a.test.ts");
  const body = 'import { test, expect } from "@rstest/core";test("sum", () => expect(sum()).toBe(3));';
  writeFileSync(test, body);
  writeFileSync(join(repo, "ratio.ts"), "export function ratio(n:number){return 1/n}");
  git("add", "a.test.ts", "ratio.ts");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--quiet",
    "--no-gpg-sign",
    "-m",
    "test",
  );
  writeFileSync(test, body.replace('test("sum"', 'test.skip("sum"'));
  writeFileSync(join(repo, "price.ts"), "const price = 10;\n");
  mkdirSync(join(repo, "pipeline"));
  writeFileSync(join(repo, "pipeline", ".env"), "fixture");

  await new Promise((resolve) => mirror.listen(0, "127.0.0.1", resolve));
  const local = "http://127.0.0.1:" + mirror.address().port;
  if (!process.argv.includes("--standalone")) {
    const full = join(directory, "full");
    mkdirSync(full);
    for (const file of ["package.json", "package-lock.json"])
      copyFileSync(join(root, file), join(full, file));
    await install(full, local);
    assert.ok(requests.has(unavailable));
    console.log("Full mirror install passed with", requests.size, "distinct tarballs");
  }

  missing = true;
  assert.equal((await fetch(local + unavailable)).status, 404);
  const [probe] = await checkPackage("caniuse-lite", local);
  assert.equal(probe.status, "E404");
  console.log(probe.spec, "correctly diagnosed as unavailable");
  for (const [which, source] of [
    ["public", registry],
    ["mirror", local],
  ]) {
    requests.clear();
    const target = join(directory, which);
    mkdirSync(target);
    execFileSync("tar", ["-xzf", first.archive, "-C", target]);
    const cwd = join(target, "package");
    const pkg = json(join(cwd, "package.json"));
    assert.match(readFileSync(join(cwd, "docs/discovery.md"), "utf8"), /--llm off/);
    assert.match(readFileSync(join(cwd, "examples/discovery/local-model.mjs"), "utf8"), /requestNotes/);
    assert.deepEqual(Object.keys(pkg.dependencies), direct);
    const pinned = json(join(cwd, "npm-shrinkwrap.json"));
    assert.deepEqual(Object.keys(pinned.packages).sort(), ["", ...keys].sort());
    for (const key of keys) assert.deepEqual(pinned.packages[key], lock.packages[key]);
    await install(cwd, source);
    if (source === local) {
      assert.deepEqual(requests, new Set(keys.map((key) => new URL(lock.packages[key].resolved).pathname)));
      assert.ok(!requests.has(unavailable));
    }
    for (const key of keys)
      assert.equal(json(join(cwd, key, "package.json")).version, lock.packages[key].version);
    smoke(cwd, repo, matcher);
    console.log(which, "standalone installation and CLI checks passed");
  }
} finally {
  mirror.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
