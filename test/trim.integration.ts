import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, digest } from "../src/core.js";
import { exerciseSelector } from "../src/trim/decoys.js";
import { select, verifyTrim } from "../src/trim/selector.js";
import { DockerGuest } from "../src/worker/docker.js";
import { runInspection } from "../src/worker/supervisor.js";
import { policy } from "./fixtures.js";
import { doc } from "./decisions.js";
import { product } from "./product.js";
import type { Spec } from "../src/policy.js";

const guest = new DockerGuest(process.env.UNSLOP_TEST_IMAGE!, 180000, true);
test("T5.worker · clean compiler output matches on both trees", async () => {
  const p = policy(),
    tree = await product(),
    path = "src/add.ts";
  const spec: Spec = {
    ...doc,
    declared_class: "D1",
    hard_surface: { public_members: 0, exports: 0, endpoints: 0, schema_fields: 0, dependencies: 0 },
    soft_surface: { internal_files: 0 },
    standing: {
      kind: "D1",
      allowed: ["src/**"],
      purpose: "Remove local type",
      preserve: "unchanged JS",
      maxLines: 400,
      version: "1",
    },
  };
  p.standing = [digest(spec)];
  tree[path] = "type Gone = string;\n" + tree[path];
  const b = {
    commit: "c".repeat(40),
    tree,
    policy: p,
    at: Date.now(),
    modified: { [path]: Date.now() - 20 * DAY },
    active: [],
  };
  const plan = {
    id: "alias",
    kind: "D1" as const,
    targets: [{ kind: "type" as const, path, name: "Gone" }],
    purpose: "Remove local type",
  };
  const selection = select(b, plan);
  assert.ok(selection.trace.proposed);
  const base = await runInspection(guest, tree, p.tools, p.risk, tree["tsconfig.json"]);
  const candidate = await runInspection(guest, selection.after!, p.tools, p.risk, tree["tsconfig.json"]);
  assert.equal(
    verifyTrim(b, plan, spec, selection.after!, selection.proof!, { base, candidate }).passed,
    true,
  );
});
test("T6.worker · live Knip default and production graph shadow runs", async () => {
  for (const kind of ["D1", "D2", "D3"] as const) {
    const p = policy(),
      tree = await product();
    const b = { commit: "c".repeat(40), tree, policy: p, at: Date.now(), modified: {}, active: [] };
    const result = await exerciseSelector(b, kind, guest);
    assert.equal(
      result.score.pass,
      true,
      JSON.stringify({ kind, traces: result.traces, score: result.score }),
    );
  }
});
