import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { z } from "zod";
import { generateKeyPairSync, sign as signBytes, X509Certificate } from "node:crypto";
import poolerCA from "../src/records/supabase-ca.json" with { type: "json" };
import type { AddressInfo } from "node:net";
import { canonical, digest, mac } from "../src/core.js";
import { measurementSchema } from "../src/policy.js";
import { prepareHost, targetSchema, verifyLink } from "../src/hosting.js";
import { MeasurementLine, audienceApproval, stageAudience } from "../src/service/measurement.js";
import { cloudRoutes, cloudSettings } from "../src/service/runtime.js";
import { signCommand } from "../src/service/operations.js";
import { server } from "../src/service/server.js";
import { Transactions } from "../src/service/transactions.js";
import { testDatabase } from "./database.js";
import { buildThreshold } from "./pilot.js";
import type { Claims } from "../src/records/identity.js";
import { key, policy } from "./fixtures.js";

test("T8.pooler · verify the pinned Supabase database root certificate", () => {
  const ca = new X509Certificate(poolerCA.certificate);
  assert.ok(ca.ca && ca.verify(ca.publicKey));
  assert.equal(
    ca.fingerprint256,
    "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA",
  );
  assert.ok(ca.validFromDate.getTime() <= Date.now() && Date.now() < ca.validToDate.getTime());
});

test("T8.install · require the selected link and keep private keys and login passwords out of migrations", () => {
  const target = targetSchema.parse({
    scope: "owner",
    team: "team_example",
    project: "prj_example",
    database: "abcdefghijklmnopqrst",
    pooler: "aws-0-us-west-1.pooler.supabase.com",
    maintainer: "10",
  });
  const link = { projectName: "unslop", orgId: target.team, projectId: target.project };
  verifyLink(target, link);
  for (const change of [
    { projectName: "unrelated" },
    { orgId: "team_second" },
    { projectId: "prj_second" },
  ])
    assert.throws(() => verifyLink(target, { ...link, ...change }));
  const { sql, profile, environment, operator } = prepareHost(target);
  assert.match(operator, /PRIVATE KEY/);
  assert.match(profile.publicKey, /PUBLIC KEY/);
  assert.equal(environment.LINE_APPROVED_DIGEST, digest(profile));
  assert.ok(!canonical(environment).includes(operator));
  assert.equal(sql.split("SCRAM-SHA-256").length, 3);
  for (const url of [environment.LINE_CONTROLLER_DATABASE, environment.LINE_INGEST_DATABASE]) {
    const { password } = new URL(url);
    assert.equal(password.length, 64);
    assert.ok(!sql.includes(password));
  }
  assert.throws(() => targetSchema.parse({ ...target, pooler: "not-supabase.example.com" }));
});

test("T8/T9.audience · correct only the initial OIDC audience with a maintainer signature before preflight", async () => {
  const { profile, privateKey } = fixture();
  const observers = {
    build: { id: "201", name: "example/ci", revision: "1".repeat(40) },
    verify: { id: "202", name: "example/verify", revision: "2".repeat(40) },
    audience: "https://github.com/example/pilot/aud",
  };
  const previous = { ...profile, observers };
  const next = {
    ...profile,
    observers: { ...observers, audience: "https://service.example.test/v1/observers" },
  };
  const proof = audienceApproval(previous, next);
  const signature = signBytes(null, Buffer.from(canonical(proof)), privateKey).toString("base64");
  const { store, j, close } = await testDatabase();
  const old = new MeasurementLine(store, previous, key);
  const corrected = new MeasurementLine(store, next, key);
  try {
    await assert.rejects(old.start(), /invalid-observer-audience/);
    await j.save("measurement", "configured", previous);
    await assert.rejects(corrected.start(), /profile-mismatch/);
    await assert.rejects(stageAudience(store, next, "bad"), /invalid-audience-approval/);
    await assert.rejects(stageAudience(store, { ...next, maintainer: "500" }, signature), /audience-only/);
    await assert.rejects(
      stageAudience(
        store,
        {
          ...next,
          observers: { ...next.observers, build: { ...observers.build, revision: "b".repeat(40) } },
        },
        signature,
      ),
      /audience-only/,
    );
    await stageAudience(store, next, signature);
    await stageAudience(store, next, signature);
    assert.equal((await j.history("audience/pending")).length, 1);
    await old.check();
    await assert.rejects(corrected.check(), /profile-mismatch/);
    const different = new MeasurementLine(
      store,
      { ...next, observers: { ...observers, audience: "https://other.example.test" } },
      key,
    );
    await assert.rejects(different.start(), /invalid-audience-approval/);
    await corrected.start();
    await corrected.start();
    await assert.rejects(old.check(), /profile-mismatch/);
    await assert.rejects(old.start(), /audience-locked/);
    assert.equal((await j.history("measurement")).length, 2);
    assert.equal((await j.history("audience/applied")).length, 1);
    assert.equal(await j.latest("pilot"), undefined);
    await assert.rejects(stageAudience(store, previous, signature), /audience-locked/);
  } finally {
    await close();
  }
});

