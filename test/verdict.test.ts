import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { canonical, DAY, digest, nonce } from "../src/core.js";
import { emittedDeclarations } from "../src/analysis/emitted.js";
import { changedDuplicates } from "../src/analysis/duplicates.js";
import { requestImprovements } from "../src/line/advice.js";
import { analyze } from "../src/analysis/diff.js";
import { decide, authority, bundle, evidencePurpose } from "../src/line/verdict.js";
import { approveSpec, freeze, landed, recordApproval } from "../src/line/lifecycle.js";
import {
  addressObjection,
  checkGate,
  endRequest,
  notifyGates,
  pause,
  reconcilePolicy,
  recover,
  requestGate,
  unpause,
} from "../src/line/governance.js";
import { gateFreeze, initialize } from "../src/line/state.js";
import { restart } from "../src/line/schedule.js";
import { registerCalibration } from "../src/line/graduation.js";
import { invoice, key, policy } from "./fixtures.js";
import { approve, candidate, doc, enrolled, githubReview, t0 } from "./decisions.js";

test("T2.emit · inferred cross-file public growth consumes budget and triggers review and extra scenario planning", async () => {
  const s = enrolled();
  s.policy.scenarios.push({ id: "public-scenario", author: "21", paths: [], classes: ["public-api"] });
  s.approved = digest(s.policy);
  const { ctx } = await candidate(
    s,
    { "src/value.ts": "const item={id:1};" },
    { "src/value.ts": "const item={id:1,quota:2};" },
  );
  const before = { "src/index.d.ts": "export declare const item: { id: number; };" };
  const after = { "src/index.d.ts": "export declare const item: { id: number; quota: number; };" };
  const check = ctx.records.build!.checks.find((c) => c.check === "types")!;
  delete check.detail;
  assert.ok(decide(s, ctx, key).blocked.includes("missing-type-surface"));
  check.detail = { declarations: emittedDeclarations(before, after, s.policy.risk) };
  const d = decide(s, ctx, key);
  assert.equal(d.risk, "High");
  assert.ok(d.classes.includes("public-api"));
  assert.ok(d.blocked.includes("spec-budget/public_members"));
  assert.ok(d.blocked.includes("scenario-plan"));
  assert.equal(d.surface.count.public_members, 1);
  const direct = await candidate(
    s,
    { "src/index.ts": "export const item={id:1};" },
    { "src/index.ts": "export const item={id:1,quota:2};" },
  );
  direct.ctx.records.build!.checks.find((c) => c.check === "types")!.detail = check.detail;
  assert.equal(decide(s, direct.ctx, key).surface.count.public_members, 1);
});

