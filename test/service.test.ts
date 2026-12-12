import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { generateKeyPair, SignJWT } from "jose";
import { DAY, diffOf, digest, mac, sha256 } from "../src/core.js";
import { GitHub, type Review } from "../src/github.js";
import { initialize, registerChange, type State } from "../src/line/state.js";
import { enroll } from "../src/line/governance.js";
import { firstPhases, profile } from "./pilot.js";
import { approveRelease } from "../src/line/lifecycle.js";
import { testDatabase } from "./database.js";
import { verifyToken } from "../src/records/identity.js";
import { Controller } from "../src/service/controller.js";
import { Transactions } from "../src/service/transactions.js";
import { server } from "../src/service/server.js";
import { loadJob, RecordService } from "../src/service/records.js";
import { DockerGuest } from "../src/worker/docker.js";
import { supervise } from "../src/worker/supervisor.js";
import { verifyArtifact } from "../src/worker/verify.js";
import { gitTreeId } from "../src/source.js";
import { product } from "./product.js";
import { Operations, signCommand } from "../src/service/operations.js";
import type { Check, JobPlan, Submission } from "../src/records/contract.js";
import { key, policy, producer, attempt } from "./fixtures.js";
import { approve, doc } from "./decisions.js";

test("T1/T9.http · delivery to serialized squash over real record endpoints, stale base refused", async () => {
  const { store, j, close, real } = await testDatabase(true);
  const p = policy();
  p.scenarios.push({ id: "private-doc", author: "21", classes: ["docs"], paths: [] });
  const isolated = process.env.UNSLOP_HTTP_WORKER;
  const guest = isolated ? new DockerGuest(isolated) : undefined;
  if (guest) p.worker = guest.image;
  p.release = "separate";
  const ops = generateKeyPairSync("ed25519");
  p.authority.operators["10"] = ops.publicKey.export({ format: "pem", type: "spki" }).toString();
  const reviewer = generateKeyPairSync("ed25519");
  p.authority.operators["20"] = reviewer.publicKey.export({ format: "pem", type: "spki" }).toString();
  const s = initialize(p);
  let now = Date.now();
  enroll(s, "20", s.approved, now - 31 * DAY);
  const pilot = firstPhases(s, now);
  const config = {
    initial: p,
    key,
    profile,
    externalDigest: () => s.approved,
    challengeKey: key,
    webhookSecret: key,
    mode: "land" as const,
    sessionDirectory: ".work",
  };
  const tx = new Transactions(store, config, () => now);
  const changes = Array.from({ length: 8 }, () =>
    registerChange(s, "10", { spec: doc, agent: false, author: "10", sponsor: "10" }, key, now),
  );
  await j.save("line", "initialize", s, now);
  await j.save("pilot", "baseline", pilot, now);
  let base = "a".repeat(40),
    merged = false,
    mergedCount = 0,
    current = "",
    reviews: Review[] = [];
  const before = guest ? await product() : {},
    after = { ...before, "guide.md": "verified example" };
  const head = "b".repeat(40),
    tree = gitTreeId(after),
    land = "d".repeat(40),
    testMerge = "e".repeat(40);
  const checks: string[] = [],
    completed = new Set<string>();
  let actorType = "User",
    lostRead = true,
    dropDispatch = false,
    expireDuringPublish = false,
    expireDuringToken = false,
    protection = "strict",
    dispatchWrites = 0;
  const pr = (number: number) => ({
    number,
    state: "open",
    draft: false,
    mergeable: true,
    merged,
    merge_commit_sha: merged ? land : testMerge,
    title: "Approved human title",
    user: { id: 10, type: actorType },
    head: { sha: head, ref: "work", repo: { id: 101 } },
    base: { sha: base, ref: "main", repo: { id: 101 } },
  });
  const api = new GitHub(
    {
      token: async (_repo, scope) => {
        if (expireDuringToken && scope.contents === "write") now += p.ttlMinutes * 60000;
        return "isolated";
      },
    },
    async (url, init) => {
      const path = new URL(url).pathname.replace(/^\/repos\/example\/[^/]+/, "");
      if (path === "")
        return Response.json({
          id: 101,
          private: true,
          allow_squash_merge: true,
          squash_merge_commit_title: "PR_TITLE",
          squash_merge_commit_message: "BLANK",
        });
      if (path === "/branches/main/protection" && protection === "unavailable")
        return new Response("temporarily unavailable", { status: 503 });
      if (path === "/branches/main/protection")
        return Response.json({
          enforce_admins: { enabled: true },
          allow_force_pushes: { enabled: false },
          allow_deletions: { enabled: false },
          restrictions: { users: [], teams: [], apps: [{ id: 4001 }] },
          required_status_checks: {
            strict: protection === "strict",
            checks: [{ context: "anti-slop/verdict", app_id: 4001 }],
          },
        });
      if (/^\/pulls\/\d+$/.test(path)) return Response.json(pr(Number(path.split("/").at(-1))));
      if (path === "/git/ref/heads/main")
        return Response.json({ ref: "refs/heads/main", object: { sha: base, type: "commit" } });
      if (path.startsWith("/git/commits/")) {
        const sha = path.split("/").at(-1)!;
        if (sha === land && lostRead) {
          lostRead = false;
          return new Response("temporarily unavailable", { status: 503 });
        }
        return Response.json({
          sha,
          parents: sha === testMerge ? [{ sha: base }, { sha: head }] : [{ sha: base }],
          tree: { sha: tree },
          message: pr(1).title,
        });
      }
      if (path.startsWith("/compare/"))
        return Response.json({ status: "ahead", merge_base_commit: { sha: base } });
      if (path.endsWith("/reviews"))
        return Response.json(
          reviews.map((r) => ({ ...r, id: Number(r.id), user: { id: Number(r.user.id), type: "User" } })),
        );
      if (path.startsWith("/check-runs")) {
        const payload = JSON.parse(String(init.body));
        checks.push(payload.conclusion ?? "pending");
        if (payload.conclusion === "success" && expireDuringPublish) now += p.ttlMinutes * 60000;
        return Response.json({ ...payload, id: 41, app: { id: 4001 }, head_sha: head });
      }
      if (path.endsWith("/merge")) {
        const body = JSON.parse(String(init.body));
        assert.deepEqual(body, {
          sha: head,
          merge_method: "squash",
          commit_title: pr(1).title,
          commit_message: "",
        });
        mergedCount++;
        merged = true;
        return Response.json({ merged, sha: land });
      }
      if (path.endsWith("/dispatches")) {
        dispatchWrites++;
        if (dropDispatch) throw new Error("lost response");
        return Response.json({ workflow_run_id: path.includes("observe") ? 201 : 202 });
      }
      if (path.includes("/attempts/1")) {
        const e = (await loadJob(j, current)).execution;
        const role = path.includes("201") ? "build" : "verify";
        const snap = attempt(e, role, !completed.has(role));
        return Response.json(
          path.endsWith("jobs") ? { jobs: snap.jobs, total_count: snap.jobs.length } : snap.run,
        );
      }
      throw new Error(path);
    },
  );
  const controller = new Controller(tx, api, () => ({
    before,
    after,
    modes: {},
    diff: digest(diffOf(before, after)),
    ranges: [],
  }));
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const records = new RecordService(
    store,
    api,
    key,
    p.audience,
    async (token, aud, at) => verifyToken(token, aud, at, async () => publicKey),
    () => now,
  );
  const operations = new Operations(controller);
  const app = server({
    records,
    webhook: controller.webhook.bind(controller),
    command: operations.execute.bind(operations),
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const origin = "http://127.0.0.1:" + (app.address() as AddressInfo).port + "/v1/";
  let artifact: Buffer = Buffer.from('{"test":true}');
  const payload = JSON.stringify({ repository: { id: 101 }, number: 1 });
  const hook = (secret: string) =>
    fetch(origin + "github", {
      method: "POST",
      body: payload,
      headers: {
        "x-github-event": "pull_request",
        "x-github-delivery": "delivery-1",
        "x-hub-signature-256": "sha256=" + mac(secret, payload),
      },
    });
  try {
    const command = signCommand(
      "10",
      s.approved,
      { action: "notices" },
      ops.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      now,
    );
    const submit = (body: unknown) =>
      fetch(origin + "commands", { method: "POST", body: JSON.stringify(body) });
    assert.equal((await submit({ ...command, actor: "21" })).status, 403);
    const act = async (cmd: unknown) => {
      const message = signCommand(
        "20",
        s.approved,
        cmd,
        reviewer.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
        now,
      );
      const r = await submit(message);
      assert.equal(r.status, 200);
      return r.json();
    };
    const requests = real
      ? await Promise.all([submit(command), submit(command)])
      : [await submit(command), await submit(command)];
    assert.deepEqual(requests.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await hook("invalid")).status, 401);
    assert.equal((await hook(key)).status, 200);
    assert.deepEqual(await (await hook(key)).json(), { duplicate: true });
    actorType = "Bot";
    await assert.rejects(
      tx.run("registered", (t) => controller.reserve(t, changes[0]!.id, 1)),
      /unverified-human-author/,
    );
    actorType = "User";
    let original = "";
    for (const [i, scenario] of [
      "merge",
      "renew",
      "moved",
      "conflict",
      "checked",
      "lost",
      "publish-expiry",
      "token-expiry",
      "protection",
    ].entries()) {
      merged = false;
      reviews = [];
      completed.clear();
      if (scenario === "renew") {
        now += DAY;
        const denial = await tx.run("release", (t) => controller.release(t, original, land));
        assert.ok(!denial.release && denial.limits?.includes("expired"));
      }
      const ticket =
        scenario === "renew"
          ? await tx.run("renew", (t) => controller.renew(t, original, land))
          : await tx.run("registered", (t) =>
              controller.reserve(t, changes[Math.max(0, i - 1)]!.id, i + 1),
            );
      current = ticket.execution;
      if (scenario === "checked") tx.config.mode = "check";
      dropDispatch = scenario === "lost";
      const initialDispatchCount = dispatchWrites;
      if (scenario === "protection") {
        protection = "unavailable";
        await assert.rejects(controller.step(current), /github-503/);
        assert.deepEqual((await j.latest<State>("line"))!.pauses, []);
        assert.equal((await loadJob(j, current)).status, "reserved");
        protection = "changed";
        assert.equal(await controller.step(current), "failed");
        assert.equal((await loadJob(j, current)).reason, "policy-drift");
        assert.equal(dispatchWrites, initialDispatchCount);
        const unpause = {
          action: "unpause",
          cause: "policy-drift",
          reason: "Restored active strict protection and checked source",
        };
        const message = signCommand(
          "20",
          s.approved,
          unpause,
          reviewer.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
          now,
        );
        assert.ok(!(await submit(message)).ok);
        assert.deepEqual((await j.latest<State>("line"))!.pauses, ["policy-drift"]);
        protection = "strict";
        await act(unpause);
        assert.deepEqual((await j.latest<State>("line"))!.pauses, []);
        protection = "changed";
        const relay = signCommand(
          "10",
          s.approved,
          { action: "relay", change: "sample", session: "sample", files: ["guide.md"] },
          ops.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
          now,
        );
        const refusal = await submit(relay);
        assert.equal(refusal.status, 409);
        assert.deepEqual(await refusal.json(), { error: "unreconciled-policy-or-landing" });
        assert.deepEqual((await j.latest<State>("line"))!.pauses, ["policy-drift"]);
        protection = "strict";
        await act(unpause);
        continue;
      }
      assert.equal(await controller.step(current), "running");
      if (dropDispatch) {
        for (let poll = 0; poll < 3; poll++)
          assert.equal(await controller.step(current), "missing-dispatch-id");
        assert.equal(dispatchWrites, initialDispatchCount + 1);
        now += p.ttlMinutes * 60000;
        assert.equal(await controller.step(current), "failed");
        assert.equal((await loadJob(j, current)).reason, "expired");
        continue;
      }
      for (const role of ["build", "verify"] as const) {
        now += 500;
        const e = (await loadJob(j, current)).execution;
        const actor = producer(e, role);
        const token = await new SignJWT(actor)
          .setSubject("testing")
          .setProtectedHeader({ alg: "RS256" })
          .setIssuer("https://token.actions.githubusercontent.com")
          .sign(privateKey);
        const send = (path: string, body?: object, challenge?: string, method = "POST") =>
          fetch(origin + "executions/" + current + "/" + path, {
            method,
            headers: {
              authorization: "Bearer " + token,
              ...(challenge ? { "x-line-challenge": challenge } : {}),
            },
            body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined,
          });
        const res = await send("claim", { role });
        assert.equal(res.status, 200);
        const session = (await res.json()) as { challenge: string; plan: JobPlan; digest: string };
        assert.equal(session.plan.role, role);
        assert.equal(session.digest, digest(session.plan));
        assert.equal((await send("claim", { role })).status, 409);
        const worker = guest && scenario === "merge" ? guest : undefined;
        let observed: Check[] | undefined;
        if (role === "build") {
          if (worker) {
            const actual = await supervise(
              session.plan,
              { before, after, map: p.risk, ranges: [] },
              worker,
            );
            assert.ok(actual.bytes);
            artifact = actual.bytes;
            observed = actual.checks;
            now = Date.now();
          }
          assert.equal((await send("artifact", artifact, session.challenge, "PUT")).status, 200);
          const denied = await send("artifact", undefined, session.challenge, "GET");
          assert.equal(denied.status, 409);
          assert.deepEqual(await denied.json(), { error: "unregistered-run" });
        } else {
          const download = await send("artifact", undefined, session.challenge, "GET");
          const fetched = Buffer.from(await download.arrayBuffer());
          assert.equal(sha256(fetched), sha256(artifact));
          if (worker) {
            observed = [
              await verifyArtifact(
                session.plan,
                fetched,
                [
                  {
                    id: "private-doc",
                    entry: "src/index.js",
                    cases: [{ match: "json", input: { a: 10, b: 21 }, expected: 31 }],
                  },
                ],
                worker,
              ),
            ];
            now = Date.now();
            console.log(
              JSON.stringify({
                integration: "postgres-http",
                artifact: sha256(fetched),
                policy: s.approved,
              }),
            );
          }
        }
        const tests = p.suite.expected;
        const batch: Submission = {
          role,
          challenge: session.challenge,
          plan: session.digest,
          checks:
            observed ??
            session.plan.required.map((check) => ({
              check,
              status: "pass",
              start: now,
              end: now,
              ref: digest(check),
              ...(check === "suite"
                ? {
                    suite: {
                      planned: tests,
                      executed: tests,
                      discovered: tests,
                      failed: [],
                      skipped: [],
                      excluded: {},
                      inventory: digest(tests),
                    },
                  }
                : {}),
              ...(["holdout", "build"].includes(check) ? { artifact: sha256(artifact) } : {}),
              ...(check === "holdout" ? { scenarios: [{ id: "private-doc", passed: true }] } : {}),
            })),
        };
        const first = await send("results", batch);
        assert.equal(first.status, 200);
        assert.deepEqual(await first.json(), await (await send("results", batch)).json());
        if (scenario === "conflict") {
          const invalid = { ...batch, checks: batch.checks.slice(1) };
          assert.equal((await send("results", { ...invalid, challenge: digest("wrong") })).status, 403);
          assert.ok(!(await j.records(current)).conflict);
          assert.equal((await send("results", invalid)).status, 409);
          const records = await j.records(current);
          assert.equal(records.conflict, true);
          assert.deepEqual(records.build?.checks, batch.checks);
          assert.equal(await controller.step(current), "failed");
          break;
        }
        completed.add(role);
        assert.equal(
          await controller.step(current),
          role === "build" ? "running" : scenario === "renew" ? "release-ready" : "review",
        );
      }
      if (scenario === "conflict") continue;
      if (scenario === "renew") {
        assert.notEqual(current, original);
        const denial = await tx.run("release", (t) => controller.release(t, current, land));
        assert.ok(denial.limits?.includes("routine-human-approval"));
        const status = await tx.run("status", (t) => controller.status(t, current));
        assert.ok(status.release);
        await tx.run("approved", async (t) => {
          const job = await loadJob(j, current);
          assert.throws(() => approveRelease(t.s, job.execution, "10", status.release!, now), /approval/);
          approveRelease(t.s, job.execution, "20", status.release!, now);
        });
        const approval = await tx.run("release", (t) => controller.release(t, current, land));
        assert.ok(approval.release);
        assert.equal((await j.latest<State>("line"))!.changes[changes[0]!.id]?.merged?.execution, original);
        continue;
      }
      assert.equal(await controller.step(current), "review");
      if (scenario === "merge") {
        const change = ticket.binding.change;
        assert.deepEqual(await act({ action: "inbox" }), [{ change, mode: "review", due: now + 7 * DAY }]);
        const view = (await act({ action: "review", change })) as { tree: string; mode: string };
        assert.equal(view.tree, tree);
        assert.equal(view.mode, "review");
        assert.deepEqual(
          await act({ action: "respond", change, tree, choice: "approve", reason: "Tested example" }),
          { recorded: true },
        );
        const status = (await act({ action: "status", execution: current })) as {
          reviewLimits: string[];
          merge: string;
        };
        assert.ok(status.merge);
        assert.ok(status.reviewLimits.includes("routine-human-approval"));
        const packet = (await act({ action: "packet", execution: current })) as {
          binding: unknown;
          spec: unknown;
        };
        assert.deepEqual(packet.binding, ticket.binding);
        assert.deepEqual(packet.spec, doc);
      }
      now += 1000;
      reviews = [approve((await j.latest<State>("line"))!, ticket.binding, "20", "merge", now)];
      assert.equal(await controller.step(current), "landing");
      if (scenario === "checked") {
        assert.equal(await controller.step(current), "checked");
        const job = await loadJob(j, current);
        assert.equal(job.reason, "rehearsal-only");
        assert.equal(job.published, undefined);
        tx.config.mode = "land";
        assert.equal((await controller.queue()).includes(current), false);
        assert.equal(await controller.step(current), "checked");
        continue;
      }
      if (scenario === "moved") base = "f".repeat(40);
      else original = current;
      expireDuringPublish = scenario === "publish-expiry";
      expireDuringToken = scenario === "token-expiry";
      if (i === 0) {
        assert.equal(await controller.step(current), "landing-uncertain");
        assert.equal(mergedCount, 1);
        assert.ok((await loadJob(j, current)).published);
        assert.equal((await j.latest<State>("line"))!.changes[ticket.binding.change]?.merged, undefined);
      }
      assert.equal(await controller.step(current), i === 0 ? "landed" : "failed");
      if (expireDuringPublish || expireDuringToken) {
        const stale = await loadJob(j, current);
        assert.equal(stale.reason, "expired");
        assert.equal(stale.published, undefined);
        assert.ok(stale.blockedAt! >= stale.execution.expires);
        assert.equal(merged, false);
        assert.deepEqual(checks.slice(-3), ["pending", "success", "failure"]);
      }
      const bundle = await j.latest<{ merge?: { verified: boolean } }>("bundle/" + current);
      assert.equal(bundle?.merge?.verified, i === 0 ? true : undefined);
    }
    assert.equal(mergedCount, 1);
    assert.deepEqual(checks, [
      "pending",
      "success",
      "pending",
      "failure",
      "pending",
      "failure",
      "pending",
      "failure",
      "pending",
      "failure",
      "pending",
      "success",
      "failure",
      "pending",
      "success",
      "failure",
    ]);
    assert.equal((await j.streams("execution/")).length, 9);
  } finally {
    app.close();
    await close();
  }
});