test("T9.preflight · require independent private repository and pinned workflow claims without granting evidence", async () => {
  const { profile, p } = fixture();
  const build = { id: "201", name: "example/ci", revision: "1".repeat(40) };
  const verify = { id: "202", name: "example/verify", revision: "2".repeat(40) };
  const observers = { build, verify, audience: p.audience };
  const input = { ...profile, observers };
  assert.throws(() => measurementSchema.parse({ ...input, observers: { ...observers, build: verify } }));
  assert.throws(() => measurementSchema.parse({ ...input, product: undefined }));
  const { store, j, close } = await testDatabase();
  const claims: Claims = {
    repository_id: build.id,
    repository: build.name,
    repository_visibility: "private",
    aud: p.audience,
    event_name: "workflow_dispatch",
    workflow_ref: build.name + "/.github/workflows/preflight.yml@refs/heads/main",
    workflow_sha: build.revision,
    run_id: "1",
    run_attempt: "1",
    check_run_id: "123",
    iat: 1,
    exp: 2,
  };
  const line = new MeasurementLine(store, input, key, Date.now, async (_token, audience) => {
    assert.equal(audience, observers.audience);
    return claims;
  });
  try {
    await line.start();
    await assert.rejects(line.preflight("verify", "test"), /unregistered-producer/);
    claims.repository_visibility = undefined;
    await assert.rejects(line.preflight("build", "test"), /private-observer-required/);
    claims.repository_visibility = "private";
    claims.workflow_sha = verify.revision;
    await assert.rejects(line.preflight("build", "test"), /unregistered-producer/);
    claims.workflow_sha = build.revision;
    assert.equal((await line.preflight("build", "test")).revision, build.revision);
    await line.preflight("build", "test");
    assert.equal((await j.history("preflight/build/1")).length, 1);
    await assert.rejects(stageAudience(store, input, "bad"), /audience-locked/);
    claims.check_run_id = "999";
    await assert.rejects(line.preflight("build", "test"), /preflight-conflict/);
    assert.equal((await j.streams("execution/")).length, 0);
    assert.equal((await j.streams("observation/")).length, 0);
    assert.equal(await j.latest("pilot"), undefined);
  } finally {
    await close();
  }
});

function fixture() {
  const op = generateKeyPairSync("ed25519");
  const privateKey = op.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const p = policy("full");
  const { id, branch, name } = p.product;
  const profile = measurementSchema.parse({
    kind: "measurement",
    product: { id, branch, name, private: true },
    maintainer: p.authority.maintainer,
    publicKey: op.publicKey.export({ type: "spki", format: "pem" }).toString(),
  });
  p.authority.operators[profile.maintainer] = profile.publicKey;
  const approved = digest(profile);
  const env = {
    LINE_CONTROLLER_DATABASE:
      "postgresql://line_controller.abcdefghijklmnopqrst:a@aws-0-us-west-1.pooler.supabase.com:6543/postgres",
    LINE_INGEST_DATABASE:
      "postgresql://line_ingest.abcdefghijklmnopqrst:b@aws-0-us-west-1.pooler.supabase.com:6543/postgres",
    LINE_WEBHOOK_SECRET: key,
    LINE_MODE: "measure",
    LINE_MEASUREMENT_JSON: canonical(profile),
    LINE_APPROVED_DIGEST: approved,
    CRON_SECRET: digest("cron"),
  };
  return {
    p,
    profile,
    approved,
    env,
    privateKey,
    sign: (command: unknown, at = Date.now()) =>
      signCommand(profile.maintainer, approved, command, privateKey, at),
  };
}

