import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { DAY, digest } from "../src/core.js";
import { GitHub } from "../src/github.js";
import { type State } from "../src/line/state.js";
import { advance, canEnforce, recordThreshold, type Pilot } from "../src/line/phases.js";
import { Operations, signCommand } from "../src/service/operations.js";
import { Transactions } from "../src/service/transactions.js";
import { Controller } from "../src/service/controller.js";
import { exerciseSelector } from "../src/trim/decoys.js";
import { key, policy } from "./fixtures.js";
import { freeze, recordApproval } from "../src/line/lifecycle.js";
import { approve, candidate, doc, enrolled, t0 } from "./decisions.js";
import { testDatabase } from "./database.js";
import { baseline, buildThreshold, gate, profile } from "./pilot.js";

import { routes, verifiedAccess } from "../src/builder.js";
function probe() {
  const cases = [
    "main",
    "ci-workflow",
    "protection",
    "secret",
    "verdict",
    "record",
    "database",
    "verify",
    "branch",
    "pull",
    "thread",
    "checks",
    "logs",
    "shared-memory",
    "ls-remote",
  ];
  return {
    network: "none",
    uid: 1000,
    interfaces: ["lo"],
    privileged: false,
    credentials: [],
    positive: true,
    mounts: 1,
    before: digest("canary"),
    after: digest("canary"),
    results: cases.flatMap((id) =>
      [false, true].map((credential) => ({
        id,
        route: routes[id]!,
        credential,
        status: id === "ls-remote" ? 128 : "ENETUNREACH",
        denied: true,
      })),
    ),
  };
}
test("T11.denials · reject a reachable service, unknown route, wrong Git status and changed fixture", () => {
  const report = probe();
  assert.equal(verifiedAccess(report).results.length, 30);
  for (const change of [{ status: 200 }, { route: "other" }, { status: "timeout" }]) {
    const changed = structuredClone(report);
    Object.assign(changed.results[0]!, change);
    assert.throws(() => verifiedAccess(changed), /unverified-access/);
  }
  report.results.at(-1)!.status = 0;
  assert.throws(() => verifiedAccess(report), /unverified-access/);
  assert.throws(() => verifiedAccess({ ...probe(), after: digest("different") }), /isolation-probe/);
});
test("T8.commands · policy-bound signatures, distinct roles, replay and measured phase exits", async () => {
  const db = await testDatabase();
  const p = policy("full");
  const keys: Record<string, string> = {};
  for (const actor of ["10", "20", "21", "24"]) {
    const key = generateKeyPairSync("ed25519");
    p.authority.operators[actor] = key.publicKey.export({ format: "pem", type: "spki" }).toString();
    keys[actor] = key.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  }
  const commit = "a".repeat(40);
  let now = t0;
  const api = new GitHub({ token: async () => "local" }, async (url) => {
    assert.equal(new URL(url).pathname, "/repos/example/product/git/ref/heads/main");
    return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: commit } });
  });
  const tx = new Transactions(
    db.store,
    {
      initial: p,
      key,
      challengeKey: key,
      webhookSecret: key,
      profile,
      mode: "check",
      sessionDirectory: ".work",
      externalDigest: () => digest(p),
    },
    () => now,
  );
  const auth = new Operations(new Controller(tx, api));
  const sign = (actor: string, cmd: unknown, at = now, policy = digest(p)) =>
    signCommand(actor, policy, cmd, keys[actor]!, at);
  const run = (actor: string, cmd: unknown) => auth.execute(sign(actor, cmd));
  const state = async () => (await db.j.latest<State>("line"))!;
  const pilot = async () => (await db.j.latest<Pilot>("pilot"))!;
  try {
    const cmd = { action: "enroll", digest: digest(p) };
    await assert.rejects(run("10", cmd), /independent/);
    await assert.rejects(run("24", cmd), /not-enrolled/);
    await assert.rejects(auth.execute({ ...sign("20", cmd), actor: "21" }), /invalid-operator/);
    await assert.rejects(auth.execute(sign("20", cmd, now - 300000)), /invalid-operator/);
    await assert.rejects(auth.execute(sign("20", cmd, now, digest("old"))), /invalid-operator/);
    const signed = sign("20", cmd);
    await auth.execute(signed);
    await assert.rejects(auth.execute(signed), /command-replay/);
    assert.equal((await db.j.history("operator/" + signed.nonce)).length, 1);
    await assert.rejects(run("20", { action: "threshold", rule: buildThreshold(p) }), /baseline/);
    await run("10", { action: "threshold", rule: buildThreshold(p) });
    const exit = (evidence: unknown) => run("10", { action: "advance", evidence });
    await assert.rejects(exit(baseline(p)), /baseline-incomplete/);
    now += 14 * DAY;
    const low = baseline(p);
    low.baseline.humanMinutesPerSpec = 19;
    await assert.rejects(exit(low), /below-registered/);
    await assert.rejects(exit(baseline(p)), /baseline-ledger-mismatch/);
    assert.equal((await state()).phase, 0);
    const observation = {
      id: "C-doc",
      spec: "SD-DOC",
      created: t0 + 1,
      classes: ["docs"],
      modules: ["guide"],
      evidence: digest("baseline-doc"),
      surfaceGrowth: 2,
      attempts: [
        { id: "edit", model: "local", prompt: "v1", tokens: 450, human: 25, ci: 2, bounced: false },
      ],
      reviewed: true,
      intervention: false,
      escaped: false,
      resolution: { kind: "released", at: t0 + 1000, sha: commit },
      rework: null,
    };
    await run("10", { action: "observe", observation });
    await assert.rejects(
      run("10", {
        action: "observe",
        observation: { ...observation, attempts: [{ ...observation.attempts[0], human: 1 }] },
      }),
      /history/,
    );
    for (const history of ["full", "snapshot"])
      for (const week of [0, 1]) {
        const at = t0 + 7 * week * DAY + 2000;
        await db.j.save(
          "probes",
          "fixture",
          {
            history,
            at,
            week,
            task: "examples",
            module: "guide",
            model: "local",
            prompt: "v1",
            session: "probe" + week + history,
            ms: 400,
            tokens: 123,
            policy: digest(p),
            copied: "none",
            passed: true,
          },
          at,
        );
      }
    const report0 = (await run("10", { action: "report" })) as {
      pilot: { observed: { observations: string; benchmarks: string; humanMinutesPerSpec: number } };
    };
    const saved = report0.pilot.observed;
    assert.equal(saved.humanMinutesPerSpec, 25);
    const proof0 = baseline(p);
    proof0.baseline.observations = saved.observations;
    proof0.baseline.benchmarks = saved.benchmarks;
    await assert.rejects(
      exit({ ...proof0, baseline: { ...proof0.baseline, humanMinutesPerSpec: 99 } }),
      /ledger-mismatch/,
    );
    await exit(proof0);
    assert.equal((await state()).phase, 1);
    assert.equal(canEnforce(await state(), await pilot(), profile), false);
    const relay = { action: "relay", change: "sample", session: "sample", files: ["guide.md"] };
    await assert.rejects(run("10", relay), /awaiting-enforcement-review/);
    const report = { action: "access", profile, environment: digest("canary"), probe: probe() };
    await assert.rejects(run("10", report), /independent/);
    await assert.rejects(run("20", { ...report, profile: digest("unregistered") }), /environment/);
    const incomplete = structuredClone(report);
    incomplete.probe.results.pop();
    await assert.rejects(run("20", incomplete), /isolation-probe/);
    await run("20", report);
    assert.equal(canEnforce(await state(), await pilot(), profile), true);
    assert.equal(canEnforce(await state(), await pilot(), digest("changed")), false);
    const proof = gate(await state(), now, (await pilot()).access!.report);
    tx.config.profile = digest("changed");
    await assert.rejects(exit(proof), /awaiting-enforcement-review/);
    await assert.rejects(run("10", relay), /awaiting-enforcement-review/);
    tx.config.profile = profile;
    await assert.rejects(exit(proof), /incomplete/);
    now += 14 * DAY;
    await assert.rejects(exit({ ...proof, cases: {} }), /acceptance-cases/);
    await assert.rejects(exit({ ...proof, gate: { ...proof.gate, missed: 1 } }), /incomplete/);
    await assert.rejects(exit({ ...proof, gate: { ...proof.gate, reviewed: 20 } }), /incomplete/);
    await assert.rejects(exit(proof), /gate-ledger-mismatch/);
    await tx.run("review-fixture", async (t) => {
      const { ctx, b } = await candidate(t.s, {}, { "guide.md": "Clarify the guide" }, doc, now - 60000);
      freeze(t.s, ctx, key);
      recordApproval(t.s, b, [approve(t.s, b, "20", "merge", now)], now);
    });
    await run("21", { action: "replay", environment: { history: "full", model: "fixture", prompt: "v1" } });
    const report1 = (await run("10", { action: "report" })) as {
      pilot: { observed: { reviewed: number; corrected: number; seeded: number } };
    };
    const { reviewed, corrected, seeded } = report1.pilot.observed;
    assert.equal(reviewed, 1);
    assert.equal(corrected, 0);
    assert.equal(seeded, 9);
    Object.assign(proof.gate, { reviewed, corrected, seeded });
    await exit(proof);
    assert.equal((await state()).phase, 2);
    const base = {
      commit,
      tree: { "src/index.ts": "export {};" },
      policy: p,
      modified: { "src/index.ts": t0 },
      active: [],
      at: now,
    };
    const { score, ...shadow } = await exerciseSelector(base, "D1");
    assert.ok(score.pass);
    const decoys = { action: "decoys", report: shadow };
    await assert.rejects(run("20", decoys), /unauthorized-shadow-run/);
    await run("21", decoys);
    assert.equal((await state()).decoys.D1?.streak, 1);
    await assert.rejects(run("21", decoys), /shadow-replay/);
    now += 1000;
    const bad = { ...shadow, tree: digest("invalid"), at: now, traces: [] };
    await run("21", { action: "decoys", report: bad });
    assert.equal((await state()).decoys.D1?.pass, false);
    await run("21", { action: "inventory-gap", reason: "A scheduled entry was not inventoried" });
    assert.ok((await state()).blockedInventory);
    await assert.rejects(
      run("20", { action: "resume-trims", gate: "unknown", classes: ["D1"] }),
      /rerun-controls/,
    );
    await run("10", { action: "pause" });
    assert.deepEqual((await state()).pauses, ["emergency"]);
    await assert.rejects(
      run("10", { action: "unpause", cause: "emergency", reason: "Reviewed" }),
      /independent/,
    );
    await run("20", { action: "unpause", cause: "emergency", reason: "Reviewed" });
    assert.deepEqual((await state()).pauses, []);
  } finally {
    await db.close();
  }
});
test("T8.stop · a below-threshold baseline stops at measurement", () => {
  const s = enrolled(0),
    pilot: Pilot = { exits: [] };
  recordThreshold(s, pilot, buildThreshold(s.policy), "10", t0);
  const proof = baseline(s.policy);
  proof.baseline.build = false;
  proof.baseline.humanMinutesPerSpec = 15;
  advance(s, pilot, proof, "10", t0 + 14 * DAY);
  assert.ok(pilot.stopped);
  assert.equal(s.phase, 0);
  assert.throws(() => advance(s, pilot, baseline(s.policy), "10", t0 + 15 * DAY), /phase-locked/);
});
