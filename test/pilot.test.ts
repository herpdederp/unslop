import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, digest } from "../src/core.js";
import { advance } from "../src/line/phases.js";
import { begin, freeze, landed, recordApproval } from "../src/line/lifecycle.js";
import { decide } from "../src/line/verdict.js";
import { exerciseSelector, recordDecoys } from "../src/trim/decoys.js";
import { specSchema } from "../src/policy.js";
import { approve, candidate, doc, enrolled, t0 } from "./decisions.js";
import { key, policy } from "./fixtures.js";
import { cases, firstPhases } from "./pilot.js";
import { clean, cohort } from "./oversight.js";

test("T10.pilot · CI budget, control score and 20 mature approved D1 releases gate Phase 4 without promotion", async () => {
  const p = policy();
  const spec = specSchema.parse({
    ...doc,
    id: "SD-CLEAN",
    declared_class: "D1",
    hard_surface: { exports: 0, public_members: 0, endpoints: 0, schema_fields: 0, dependencies: 0 },
    soft_surface: { internal_files: 0 },
    standing: {
      kind: "D1",
      purpose: "Remove unused type",
      version: "1",
      preserve: "identical JS and declarations",
      allowed: ["src/**"],
      maxLines: 50,
    },
  });
  p.standing = [digest(spec)];
  const s = enrolled(0, p),
    pilot = firstPhases(s, t0);
  const ref = digest("phase 2 fixture report");
  const verification = {
    realHoldout: ref,
    highRiskCalibration: ref,
    p95: p.ciBudgetMinutes,
    coverage: ref,
    uncertainty: ref,
    misses: ref,
    restoration: ref,
  };
  const verify = { policy: s.approved, cases: cases(1, 3, 4, 12), verification };
  const enter3 = t0 + DAY,
    enter4 = t0 + 16 * DAY;
  assert.equal(s.phase, 2);
  cohort(s);
  assert.throws(() => advance(s, pilot, verify, "10", enter3), /verification-incomplete/);
  await clean(s, t0 + 100);
  assert.throws(
    () =>
      advance(
        s,
        pilot,
        { ...verify, verification: { ...verification, p95: verification.p95 + 0.01 } },
        "10",
        enter3,
      ),
    /verification-incomplete/,
  );
  advance(s, pilot, verify, "10", enter3);
  assert.equal(s.phase, 3);
  assert.throws(() => begin(s, "docs", "20", key, enter3), /graduation-closed/);
  const base = {
    commit: "b".repeat(40),
    tree: { "src/index.ts": "export {};" },
    policy: p,
    modified: { "src/index.ts": t0 },
    active: [],
    at: enter3,
  };
  const { score } = await exerciseSelector(base, "D1");
  assert.ok(score.pass);
  recordDecoys(s, score, s.approved, enter3);
  const exit = {
    policy: s.approved,
    cases: cases(5, 6, 7, 10),
    cleanup: { controls: ref, allPassed: true, drift: ref },
  };
  const attempt = (at: number) => advance(s, pilot, exit, "10", at);
  for (let n = 1; n <= 20; n++) {
    const at = enter3 + n * 10000;
    const source = "export const a: number = 1;\n";
    const { ctx, c, b } = await candidate(
      s,
      { "src/index.ts": "type Dead" + n + " = number;\n" + source },
      { "src/index.ts": source },
      spec,
      at,
    );
    const frozen = freeze(s, ctx, key);
    assert.equal(frozen.level, 0);
    assert.equal(frozen.eligible, false);
    assert.equal(frozen.proposed, "would-merge", JSON.stringify(decide(s, ctx, key).actual));
    ctx.stage = "merge";
    ctx.now += 1000;
    assert.ok(decide(s, ctx, key).actual.includes("routine-human-approval"));
    ctx.reviews = [approve(s, b, "20", "merge", ctx.now)];
    recordApproval(s, b, ctx.reviews, ctx.now);
    landed(s, decide(s, ctx, key), digest(c.id).slice(0, 40), key, ctx.now);
  }
  assert.throws(() => attempt(enter4), /deletion-pilot-incomplete/);
  const last = Object.values(s.changes).at(-1)!;
  const mature = last.released! + 14 * DAY;
  recordDecoys(s, score, s.approved, mature - 1000);
  assert.throws(() => attempt(mature - 1), /deletion-pilot-incomplete/);
  last.material = true;
  assert.throws(() => attempt(mature), /deletion-pilot-incomplete/);
  last.material = false;
  attempt(mature);
  assert.equal(s.phase, 4);
  assert.equal(s.tracks.D1!.earned, 0);
  assert.equal(s.attempts.length, 0);
  assert.deepEqual(
    pilot.exits.map((x) => x.phase),
    [0, 1, 2, 3],
  );
});