test("T8.cloud-settings · reject wrong approval, pooled roles, authority and enforcement changes", () => {
  const { env, profile } = fixture();
  assert.equal(cloudSettings(env).PORT, 8080);
  for (const change of [
    { LINE_MODE: "check" },
    { LINE_MODE: "land" },
    { LINE_MODE: undefined },
    { CRON_SECRET: key },
    { LINE_POLICY_JSON: env.LINE_MEASUREMENT_JSON },
    { LINE_APP_PRIVATE_KEY: "app" },
    { LINE_APPROVED_DIGEST: digest("changed") },
    { LINE_INGEST_DATABASE: env.LINE_CONTROLLER_DATABASE },
    { LINE_CONTROLLER_DATABASE: env.LINE_CONTROLLER_DATABASE + "?sslmode=disable" },
    { LINE_INGEST_DATABASE: env.LINE_INGEST_DATABASE.replace("abcdefgh", "abceefgh") },
    { LINE_INGEST_DATABASE: env.LINE_INGEST_DATABASE.replace(":b@", ":a@") },
    { LINE_CONTROLLER_DATABASE: env.LINE_CONTROLLER_DATABASE.replace("pooler.", "spoof.") },
  ])
    assert.throws(() => cloudSettings({ ...env, ...change }));
  assert.throws(() => measurementSchema.parse({ ...profile, publicKey: "invalid" }));
  assert.throws(() =>
    measurementSchema.parse({ ...profile, product: { ...profile.product, private: false } }),
  );
});

test("T9.cloud-http · signed webhooks, delivery deduplication, cron authentication and operator replay", async () => {
  const { env, p, sign } = fixture();
  const { store, close, j } = await testDatabase();
  const routes = await cloudRoutes(
    Object.assign(store, { checkRoles: async () => {} }),
    cloudSettings(env),
  );
  const app = server(routes);
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const url = "http://127.0.0.1:" + (app.address() as AddressInfo).port;
  const request = async (
    path: string,
    status: number,
    body?: string,
    headers: Record<string, string> = {},
  ) => {
    const result = await fetch(url + path, { method: body === undefined ? "GET" : "POST", body, headers });
    const data = await result.json();
    assert.equal(result.status, status, JSON.stringify(data));
    assert.equal(result.headers.get("cache-control"), "no-store");
    return data;
  };
  try {
    assert.deepEqual(await request("/health", 200), {
      status: "up",
      mode: "measure",
      enrolled: false,
      phase: 0,
    });
    await request("/internal/reconcile", 401);
    await request("/internal/reconcile", 401, undefined, { authorization: "Bearer wrong" });
    await request("/internal/reconcile", 200, undefined, { authorization: "Bearer " + env.CRON_SECRET });
    await request("/v1/executions/" + "a".repeat(48) + "/claim", 404, "{}");
    const payload = {
      repository: { id: Number(p.product.id), full_name: p.product.name, private: true },
      after: "b".repeat(40),
      commits: [{ message: "private description" }],
    };
    const body = JSON.stringify(payload, null, 2);
    const headers = (input: string, delivery = "id1") => ({
      "x-github-delivery": delivery,
      "x-github-event": "push",
      "x-hub-signature-256": "sha256=" + mac(key, Buffer.from(input)),
    });
    await request("/v1/github", 401, canonical(payload), headers(body));
    const foreign = body.replace(p.product.name, "unregistered/product");
    await request("/v1/github", 403, foreign, headers(foreign));
    assert.deepEqual(await request("/v1/github", 200, body, headers(body)), { accepted: true });
    for (const name of ["id1", "id2"])
      assert.deepEqual(await request("/v1/github", 200, body, headers(body, name)), { duplicate: true });
    await request("/v1/github", 409, body + " ", headers(body + " "));
    const report = sign({ action: "report" });
    await request("/v1/commands", 403, canonical({ ...report, actor: "424242" }));
    await request("/v1/commands", 403, canonical({ ...report, signature: "invalid" }));
    await request("/v1/commands", 403, canonical(sign({ action: "report" }, Date.now() - 300001)));
    await request("/v1/commands", 403, canonical(sign({ action: "enroll", digest: digest(p) })));
    const value = z
      .looseObject({
        signals: z.array(z.unknown()),
        baseline: z.object({ changes: z.int() }),
        pilot: z.object({ started: z.int().optional() }),
      })
      .parse(await request("/v1/commands", 200, canonical(report)));
    assert.equal(value.signals.length, 1);
    assert.equal(value.baseline.changes, 0);
    assert.equal(value.pilot.started, undefined);
    assert.ok(!canonical(value).includes("private description"));
    await request("/v1/commands", 409, canonical(report));
    assert.equal((await j.streams("operator/")).length, 1);
    assert.equal(await j.latest("line"), undefined);
  } finally {
    await new Promise<void>((resolve) => app.close(() => resolve()));
    await close();
  }
});

