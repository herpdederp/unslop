import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import { digest, mac } from "../src/core.js";
import { apiVersion, authenticateWebhook, GitHub } from "../src/github.js";
import {
  accept,
  append,
  claim,
  registerDispatch,
  reserve,
  verifyRecords,
  type Records,
} from "../src/records/contract.js";
import { reconcileAttempt, verifyToken } from "../src/records/identity.js";
import { actions, attempt, binding, complete, key, policy, producer } from "./fixtures.js";

test("T1.origin · only exact current producers, complete suite and tested bytes reach review", async () => {
  const { e, records, current, api, now, build, verify } = await complete();
  const check = (r: Records | undefined) => verifyRecords(e, r, current, api, now);
  assert.equal((await check(records)).status, "success");
  assert.throws(() => accept(e, build.body, verify!.claims, now), /unregistered-producer/);
  assert.throws(
    () =>
      accept(
        e,
        { ...build.body, checks: build.body.checks.filter((c) => c.check !== "suite") },
        build.claims,
        now,
      ),
    /batch/,
  );
  for (const mutate of ["failed", "skipped", "empty", "extra", "artifact", "writer", "required"]) {
    const unsafe = structuredClone(records);
    const tests = unsafe.build!.checks.find((c) => c.check === "suite")!.suite!;
    if (mutate === "failed") tests.failed.push(tests.executed[0]!);
    if (mutate === "skipped") tests.skipped.push(tests.executed[0]!);
    if (mutate === "empty") tests.executed = [];
    if (mutate === "extra") tests.discovered.push("surprise");
    if (mutate === "artifact") unsafe.verify!.checks[0]!.artifact = digest("other");
    if (mutate === "writer") unsafe.build!.receipt.producer.repoId = "666";
    if (mutate === "required") unsafe.build!.checks.pop();
    for (const batch of [unsafe.build!, unsafe.verify!]) batch.receipt.batch = digest(batch.checks);
    assert.equal((await check(unsafe)).status, "failure", mutate);
  }
  for (const conclusion of ["neutral", "skipped", "cancelled", "timed_out", "failure"]) {
    const snap = attempt(e, "build");
    snap.jobs[0]!.steps![1]!.conclusion = conclusion;
    assert.equal(reconcileAttempt(snap, e.build.observer, e.build.writer!), "failure");
  }
  assert.equal((await check({})).status, "failure");
  assert.equal(
    (await verifyRecords(e, records, { ...current, tree: "e".repeat(40) }, api, now)).reason,
    "stale",
  );
  assert.equal((await verifyRecords(e, records, current, actions(e, true), now)).status, "pending");
});
test("T9.replay · role, claim, head and plan binding, retransmission and conflict", async () => {
  const { e, records, current, api, now, build } = await complete();
  const { claims, body } = build;
  for (const override of [
    { workflow_sha: "0".repeat(40) },
    { run_attempt: "2" },
    { run_id: "1" },
    { repository_id: "777" },
    { check_run_id: "7" },
  ]) {
    assert.throws(() => accept(e, body, { ...claims, ...override }, now));
  }
  assert.throws(() => accept(e, { ...body, challenge: digest("bad") }, claims, now));
  assert.throws(() => accept(e, { ...body, plan: digest("old") }, claims, now));
  await assert.rejects(claim(e, "build", claims, key, now, actions(e, true)), /already-claimed/);
  assert.deepEqual(append(records, accept(e, body, claims, now)), build.result.receipt);
  const changed = structuredClone(body);
  changed.checks[0]!.status = "fail";
  assert.equal(append(records, accept(e, changed, claims, now)), "conflict");
  assert.deepEqual(records.build, build.result);
  assert.equal((await verifyRecords(e, records, current, api, now)).reason, "conflict");
  const newer = await complete();
  assert.throws(() => accept(newer.e, body, claims, newer.now), /unbound/);
  const unavailable = async () => {
    throw new Error("outage");
  };
  assert.equal(
    (await verifyRecords(newer.e, newer.records, current, { attempt: unavailable }, newer.now)).status,
    "pending",
  );
  assert.equal((await verifyRecords(newer.e, undefined, current, api, newer.now)).status, "pending");
  assert.equal((await verifyRecords(newer.e, undefined, current, api, newer.e.expires)).reason, "expired");
});
test("T9.claim · missing dispatch ID and unrelated job cannot register", async () => {
  const p = policy(),
    now = Date.now(),
    current = binding(p);
  const e = reserve(current, p, { phase: 1, scenarios: [] }, key, now);
  const missing = structuredClone(e);
  registerDispatch(missing, "build", undefined, now);
  assert.equal((await verifyRecords(missing, {}, current, actions(e), now)).status, "pending");
  assert.throws(() => registerDispatch(missing, "build", "1", now), /closed/);
  registerDispatch(e, "build", "88", now);
  const snap = attempt(e, "build", true);
  snap.jobs[0]!.check_run_url += "7";
  await assert.rejects(
    claim(e, "build", producer(e, "build"), key, now, { attempt: async () => snap }),
    /unregistered-job/,
  );
});
test("T9.oidc · signed Actions token with dedicated audience, issuer, expiry and check-run claim", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const {
    build: { claims },
    now,
  } = await complete();
  const token = await new SignJWT(claims)
    .setSubject("repo:example/private-ci:ref:refs/heads/main")
    .setIssuer("https://token.actions.githubusercontent.com")
    .setProtectedHeader({ alg: "RS256" })
    .sign(privateKey);
  const resolve = async () => publicKey;
  assert.deepEqual(await verifyToken(token, claims.aud, now, resolve), claims);
  await assert.rejects(verifyToken(token, "https://wrong.invalid", now, resolve), /invalid-actions-token/);
  await assert.rejects(verifyToken(token, claims.aud, now + 600_000, resolve), /invalid-actions-token/);
  await assert.rejects(
    verifyToken(token.slice(0, -9) + "xxxxx", claims.aud, now, resolve),
    /invalid-actions-token/,
  );
});
test("T9.pagination · pinned dispatch, exact attempt and required job on second page", async () => {
  const { e } = await complete();
  const { run, jobs } = attempt(e, "build");
  const o = e.build.observer;
  let omit = false;
  const calls: string[] = [];
  const api = new GitHub({ token: async () => "fake" }, async (url, init) => {
    calls.push(url);
    assert.equal(new Headers(init.headers).get("X-GitHub-Api-Version"), apiVersion);
    if (url.endsWith("dispatches")) {
      assert.deepEqual(JSON.parse(String(init.body)), { ref: "main", inputs: { execution: e.id } });
      return Response.json({ workflow_run_id: 201 });
    }
    assert.ok(url.includes("/actions/runs/201/attempts/1"));
    if (!url.includes("/jobs?"))
      return Response.json({ ...run, id: 201, repository: { ...run.repository, id: 102 } });
    const second = new URL(url).searchParams.get("page") === "2";
    const page = second
      ? [{ ...jobs[0], id: 500, name: omit ? "elsewhere" : o.job }]
      : Array.from({ length: 100 }, (_, i) => ({ ...jobs[0], id: i + 1, name: "ancillary" + i }));
    return Response.json({ total_count: 101, jobs: page });
  });
  assert.equal(await api.dispatch(o, e.id), "201");
  assert.equal(reconcileAttempt(await api.attempt(o, "201"), o, e.build.writer!), "success");
  omit = true;
  assert.equal(reconcileAttempt(await api.attempt(o, "201"), o, e.build.writer!), "failure");
  assert.equal(calls.filter((u) => u.includes("page=2")).length, 2);
});
test("T9.webhook · exact bytes required", () => {
  const body = Buffer.from('{"id":1}');
  authenticateWebhook(body, "sha256=" + mac(key, body), key);
  assert.throws(() => authenticateWebhook(Buffer.from('{"id":2}'), "sha256=" + mac(key, body), key));
});