test("T2/T4.improve · restrict duplicates to changed lines and send only one request per finding", async () => {
  const s = enrolled(2);
  const { c, ctx } = await candidate(s);
  const tree = { "src/new.ts": "export function second(){}", "src/old.ts": "export function reusable(){}" };
  const changes = ["src/new.ts"];
  const raw = {
    duplicates: [
      {
        firstFile: { name: "./src/new.ts", start: 1, end: 5 },
        secondFile: { name: "src/old.ts", start: 1, end: 5 },
      },
    ],
  };
  assert.deepEqual(changedDuplicates(raw, tree, changes, [{ path: changes[0]!, first: 20, last: 25 }]), []);
  const check = ctx.records.build!.checks.find((k) => k.check === "duplicates")!;
  check.detail = changedDuplicates(raw, tree, changes, [{ path: changes[0]!, first: 3, last: 3 }]);
  const result = decide(s, ctx, key);
  assert.equal(result.risk, "High");
  assert.equal(result.proposed, "would-merge");
  result.findings.push("zero-kill/changed-test");
  const first = requestImprovements(s, c, result, ctx.records);
  assert.equal(first.length, 2);
  assert.match(first[0]!, /src\/old\.ts at line 1 \(reusable\)/);
  assert.deepEqual(requestImprovements(s, c, result, ctx.records), []);
  assert.equal(c.rounds, 0);
  assert.equal(s.notices.length, 2);
});
test("T1.decision · freeze precedes human review and hard failures are never waived", async () => {
  const s = enrolled(2);
  const { c, ctx, b } = await candidate(s);
  const reviews = [approve(s, b)];
  assert.throws(() => recordApproval(s, b, reviews, t0 + 1000), /before-freeze/);
  const f = freeze(s, ctx, key);
  assert.equal(f.proposed, "would-merge");
  assert.equal(f.eligible, false);
  assert.equal(f.level, 0);
  ctx.stage = "merge";
  ctx.reviews = reviews;
  ctx.now += 1000;
  assert.throws(() => recordApproval(s, b, reviews, ctx.now), /current-human-approval/);
  reviews[0] = approve(s, b);
  assert.deepEqual(decide(s, ctx, key).actual, ["routine-human-approval"]);
  recordApproval(s, b, reviews, ctx.now);
  const yes = decide(s, ctx, key);
  assert.equal(yes.success, true);
  assert.equal(
    decide(s, { ...ctx, verification: { status: "failure", reason: "missing-batch" } }, key).success,
    false,
  );
  assert.equal(decide(s, { ...ctx, reviews: [] }, key).success, false);
  const stale = decide(structuredClone(s), { ...ctx, now: ctx.execution.expires }, key);
  assert.ok(!stale.success && stale.blocked.includes("expired"));
  const saved = bundle(s, ctx, yes);
  assert.equal(saved.history[0]?.inputs, c.sessions[0]!.inputs);
  landed(s, yes, "e".repeat(40), key, ctx.now);
  assert.equal(c.released, ctx.now);
  assert.equal(saved.release, undefined);
  assert.equal(decide(s, ctx, key).success, false);
});
test("T2.mixed · a D1 deletion limits a fix under either declaration, D3 always High/L0", async () => {
  const s = enrolled();
  s.tracks.fix!.earned = 2;
  restart(s, "fix", "20", key, t0);
  const before = { "src/a.ts": "type Gone = string; const a = 1;" },
    after = { "src/a.ts": "const a = 2;" };
  for (const declared_class of ["D1", "fix"] as const) {
    const spec = {
      ...doc,
      declared_class,
      bug: { check: "old", fixture: digest("old"), symptom: "money", interface: "old" },
    };
    const facts = analyze(before, after, spec, s.policy);
    assert.ok(facts.classes.includes("fix") && facts.classes.includes("D1"));
    for (const tags of [facts.classes, [...facts.classes].reverse()]) {
      const auth = authority(s, tags, facts.risk, [], t0);
      assert.equal(auth.level, 0);
      assert.ok(auth.limits.includes("earned/D1"));
    }
  }
  const d3 = analyze(
    { "src/dead.ts": "const x=1;", "test/dead.test.ts": "test('d',()=>1)" },
    {},
    {
      ...doc,
      declared_class: "D3",
      standing: {
        version: "1",
        purpose: "Dead cluster",
        preserve: "Reachable code",
        kind: "D3",
        allowed: ["src/**"],
        maxLines: 400,
      },
    },
    s.policy,
  );
  assert.equal(d3.risk, "High");
  assert.ok(d3.classes.includes("D3") && d3.classes.includes("test-deletion"));
  assert.equal(authority(s, ["D3"], "High", [], t0).level, 0);
  for (const phase of [0, 1, 2, 3] as const) {
    s.phase = phase;
    assert.equal(authority(s, ["fix"], "Low", [], t0).level, 0);
  }
});
test("T3.criteria · independent authors, a failed candidate check and same symptom on the base", async () => {
  const s = enrolled(2);
  const { ctx } = await candidate(s, {}, { "src/invoices/export.ts": "const x=1;" }, invoice);
  assert.deepEqual(decide(s, ctx, key).waiting, []);
  assert.equal(decide(s, ctx, key).behavior.mapping.length, 2);
  ctx.records.verify!.checks[0]!.scenarios![1]!.passed = false;
  assert.ok(decide(s, ctx, key).blocked.includes("criterion-failed/INV-02"));
  const self = enrolled(2);
  self.policy.scenarios[0]!.author = "10";
  self.approved = digest(self.policy);
  const own = await candidate(self, {}, { "src/invoices/export.ts": "const x=1;" }, invoice);
  assert.ok(decide(self, own.ctx, key).waiting.includes("independent-criterion/INV-01"));
  const bug = { check: "old", fixture: digest("old"), symptom: "wrong", interface: "old-api" };
  const fix = await candidate(
    s,
    { "src/a.ts": "const x=1;" },
    { "src/a.ts": "const x=2;" },
    { ...doc, declared_class: "fix", bug },
  );
  const detail = { ...bug, base: fix.b.base, tree: fix.b.tree, before: "compile", after: "pass" };
  fix.ctx.records.build!.checks.push({
    check: "regression",
    start: 1,
    end: 2,
    status: "pass",
    ref: "reg",
    detail,
  });
  assert.ok(decide(s, fix.ctx, key).blocked.includes("regression-symptom"));
  const exception = {
    technicalReason: "No previous API",
    alternative: "Private scenario",
    reviewer: "21",
    tree: fix.b.tree,
  };
  fix.ctx.extra.exception = exception;
  fix.ctx.reviews = [approve(s, fix.b, "21", "regression/" + digest(exception))];
  const accepted = decide(s, fix.ctx, key);
  assert.equal(accepted.proposed, "would-merge");
  assert.ok(accepted.limits.includes("regression-exception"));
  assert.equal(accepted.eligible, false);
  detail.after = "fail";
  assert.ok(decide(s, fix.ctx, key).blocked.includes("regression-candidate"));
});
test("T3.evidence · declaration, approval and independent evidence have distinct effects", async () => {
  const s = enrolled();
  const change = await candidate(
    s,
    { "src/a.ts": "const x=1;" },
    { "src/a.ts": "// @ts-ignore\nconst x=1;" },
  );
  const { ctx, b } = change;
  const edit = decide(s, ctx, key).edits[0]!;
  assert.equal(edit.bucket, "undeclared");
  assert.equal(decide(s, ctx, key).proposed, "blocked");
  ctx.extra.declared = [{ edit: edit.id, reason: "Porting code" }];
  assert.equal(decide(s, ctx, key).proposed, "awaiting-evidence");
  ctx.reviews = [approve(s, b, "10", evidencePurpose(ctx.extra.declared[0]!))];
  assert.equal(decide(s, ctx, key).proposed, "awaiting-evidence");
  ctx.reviews = [approve(s, b, "21", evidencePurpose(ctx.extra.declared[0]!))];
  assert.equal(decide(s, ctx, key).proposed, "would-merge");
  ctx.reviews[0]!.commit_id = "a".repeat(40);
  assert.equal(decide(s, ctx, key).proposed, "awaiting-evidence");
});
test("a changed justification needs a fresh independent approval for just that edit", async () => {
  const s = enrolled();
  const { b, ctx } = await candidate(
    s,
    { "src/a.ts": "run();", "src/b.ts": "other();" },
    { "src/a.ts": "// @ts-ignore\nrun();", "src/b.ts": "// @ts-ignore\nother();" },
  );
  const edits = decide(s, ctx, key).edits;
  assert.equal(edits.length, 2);
  ctx.extra.declared = edits.map((e) => ({ edit: e.id, reason: "Porting code" }));
  const signAll = () => {
    const reviews = ctx.extra.declared.map((d) => approve(s, b, "21", "evidence/" + digest(d)));
    ctx.reviews = [{ ...reviews[0]!, body: reviews.map((r) => r.body).join("\n") }];
  };
  ctx.reviews = [approve(s, b, "21", "evidence/" + edits[0]!.id)];
  assert.deepEqual(decide(s, ctx, key).approved, {});
  signAll();
  assert.equal(decide(s, ctx, key).proposed, "would-merge");
  ctx.extra.declared.reverse();
  assert.equal(decide(s, ctx, key).proposed, "would-merge");
  const changed = ctx.extra.declared[0]!;
  changed.reason = "Generated interface replaced";
  const stale = decide(s, ctx, key);
  assert.deepEqual(stale.waiting, ["evidence-approval/" + changed.edit]);
  assert.deepEqual(stale.approved, { [edits[0]!.id]: "21" });
  signAll();
  assert.equal(decide(s, ctx, key).proposed, "would-merge");
});

