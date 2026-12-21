import test from "node:test";
import assert from "node:assert/strict";
import { digest, type Tree } from "../src/core.js";
import { GitHub } from "../src/github.js";
import { assertPolicyEvolution } from "../src/policy.js";
import { gitTreeId, textOf, bytesOf } from "../src/source.js";
import { checkRepairQueue, recordDefect } from "../src/line/incidents.js";
import { freeze, landed, recordApproval } from "../src/line/lifecycle.js";
import { decide, evidencePurpose } from "../src/line/verdict.js";
import { requestGate } from "../src/line/governance.js";
import { runSweep, verifyRepair } from "../src/service/incidents.js";
import { type Job, stream } from "../src/service/records.js";
import { candidate, doc, enrolled, t0, approve, githubReview } from "./decisions.js";
import { key, policy } from "./fixtures.js";
import { testDatabase } from "./database.js";
import { editId } from "../src/analysis/evidence.js";

test("T7.shortcut-recovery · pre-deployment escape, merged copy and every queued candidate", async () => {
  const db = await testDatabase(),
    { j } = db;
  const p = policy();
  p.release = "separate";
  const s = enrolled(1, p),
    t = { s, j, at: t0, pilot: { exits: [] } };
  const shortcut = "use the wrong result as the expectation";
  const rule = { id: "block-known-shortcut", paths: ["**/*.md"], literal: shortcut };
  const next = structuredClone(p);
  next.regressions = [rule];
  const base = "a".repeat(40);
  const queue = new Map<number, { base: string; head: string; tree: string }>();
  let main: Tree = {};
  const api = Object.assign(new GitHub({ token: async () => "unused" }), {
    ref: async () => base,
    commit: async () => ({ tree: { sha: gitTreeId(main) } }),
    candidate: async (_: unknown, pr: number) => queue.get(pr),
  });
  const read = async () => ({ commit: base, tree: gitTreeId(main), files: main });
  const job = async (before: Tree, after: Tree, repair?: string, gate = false) => {
    t.at += 1000;
    const { c, ctx } = await candidate(s, before, after, doc, t.at);
    const e = ctx.execution,
      b = e.binding;
    c.repair = repair;
    b.tree = gitTreeId(after);
    c.sessions[0]!.tree = b.tree;
    const pr = c.pulls[0]!;
    if (gate) {
      const g = requestGate(s, "10", b, t.at, next);
      ctx.extra.declared = ctx.analysis.edits.map((item) => ({
        edit: editId(item),
        reason: "Protect the new regression",
      }));
      ctx.reviews = [
        githubReview(
          b,
          "20",
          [
            "anti-slop/gate " + g.packet,
            ...ctx.extra.declared.map((d) => approve(s, b, "20", evidencePurpose(d), t.at).body),
          ].join("\n"),
          t.at,
        ),
      ];
    }
    queue.set(pr, { base: b.base, head: b.head, tree: b.tree });
    await j.save("candidate/" + e.id, "pair", { before, after, modes: {} }, t.at);
    const value: Job = {
      execution: e,
      pr,
      spec: c.spec,
      intent: c.intent,
      analysis: ctx.analysis,
      extra: ctx.extra,
      status: "running",
      work: {},
      title: "fixture",
    };
    await j.save(stream(e.id), "pending", value, t.at);
    const land = () => {
      const f = freeze(s, ctx, key);
      const result = decide(s, ctx, key);
      assert.equal(f.proposed, "would-merge", JSON.stringify([result.blocked, result.waiting]));
      ctx.stage = "merge";
      const approval = approve(s, b, "20", "merge", t.at);
      if (ctx.reviews.length) approval.body += "\n" + ctx.reviews[0]!.body;
      ctx.reviews = [approval];
      recordApproval(s, b, ctx.reviews, t.at);
      const verdict = decide(s, ctx, key);
      assert.ok(verdict.success, JSON.stringify(verdict.actual));
      landed(s, verdict, digest(c.id).slice(0, 40), key, t.at);
      main = after;
    };
    return { c, b, ctx, land };
  };
  try {
    const first = await job({}, { "guide.md": shortcut });
    first.land();
    const second = await job(main, { ...main, "copy.md": shortcut });
    second.land();
    assert.equal(first.c.released, undefined);
    s.tracks.docs!.earned = 1;
    const defect = recordDefect(
      s,
      first.c,
      { by: "20", kind: "shortcut", reason: "This bypassed an assertion", source: "escape" },
      t.at,
    );
    assert.equal(defect.kind, "shortcut");
    assert.equal(s.tracks.docs!.earned, 0);
    const incident = s.incidents[0]!;
    await assert.rejects(runSweep(t, api, incident.id, read), /repair-before-sweep/);
    const repair = await job(
      main,
      { "guide.md": "correct", "copy.md": shortcut, "ci/known.json": JSON.stringify({ rule: rule.id }) },
      incident.id,
      true,
    );
    repair.land();
    assert.equal(s.gates[repair.c.id]?.state, "landed");
    assert.throws(() => assertPolicyEvolution(s.policy, p), /regression-removed/);
    await assert.rejects(
      verifyRepair(t, incident.id, repair.c.id, repair.c.id, "nonexistent"),
      /repair-must-follow-escape/,
    );
    await verifyRepair(t, incident.id, repair.c.id, repair.c.id, rule.id);
    assert.equal(defect.regression, rule.id);
    assert.equal((await runSweep(t, api, incident.id, read)).paused, true);
    assert.equal(second.c.defects[0]?.kind, "shortcut");
    assert.equal(s.incidents.length, 2);
    await runSweep(t, api, incident.id, read);
    assert.equal(second.c.defects.length, 1);
    const copy = s.incidents[1]!;
    const repair2 = await job(main, { ...main, "copy.md": "correct" }, copy.id);
    repair2.land();
    await verifyRepair(t, copy.id, repair2.c.id, repair.c.id, rule.id);
    const queued = await job(main, { ...main, "another.md": shortcut });
    const clean = await job(main, { ...main, "clean.md": "safe" });
    assert.equal(checkRepairQueue(s, clean.c, clean.b.tree), false);
    assert.equal(decide(s, clean.ctx, key).proposed, "awaiting-evidence");
    queue.get(clean.c.pulls[0]!)!.base = "0".repeat(40);
    await assert.rejects(runSweep(t, api, incident.id, read), /refresh-queued/);
    queue.get(clean.c.pulls[0]!)!.base = base;
    assert.equal((await runSweep(t, api, incident.id, read)).paused, true);
    const result = await runSweep(t, api, copy.id, read);
    assert.equal(result.paused, false);
    assert.deepEqual(result.queue[queued.c.id], { tree: queued.b.tree, passed: false });
    assert.deepEqual(result.queue[clean.c.id], { tree: clean.b.tree, passed: true });
    assert.equal(checkRepairQueue(s, queued.c, queued.b.tree), false);
    assert.ok(decide(s, queued.ctx, key).blocked.includes("regression/" + rule.id + "/another.md"));
    assert.ok(checkRepairQueue(s, clean.c, clean.b.tree));
    clean.land();
    assert.ok(clean.c.merged);
  } finally {
    await db.close();
  }
});

test("T11.input-bytes · binary data and literal marker round trip without a JSONB NUL", () => {
  for (const bytes of [Buffer.from([0, 255, 1]), Buffer.from("\u241fbase64:AAA="), Buffer.from("plain")]) {
    const text = textOf(bytes);
    assert.equal(text.includes("\0"), false);
    assert.deepEqual(bytesOf(text), bytes);
  }
  assert.equal(gitTreeId({}), "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  assert.throws(() => gitTreeId({ a: "x", "a/file": "x" }), /collision/);
});
