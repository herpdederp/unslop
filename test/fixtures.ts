import { readFileSync } from "node:fs";
import { emptyNames } from "../src/analysis/surface.js";
import { digest, type History } from "../src/core.js";
import { parsePolicy, parseSpec, type Policy, type Role } from "../src/policy.js";
import type { Actions, Attempt, Claims } from "../src/records/identity.js";
import {
  accept,
  append,
  claim,
  registerDispatch,
  reserve,
  type Accepted,
  type Binding,
  type Execution,
  type Records,
  type Submission,
} from "../src/records/contract.js";

const example = parsePolicy(readFileSync("examples/policy.yaml", "utf8"));
export const policy = (history: History = "snapshot"): Policy => ({ ...structuredClone(example), history });
export const invoice = parseSpec(readFileSync("examples/invoice.yaml", "utf8"));
export const key = "fixture-".repeat(6);
export function binding(p: Policy, change = "C-0001"): Binding {
  return {
    product: p.product.id,
    change,
    base: "a".repeat(40),
    head: "b".repeat(40),
    tree: "c".repeat(40),
    checkSha: "b".repeat(40),
    diff: digest("diff"),
    spec: digest(invoice),
    policy: digest(p),
  };
}
export function producer(e: Execution, role: Role): Claims {
  const { observer: o, plan } = e[role]!;
  return {
    repository_id: o.id,
    repository: o.name,
    workflow_ref: o.name + "/" + o.workflow + "@" + o.ref,
    workflow_sha: o.revision,
    event_name: "workflow_dispatch",
    run_id: plan!.run,
    run_attempt: "1",
    check_run_id: role === "build" ? "301" : "302",
    iat: Math.floor(e.created / 1000),
    exp: Math.floor(e.created / 1000) + 300,
    aud: example.audience,
  };
}
export function attempt(e: Execution, role: Role, active = false): Attempt {
  const { observer: o, plan } = e[role]!;
  const state = active
    ? { status: "in_progress", conclusion: null }
    : { status: "completed", conclusion: "success" };
  return {
    run: {
      ...state,
      id: plan!.run,
      run_attempt: 1,
      head_sha: o.revision,
      path: o.workflow,
      event: "workflow_dispatch",
      repository: { id: o.id, full_name: o.name },
    },
    jobs: [
      {
        ...state,
        id: "300",
        name: o.job,
        run_id: plan!.run,
        head_sha: o.revision,
        check_run_url:
          "https://api.github.com/repos/" + o.name + "/check-runs/" + producer(e, role).check_run_id,
        steps: o.steps.map((name) => ({ name, ...state })),
      },
    ],
  };
}
export const actions = (e: Execution, active = false): Actions => ({
  attempt: async (o) => attempt(e, o.id === e.build.observer.id ? "build" : "verify", active),
});
export async function submit(e: Execution, role: Role, build?: Accepted) {
  const now = e.created + 1000;
  registerDispatch(e, role, role === "build" ? "201" : "202", now, build);
  const claims = producer(e, role);
  const session = await claim(e, role, claims, key, now, actions(e, true));
  const tests = e.suite.expected;
  const body: Submission = {
    plan: session.digest,
    role,
    challenge: session.challenge,
    checks: session.plan.required.map((check) => ({
      check,
      start: now,
      end: now,
      status: "pass",
      ref: "evidence/" + check,
      ...(check === "types"
        ? {
            detail: {
              declarations: {
                base: digest({}),
                candidate: digest({}),
                signatures: [],
                additions: emptyNames(),
                removals: emptyNames(),
              },
            },
          }
        : {}),
      ...(["build", "holdout"].includes(check) ? { artifact: digest("artifact") } : {}),
      ...(check === "suite"
        ? {
            suite: {
              planned: tests,
              discovered: tests,
              executed: tests,
              failed: [],
              skipped: [],
              excluded: {},
              inventory: digest(tests),
            },
          }
        : {}),
      ...(check === "holdout" ? { scenarios: e.scenarios.map((id) => ({ id, passed: true })) } : {}),
    })),
  };
  const result = accept(e, body, claims, now);
  return { claims, body, result };
}
export async function complete(
  p = policy(),
  now = Date.now() - 3000,
  current = binding(p),
  scenarios = p.scenarios.map((s) => s.id),
  trim = false,
) {
  const e = reserve(current, p, { phase: 2, scenarios, trim }, key, now);
  const records: Records = {};
  const build = await submit(e, "build");
  append(records, build.result);
  const verify = e.verify ? await submit(e, "verify", build.result) : undefined;
  if (verify) append(records, verify.result);
  return { current, e, records, api: actions(e), now: now + 2000, build, verify };
}
