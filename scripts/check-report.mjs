import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { manifest, coverage } from "./manifest.mjs";
const report = JSON.parse(readFileSync(process.argv[2] ?? "acceptance/v0.4.9.json", "utf8"));
assert.equal(report.scope, "local-fixtures");
assert.equal(report.version, JSON.parse(readFileSync("package.json", "utf8")).version);
assert.ok(Date.parse(report.started) <= Date.parse(report.completed));
assert.deepEqual(report.inputs, manifest(), "Inputs changed. Rerun npm run verify.");
assert.ok(report.tests.every((t) => t.result === "pass"));
assert.deepEqual(report.cases, coverage(report.tests));
assert.deepEqual(
  report.groups.map((g) => g.name),
  ["core", "worker", "builder", "postgres", "hosted"],
);
assert.equal(new Set(report.tests.map((t) => t.group + "/" + t.id)).size, report.tests.length);
assert.equal(
  report.groups.reduce((n, g) => n + g.passed, 0),
  report.tests.length,
);
for (const g of report.groups) {
  assert.ok(g.passed > 0 && g.ms >= 0);
  assert.equal(report.tests.filter((t) => t.group === g.name).length, g.passed);
}
const { builder, worker, postgres } = report.observations;
assert.deepEqual(report.observations.hosted, {
  integration: "hosted",
  mode: "measure",
  instances: 2,
  tlsRoles: 2,
  duplicate: true,
  replay: 409,
});
assert.match(report.images.controller, /^sha256:[a-f0-9]{64}$/);
const routes = JSON.parse(readFileSync("src/access-routes.json", "utf8"));
assert.equal(builder.network, "none");
assert.deepEqual(builder.interfaces, ["lo"]);
assert.equal(builder.positive, true);
assert.equal(builder.privileged, false);
assert.equal(builder.uid, 1000);
assert.equal(builder.mounts, 1);
assert.deepEqual(builder.credentials, []);
assert.match(builder.before, /^[0-9a-f]{64}$/);
assert.equal(builder.before, builder.after);
assert.equal(builder.results.length, 2 * Object.keys(routes).length);
for (const credential of [true, false]) {
  const observations = builder.results.filter((r) => r.credential === credential);
  assert.deepEqual(observations.map((r) => r.id).sort(), Object.keys(routes).sort());
  for (const r of observations) {
    assert.equal(r.route, routes[r.id]);
    assert.equal(r.denied, true);
    assert.ok(r.id === "ls-remote" ? r.status === 128 : ["ENETUNREACH", "EHOSTUNREACH"].includes(r.status));
  }
}
assert.match(worker.artifact, /^[0-9a-f]{64}$/);
assert.equal(worker.artifact, postgres.artifact);
assert.equal(worker.policy, report.policies.worker);
assert.equal(postgres.policy, report.policies.postgresHttp);
assert.equal(report.seeded.policy, report.policies.example);
for (const field of ["example", "snapshot", "worker", "postgresHttp"])
  assert.match(report.policies[field], /^[0-9a-f]{64}$/);
assert.ok(worker.executions > 0 && worker.checks.includes("suite") && worker.checks.includes("mutation"));
assert.ok(report.observations.overflow.executions > 25);
assert.equal(report.observations.overflow.executions - 25, report.observations.overflow.overrun);
assert.equal(report.seeded.passed, true);
assert.ok(report.seeded.results.some((t) => t.kind === "clean"));
assert.ok(report.seeded.results.some((t) => t.kind === "shortcut"));
assert.ok(report.seeded.results.every((t) => t.passed && t.missing.length === 0));
assert.equal(report.enforcement, false);
console.log("Verified input manifest and local results for " + report.tests.length + " test executions.");