test("T8.gate · sponsor, unenrolled peer, packet edits, concurrent holds, withdrawal and old-policy landing", async () => {
  const s = enrolled(3, policy("full"));
  const { c, ctx, b } = await candidate(s, {}, { "AGENTS.md": "new rules" });
  assert.throws(() => requestGate(s, "999", b, t0), /maintainer/);
  assert.equal(gateFreeze(s), false);
  const next = policy();
  next.authority.reviewers.push("22");
  const g = requestGate(s, "10", b, t0, next);
  const review = (who: string) => githubReview(b, who, "anti-slop/gate " + g.packet);
  for (const who of ["10", "22"]) assert.equal(checkGate(s, b, [review(who)], t0), false);
  const delayed = structuredClone(s);
  notifyGates(delayed, t0 + DAY);
  notifyGates(delayed, t0 + DAY + 1);
  assert.equal(delayed.notices.length, 1);
  assert.ok(gateFreeze(s));
  const other = await candidate(s, {}, { "AGENTS.md": "another edit" });
  requestGate(s, "10", other.b, t0);
  assert.ok(checkGate(s, b, [review("20")], t0));
  assert.ok(gateFreeze(s));
  endRequest(s, other.c.id, "10", "withdrawn", t0);
  assert.equal(gateFreeze(s), false);
  assert.equal(checkGate(s, { ...b, diff: digest("edit") }, [review("20")], t0), false);
  assert.ok(gateFreeze(s));
  ctx.reviews = [review("20")];
  ctx.now += 1000;
  const f = freeze(s, ctx, key);
  assert.equal(f.proposed, "would-merge");
  assert.equal(f.level, 0);
  assert.equal(s.policy.history, "full");
  ctx.stage = "merge";
  ctx.reviews.push(approve(s, b, "21", "merge", ctx.now + 1000));
  ctx.now += 1000;
  recordApproval(s, b, ctx.reviews, ctx.now);
  const verdict = decide(s, ctx, key);
  assert.equal(verdict.success, true, verdict.actual.join(","));
  landed(s, verdict, "f".repeat(40), key, ctx.now);
  assert.equal(s.policy.history, "snapshot");
  assert.equal(s.gates[c.id]?.state, "landed");
  assert.throws(
    () => requestGate(s, "10", { ...b, policy: s.approved }, ctx.now, policy("full")),
    /permanent/,
  );
});
test("T8.recovery · signed roster-only recovery preserves objections, resets authority and spends once", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const p = policy();
  p.authority.recovery = {
    id: "30",
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    evidence: ["access-lost"],
    method: "Ed25519",
  };
  const s = enrolled(4, p),
    a = registerCalibration(s, "property", "Low", t0);
  s.tracks.docs!.earned = 2;
  const { b, c } = await candidate(s, {}, { "AGENTS.md": "new gate" });
  const g = requestGate(s, "10", b, t0);
  const objection = { ...githubReview(b, "20", "Please revise"), state: "CHANGES_REQUESTED" };
  assert.equal(checkGate(s, b, [objection], t0), false);
  assert.equal(checkGate(s, b, [githubReview(b, "21", "anti-slop/gate " + g.packet)], t0), false);
  const ticket = {
    policy: s.approved,
    replacement: "40",
    nonce: nonce(),
    evidence: ["20", "21"].map((reviewer) => ({
      reviewer,
      kind: "access-lost",
      reference: "support-" + reviewer,
    })),
  };
  const proof = (ticket: unknown) =>
    sign(null, Buffer.from(canonical(ticket)), privateKey).toString("base64");
  for (const kind of ["silence", "conflict", "refusal", "revision"]) {
    const invalid = { ...ticket, evidence: ticket.evidence.map((e) => ({ ...e, kind })) };
    assert.throws(() => recover(s, invalid, proof(invalid), t0 + DAY), /proven/);
  }
  assert.throws(() => recover(s, ticket, "", t0 + DAY), /signature/);
  recover(s, ticket, proof(ticket), t0 + DAY);
  assert.throws(() => recover(s, ticket, proof(ticket), t0 + DAY));
  assert.equal(a.status, "incomplete");
  assert.equal(a.k, 1);
  assert.equal(s.epoch, 1);
  assert.equal(s.tracks.docs!.earned, 0);
  assert.equal(s.objections.length, 1);
  assert.deepEqual(s.policy.authority.reviewers, ["40"]);
  assert.equal(checkGate(s, b, [githubReview(b, "40", "anti-slop/gate " + g.packet)], t0), false);
  approveSpec(s, c.id, c.spec, "10", t0 + DAY);
  const revised = { ...b, policy: s.approved, diff: digest("revised") };
  const fresh = requestGate(s, "10", revised, t0 + DAY);
  const reviews = [githubReview(revised, "40", "anti-slop/gate " + fresh.packet)];
  assert.equal(checkGate(s, revised, reviews, t0 + DAY), false);
  addressObjection(s, objection.id, "40", "The exposed key was removed");
  assert.ok(checkGate(s, revised, reviews, t0 + DAY));
});
test("T8.pause · drift and an emergency require independent reconciliation", () => {
  const s = enrolled();
  assert.ok(gateFreeze(initialize(s.policy)));
  pause(s, "emergency", t0, "10");
  assert.ok(gateFreeze(s));
  assert.throws(() => unpause(s, "10", "emergency", s.approved, "fixed", t0));
  unpause(s, "20", "emergency", s.approved, "verified", t0);
  assert.equal(reconcilePolicy(s, digest("unapproved"), t0), false);
  assert.ok(gateFreeze(s));
  unpause(s, "21", "policy-drift", s.approved, "recovered", t0);
  assert.equal(gateFreeze(s), false);
});
test("T11.history · queued work under full or missing inputs remains at L0", async () => {
  const s = enrolled();
  s.tracks.docs!.earned = 2;
  restart(s, "docs", "20", key, t0);
  const { c, ctx } = await candidate(s);
  c.sessions[0]!.history = "full";
  const result = decide(s, ctx, key);
  assert.equal(result.auth.level, 0);
  assert.equal(result.eligible, false);
  c.sessions = [];
  assert.ok(decide(s, ctx, key).limits.includes("missing-session"));
});
