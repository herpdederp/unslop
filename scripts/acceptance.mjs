import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { manifest, coverage } from "./manifest.mjs";
import { parsePolicy } from "../dist/src/policy.js";
import { digest } from "../dist/src/core.js";
import { replay } from "../dist/src/inspection/replay.js";

const {
  values: { integration, release },
} = parseArgs({ options: { integration: { type: "boolean" }, release: { type: "boolean" } } });
assert.ok(!integration || !release);
const started = new Date(),
  inputs = manifest();
const policy = parsePolicy(readFileSync("examples/policy.yaml", "utf8"));
const seeded = replay(policy);
assert.ok(seeded.passed, "Seeded replay failed");
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (/^(UNSLOP_|LINE_|PRODUCT_READ_TOKEN|ACTIONS_ID_TOKEN)/.test(name)) delete env[name];
}
const observations = {},
  groups = [],
  tests = [];
function run(bin, args, extra = {}, timeout = 900000) {
  const result = spawnSync(bin, args, {
    windowsHide: true,
    encoding: "utf8",
    env: { ...env, ...extra },
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(result.stdout.slice(-6000), result.stderr.slice(-2500));
    throw new Error(bin + " failed (" + result.status + ")");
  }
  return result.stdout.trim();
}
function docker(...args) {
  return run("docker", args);
}
function build(role) {
  console.log("Building disposable " + role + " image");
  const file = role === "controller" ? "Dockerfile" : "deploy/" + role + "/Dockerfile";
  const answer = docker("build", "--quiet", "--file", file, ".");
  const image = answer.split(/\r?\n/).at(-1);
  assert.match(image, /^sha256:[a-f\d]{64}$/);
  assert.equal(docker("image", "inspect", image, "--format", "{{.Id}}"), image);
  return image;
}
function collect(group, args, extra = {}) {
  console.log("Running " + group);
  const at = Date.now(),
    output = run(process.execPath, args, extra);
  const ok = Array.from(output.matchAll(/^ok \d+ - (T\S+) · (.+)$/gm));
  const count = Array.from(output.matchAll(/^# tests (\d+)$/gm)).reduce(
    (total, row) => total + Number(row[1]),
    0,
  );
  assert.ok(
    count && count === ok.length && !/^not ok |^# (?:cancelled|skipped|todo|fail) [1-9]/m.test(output),
    "Incomplete test output in " + group,
  );
  groups.push({ name: group, passed: count, ms: Date.now() - at });
  for (const [, id, exercise] of ok) {
    assert.ok(!tests.some((test) => test.group === group && test.id === id), "duplicate fixture " + id);
    tests.push({ group, id, exercise, result: "pass" });
  }
  for (const line of output.split(/\r?\n/).filter((s) => s.startsWith("# {"))) {
    const data = JSON.parse(line.slice(2));
    if (data.integration === "postgres-http") observations.postgres = data;
    else if (data.integration === "hosted") observations.hosted = data;
    else if (data.network === "none" && data.results) observations.builder = data;
    else if (data.artifact && data.checks) observations.worker = data;
    else if (data.overrun !== undefined) observations.overflow = data;
  }
  console.log("Passed " + count + " " + group + " tests");
}
const suites = readdirSync("test")
  .filter((file) => file.endsWith(".test.ts"))
  .sort()
  .map((file) => "dist/test/" + file.replace(/ts$/, "js"));
if (!integration) collect("core", ["--test", "--test-reporter=tap", "--test-concurrency=2", ...suites]);
const engine = docker("version", "--format", "{{.Server.Version}}");
const worker = build("worker");
collect(
  "worker",
  [
    "--test",
    "--test-reporter=tap",
    "--test-concurrency=1",
    "dist/test/worker.integration.js",
    "dist/test/trim.integration.js",
  ],
  { UNSLOP_TEST_IMAGE: worker },
);
const builder = build("builder");
collect("builder", ["--test", "--test-reporter=tap", "dist/test/builder.integration.js"], {
  UNSLOP_BUILDER_IMAGE: builder,
});
collect("postgres", ["scripts/postgres-test.mjs"], { UNSLOP_HTTP_WORKER: worker });
const controller = build("controller");
const postgres = readFileSync("scripts/postgres-test.mjs", "utf8").match(/postgres@sha256:[a-f\d]{64}/)[0];
collect("hosted", ["--test", "--test-reporter=tap", "dist/test/hosted.integration.js"], {
  UNSLOP_CONTROLLER_IMAGE: controller,
  UNSLOP_POSTGRES_IMAGE: postgres,
});
assert.equal(observations.hosted.tlsRoles, 2);
assert.equal(observations.worker.artifact, observations.postgres.artifact);
assert.equal(observations.builder.results.length, 30);
assert.ok(observations.overflow.executions > 25);
assert.equal(observations.overflow.executions - 25, observations.overflow.overrun);
assert.equal(manifest().sha256, inputs.sha256, "Inputs changed during verification. Repeat the run.");
const summary = {
  scope: "local-fixtures",
  version: "0.4.9",
  enforcement: false,
  constraints: [
    "GitHub API, job claims, identities and operator actions use local fixtures.",
    "Isolated fixtures use a synthetic TypeScript product and disposable credentials.",
    "Actual installation access, human blinding, deployment and elapsed pilot outcomes remain unverified.",
  ],
  started: started.toISOString(),
  completed: new Date().toISOString(),
  inputs,
  host: { node: process.version, platform: process.platform, arch: process.arch, docker: engine },
  images: {
    worker,
    builder,
    controller,
    postgres,
  },
  policies: {
    example: digest(policy),
    snapshot: digest({ ...policy, history: "snapshot" }),
    worker: observations.worker.policy,
    postgresHttp: observations.postgres.policy,
    variants: "Fixtures override test fields. The source manifest identifies each variant.",
  },
  groups,
  observations,
  seeded,
  tests,
  cases: integration ? undefined : coverage(tests),
};
const folder = release ? "acceptance" : "reports";
mkdirSync(folder, { recursive: true });
const file = folder + "/" + (release ? "v0.4.9" : integration ? "integration" : "latest") + ".json";
writeFileSync(file, JSON.stringify(summary, null, 2) + "\n");
console.log("Saved " + file + " with " + tests.length + " passing test executions. No live pilot was run.");
