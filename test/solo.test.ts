import { test } from "node:test";
import { generateKeyPairSync } from "node:crypto";
import assert from "node:assert/strict";
import { digest } from "../src/core.js";
import { editId } from "../src/analysis/evidence.js";
import { GitHub } from "../src/github.js";
import { promptHash } from "../src/inspection/advisors.js";
import { freeze } from "../src/line/lifecycle.js";
import { type State } from "../src/line/state.js";
import { decide, reviewPacket, soloPacket } from "../src/line/verdict.js";
import { Controller } from "../src/service/controller.js";
import { Operations, signCommand } from "../src/service/operations.js";
import { loadJob, stream, type Job } from "../src/service/records.js";
import { Transactions } from "../src/service/transactions.js";
import { testDatabase } from "./database.js";
import { approve, candidate, enrolled, t0 } from "./decisions.js";
import { key, policy } from "./fixtures.js";
import { profile } from "./pilot.js";

test("T8.solo · only ordinary human evidence with a separate summary, signed edit consent and frozen L0 approval", async () => {
  const p = policy(),
    keys: Record<string, string> = {};
  for (const actor of ["10", "20"]) {
    const pair = generateKeyPairSync("ed25519");
    p.authority.operators[actor] = pair.publicKey.export({ format: "pem", type: "spki" }).toString().trim();
    keys[actor] = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  }
  const s = enrolled(4, p);
  const before = { "test/summary.snap": 'exports["title"]="A";' },
    after = { "test/summary.snap": 'exports["title"]="B";' };
  const { ctx, c, b } = await candidate(s, before, after);
  c.agent = false;
  c.author = "10";
  c.sessions = [];
  const execution = ctx.execution.id,
    edit = editId(ctx.analysis.edits[0]!);
  const db = await testDatabase();
  try {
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
        externalDigest: () => s.approved,
      },
      () => t0,
    );
    const service = new Operations(
      new Controller(
        tx,
        new GitHub({
          token: async () => {
            throw new Error("unexpected GitHub access");
          },
        }),
      ),
    );
    const run = (actor: string, cmd: unknown) =>
      service.execute(signCommand(actor, s.approved, cmd, keys[actor]!, t0));
    const job: Job = {
      pr: 1,
      title: "Update the approved title",
      analysis: ctx.analysis,
      spec: c.spec,
      intent: c.intent,
      extra: ctx.extra,
      work: {},
      execution: ctx.execution,
      status: "running",
    };
    await db.j.save("line", "initial", s, t0);
    await db.j.save(stream(execution), "running", job, t0);
    await db.j.save("candidate/" + execution, "host", { before, after }, t0);
    const projection = await run("20", { action: "project", execution, step: "summary" });
    const summary = {
      action: "advice",
      execution,
      report: {
        text: "One new heading in the sample",
        tokens: 40,
        step: "summary",
        model: "local",
        ms: 20,
        input: digest(projection),
        prompt: promptHash("summary"),
        image: "fixture",
        findings: [],
      },
    };
    await assert.rejects(run("10", summary), /unbound/);
    const { ref } = (await run("20", summary)) as { ref: string };
    ctx.extra.declared = [{ edit, reason: "Approved text correction" }];
    ctx.extra.solo = [{ edit, reason: "Ordinary heading only", summary: digest("not the report") }];
    const set = async () => run("10", { action: "evidence", execution, evidence: ctx.extra });
    const consent = () => ({
      action: "solo-evidence",
      execution,
      edit,
      packet: soloPacket(s, b, ctx.extra, edit),
      unavailability: "No second reviewer available",
    });
    await set();
    const independentPacket = async () => {
      const status = (await run("20", { action: "status", execution })) as {
        approvals: { edit: string; purpose: string; packet: string }[];
        waiting?: string[];
      };
      const purpose = "evidence/" + digest(ctx.extra.declared[0]);
      assert.deepEqual(status.approvals, [{ edit, purpose, packet: reviewPacket(s, b, purpose) }]);
      return status;
    };
    const initial = await independentPacket();
    const pending = await loadJob(db.j, execution);
    pending.last = decide(s, ctx, key);
    await db.j.save(stream(execution), "awaiting-evidence", pending, t0);
    assert.ok((await independentPacket()).waiting?.includes("evidence-approval/" + edit));
    ctx.extra.declared[0]!.reason = "The title now includes the approved revision";
    await set();
    const changed = await independentPacket();
    assert.notEqual(initial.approvals[0]!.packet, changed.approvals[0]!.packet);
    assert.equal(changed.waiting, undefined);
    ctx.extra.declared[0]!.reason = "Approved text correction";
    await set();
    await assert.rejects(run("10", consent()), /ineligible/);
    ctx.extra.solo[0]!.summary = ref;
    await set();
    await run("10", consent());
    const state = async () => (await db.j.latest<State>("line"))!;
    const evidence = await state();
    assert.equal(decide(evidence, ctx, key).proposed, "would-merge");
    ctx.extra.declared[0]!.reason = "Different change";
    assert.equal(decide(evidence, ctx, key).proposed, "awaiting-evidence");
    ctx.extra.declared[0]!.reason = "Approved text correction";
    ctx.analysis.classes.push("gate");
    assert.equal(decide(evidence, ctx, key).solo.length, 0);
    assert.ok(decide(evidence, ctx, key).waiting.includes("independent-gate-approval"));
    ctx.analysis.classes.pop();
    await tx.run("freeze", async (t) => {
      const f = freeze(t.s, ctx, key);
      assert.ok(!f.eligible && f.level === 0 && f.limits.includes("solo-evidence"));
      const pending = await loadJob(t.j, execution);
      pending.status = "review";
      await t.j.save(stream(execution), "frozen", pending, t0);
    });
    const frozen = await state();
    ctx.stage = "merge";
    ctx.reviews = [approve(frozen, b, "10")];
    assert.equal(decide(frozen, ctx, key).success, false);
    const packet = reviewPacket(frozen, b, "merge");
    await assert.rejects(
      run("10", { action: "approve-solo", execution, packet: digest("stale") }),
      /ineligible/,
    );
    await run("10", { action: "approve-solo", execution, packet });
    ctx.reviews = [];
    assert.ok(decide(await state(), ctx, key).success);
    ctx.verification = { status: "failure", reason: "invalid-build" };
    assert.ok(!decide(await state(), ctx, key).success);
  } finally {
    await db.close();
  }
});
