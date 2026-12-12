import { digest, sha256, type Tree } from "../src/core.js";
import { analyze } from "../src/analysis/diff.js";
import { initialize, registerChange, type State } from "../src/line/state.js";
import { enroll } from "../src/line/governance.js";
import { evidenceSchema } from "../src/line/behavior.js";
import { reviewPacket, type Context } from "../src/line/verdict.js";
import { attachExecution } from "../src/line/lifecycle.js";
import type { Spec } from "../src/policy.js";
import type { Binding } from "../src/records/contract.js";
import type { Review } from "../src/github.js";
import { binding, complete, invoice, key, policy } from "./fixtures.js";
export const t0 = Date.UTC(2026, 1, 1);
export const doc: Spec = {
  ...invoice,
  id: "SD-DOC",
  goal: "Clarify the guide",
  declared_class: "docs",
  acceptance: [{ id: "DOC-1", expect: "Example is correct", check: "adds" }],
  decisions: [],
  expected_evidence_changes: [],
};
export function enrolled(phase: State["phase"] = 4, p = policy()) {
  const state = initialize(p);
  enroll(state, "20", digest(p), t0);
  state.phase = phase;
  return state;
}
export function githubReview(b: Binding, by: string, message: string, now = t0 + 1000): Review {
  return {
    id: String(now) + by,
    user: { id: by, type: "User" },
    body: message,
    commit_id: b.head,
    state: "APPROVED",
    submitted_at: new Date(now).toISOString(),
  };
}
export function approve(s: State, b: Binding, by = "20", purpose = "merge", at = t0 + 1000) {
  return githubReview(b, by, "anti-slop/approve " + reviewPacket(s, b, purpose), at);
}
export async function candidate(
  s: State,
  before: Tree = {},
  after: Tree = { "guide.md": "New text" },
  spec = doc,
  at = t0,
) {
  const c = registerChange(s, "10", { spec, agent: true, author: "agent", sponsor: "10" }, key, at - 4000);
  const analysis = analyze(before, after, spec, s.policy);
  const head = sha256(c.id).slice(0, 40),
    tree = sha256("tree" + c.id).slice(0, 40);
  const b = {
    ...binding(s.policy, c.id),
    head,
    tree,
    checkSha: head,
    diff: analysis.hash,
    spec: digest(spec),
  };
  const { e, records } = await complete(s.policy, at - 3000, b, analysis.scenarios, !!spec.standing);
  const ctx: Context = {
    analysis,
    execution: e,
    records,
    verification: { status: "success", reason: "complete" },
    extra: evidenceSchema.parse({}),
    reviews: [],
    now: at,
    stage: "freeze",
  };
  attachExecution(s, e, Object.keys(s.changes).length, at - 2900);
  c.sessions.push({
    id: "s1",
    base: b.base,
    head,
    tree,
    change: c.id,
    at: at - 4000,
    inputs: digest("inputs"),
    spec: b.spec,
    policy: b.policy,
    epoch: s.epoch,
    history: s.policy.history,
  });
  return { c, ctx, b };
}