test("T8/T10.cloud-baseline · sticky product and threshold, signed observations and one-way policy handover", async () => {
  const { p, profile, sign } = fixture();
  const { store, j, close } = await testDatabase();
  const line = new MeasurementLine(store, profile, key);
  try {
    const before = new MeasurementLine(store, { ...profile, product: undefined }, key);
    await before.start();
    await line.start();
    await line.start();
    await assert.rejects(before.check(), /profile-mismatch/);
    const other = new MeasurementLine(store, { ...profile, maintainer: "1999" }, key);
    await assert.rejects(other.start(), /profile-mismatch/);
    const record = (at: number) => ({
      action: "observe",
      observation: {
        id: "case",
        spec: "guide",
        created: at,
        classes: ["docs"],
        modules: ["guide"],
        evidence: digest("record"),
        attempts: [
          { id: "one", model: "fixture", prompt: "revision", tokens: 10, human: 23, ci: 6, bounced: false },
        ],
        reviewed: true,
        intervention: false,
        escaped: false,
        resolution: { kind: "released", at, sha: "a".repeat(40) },
        rework: null,
      },
    });
    await assert.rejects(line.command(sign(record(Date.now()))), /record-threshold-first/);
    const threshold = { action: "threshold", rule: buildThreshold(p) };
    await line.command(sign(threshold));
    await assert.rejects(stageAudience(store, profile, "bad"), /audience-locked/);
    await assert.rejects(line.command(sign(threshold)), /baseline-already-started/);
    await line.command(sign(record(Date.now())));
    const report = (await line.command(sign({ action: "report" }))) as {
      baseline: { humanMinutesPerSpec: number };
    };
    assert.equal(report.baseline.humanMinutesPerSpec, 23);
    const tx = (initial: typeof p) =>
      new Transactions(store, {
        initial,
        externalDigest: () => digest(initial),
        key,
        challengeKey: key,
        webhookSecret: key,
        mode: "measure",
        profile: digest("staged"),
        sessionDirectory: ".work",
      });
    for (const changed of [
      { product: { ...p.product, id: "999" } },
      { ciBudgetMinutes: p.ciBudgetMinutes + 1 },
      { authority: { ...p.authority, operators: {} } },
    ])
      await assert.rejects(
        tx({ ...p, ...changed }).run("startup", async () => {}),
        /baseline-does-not-match/,
      );
    await tx(p).run("startup", async ({ s, pilot }) => {
      assert.deepEqual(pilot.rule, threshold.rule);
      assert.equal(s.phase, 0);
      assert.ok(!s.enrolled);
    });
    await assert.rejects(line.command(sign({ action: "report" })), /profile-retired/);
    assert.equal((await j.streams("observation/")).length, 1);
  } finally {
    await close();
  }
});
