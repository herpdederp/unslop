import { z } from "zod";
import {
  canonical,
  digest,
  distinct,
  equalSecret,
  gitSha,
  githubId,
  hash,
  id,
  instant,
  mac,
  nonce,
  reason,
  requireThat,
  sameSet,
  type Phase,
} from "../core.js";
import { roleSchema, suiteSchema, type Observer, type Policy, type Role, type Suite } from "../policy.js";
import {
  identify,
  reconcileAttempt,
  type Actions,
  type Claims,
  type Identity,
  type Reconciliation,
} from "./identity.js";

export const bindingSchema = z.strictObject({
  product: githubId,
  change: id,
  base: gitSha,
  head: gitSha,
  tree: gitSha,
  checkSha: gitSha,
  diff: hash,
  spec: hash,
  policy: hash,
  group: hash.optional(),
});
export type Binding = z.infer<typeof bindingSchema>;
export const jobPlanSchema = z.strictObject({
  execution: id,
  binding: bindingSchema,
  role: roleSchema,
  created: instant,
  expires: instant,
  run: githubId,
  attempt: z.literal(1),
  required: z.array(id).nonempty().refine(distinct),
  suite: suiteSchema.optional(),
  artifact: hash.optional(),
  scenarios: z.array(id).optional(),
  regression: z.strictObject({ check: id, symptom: id, fixture: hash, interface: reason }).optional(),
  tools: z.record(reason, reason),
  worker: reason,
  inputs: hash.optional(),
});
export type JobPlan = z.infer<typeof jobPlanSchema>;
export type Assignment = {
  observer: Observer;
  checks: string[];
  challengeHash: string;
  plan?: JobPlan;
  writer?: Identity;
  dispatched?: number;
};
export type Execution = {
  id: string;
  binding: Binding;
  created: number;
  expires: number;
  suite: Suite;
  scenarios: string[];
  regression?: JobPlan["regression"];
  tools: Policy["tools"];
  worker: string;
  build: Assignment;
  verify?: Assignment;
  superseded?: string;
  inputs?: string;
};
export const suiteReport = z.strictObject({
  planned: z.array(reason),
  discovered: z.array(reason),
  executed: z.array(reason),
  failed: z.array(reason),
  skipped: z.array(reason),
  excluded: z.record(reason, reason),
  inventory: hash,
});
export type SuiteReport = z.infer<typeof suiteReport>;
export const checkSchema = z.strictObject({
  check: id,
  status: z.enum(["pass", "fail", "incomplete"]),
  start: instant,
  end: instant,
  ref: reason,
  artifact: hash.optional(),
  suite: suiteReport.optional(),
  scenarios: z
    .array(
      z.strictObject({
        id,
        passed: z.boolean(),
      }),
    )
    .optional(),
  detail: z.unknown().optional(),
});
export type Check = z.infer<typeof checkSchema>;
export const submission = z.strictObject({
  role: roleSchema,
  plan: hash,
  challenge: hash,
  checks: z.array(checkSchema).min(1),
});
export type Submission = z.infer<typeof submission>;
export type Receipt = {
  execution: string;
  role: Role;
  plan: string;
  producer: Identity;
  challengeRef: string;
  received: number;
  batch: string;
};
export type Accepted = { receipt: Receipt; checks: Check[] };
export type Records = { build?: Accepted; verify?: Accepted; conflict?: boolean };
export const blockingChecks = ["types", "format", "lint", "boundaries", "suite", "build"] as const;
export const observationalChecks = ["duplicates", "mutation"] as const;
const challenge = (key: string, execution: string, role: Role) =>
  mac(key, "observer/" + execution + "/" + role);
type Options = {
  phase: Phase;
  scenarios: string[];
  regression?: JobPlan["regression"];
  trim?: boolean;
  inputs?: string;
};
export function reserve(
  binding: Binding,
  policy: Policy,
  options: Options,
  key: string,
  now: number,
): Execution {
  binding = bindingSchema.parse(binding);
  requireThat(
    binding.product === policy.product.id && binding.policy === digest(policy),
    "wrong-policy-or-repository",
  );
  requireThat(binding.group || binding.checkSha === binding.head, "wrong-check-sha");
  const execution = nonce();
  const assign = (role: Role, checks: string[]): Assignment => ({
    observer: structuredClone(policy.observers[role]),
    checks,
    challengeHash: digest(challenge(key, execution, role)),
  });
  const checks: string[] = [...blockingChecks, ...observationalChecks];
  if (options.regression) checks.push("regression");
  if (options.trim) checks.push("trim");
  requireThat(
    distinct(options.scenarios) && options.scenarios.every((s) => policy.scenarios.some((p) => p.id === s)),
    "unknown-scenario",
  );
  return {
    id: execution,
    binding,
    created: now,
    expires: now + policy.ttlMinutes * 60000,
    suite: structuredClone(policy.suite),
    tools: policy.tools,
    worker: policy.worker,
    scenarios: [...options.scenarios],
    regression: options.regression,
    build: assign("build", checks),
    inputs: options.inputs,
    verify: options.scenarios.length ? assign("verify", ["holdout"]) : undefined,
  };
}
export function registerDispatch(
  e: Execution,
  role: Role,
  run: string | undefined,
  now: number,
  build?: Accepted,
) {
  const a = e[role];
  requireThat(a && a.dispatched === undefined && !e.superseded && now < e.expires, "dispatch-closed");
  let artifact;
  if (role === "verify") {
    requireThat(build && validRecord(e, "build", build) && successful(e, build.checks), "unverified-build");
    artifact = build.checks.find((c) => c.check === "build")?.artifact;
    requireThat(artifact, "missing-artifact");
  }
  a.dispatched = now;
  if (!run) return;
  a.plan = jobPlanSchema.parse({
    execution: e.id,
    binding: e.binding,
    created: e.created,
    expires: e.expires,
    role,
    run,
    attempt: 1,
    required: a.checks,
    tools: e.tools,
    worker: e.worker,
    ...(role === "build"
      ? { suite: e.suite, regression: e.regression, inputs: e.inputs }
      : { artifact, scenarios: e.scenarios }),
  });
}
export function authenticate(e: Execution, role: Role, claims: Claims, now: number) {
  const assignment = e[role];
  requireThat(assignment?.plan, "unregistered-run", 409);
  requireThat(!e.superseded && now < e.expires && now >= e.created, "execution-closed", 409);
  const who = identify(claims, role, assignment.observer, assignment.plan.run);
  return { assignment, plan: assignment.plan, who };
}
export async function claim(
  e: Execution,
  role: Role,
  claims: Claims,
  key: string,
  now: number,
  api: Actions,
) {
  const { assignment: a, plan, who } = authenticate(e, role, claims, now);
  requireThat(!a.writer, "already-claimed", 409);
  const snapshot = await api.attempt(a.observer, plan.run);
  requireThat(reconcileAttempt(snapshot, a.observer, who, true) === "pending", "unregistered-job", 403);
  const proof = challenge(key, e.id, role);
  requireThat(equalSecret(digest(proof), a.challengeHash), "invalid-challenge-key", 500);
  a.writer = who;
  return { plan: structuredClone(plan), digest: digest(plan), challenge: proof };
}
const batchHeader = z.object({ role: roleSchema, challenge: hash, plan: hash });
export function verifyWriter(e: Execution, body: unknown, claims: Claims, now: number) {
  const b = batchHeader.parse(body);
  const { assignment: a, plan, who } = authenticate(e, b.role, claims, now);
  requireThat(
    a.writer &&
      digest(who) === digest(a.writer) &&
      equalSecret(digest(b.challenge), a.challengeHash) &&
      equalSecret(digest(plan), b.plan),
    "unbound-result",
    403,
  );
  return { a, who, role: b.role };
}
export function accept(e: Execution, body: unknown, claims: Claims, now: number): Accepted {
  const { a, who } = verifyWriter(e, body, claims, now);
  const b = submission.parse(body);
  requireThat(
    sameSet(
      a.checks,
      b.checks.map((c) => c.check),
    ),
    "incomplete-or-unexpected-batch",
  );
  requireThat(
    b.checks.every(
      (c) => c.start >= e.created - 5000 && c.start <= c.end && c.end <= now + 5000 && c.end < e.expires,
    ),
    "invalid-timing",
  );
  return {
    checks: b.checks,
    receipt: {
      execution: e.id,
      role: b.role,
      plan: b.plan,
      producer: who,
      challengeRef: a.challengeHash,
      received: now,
      batch: digest(b.checks),
    },
  };
}
export function append(records: Records, result: Accepted) {
  const role = result.receipt.role,
    original = records[role];
  if (original && original.receipt.batch !== result.receipt.batch) {
    records.conflict = true;
    return "conflict" as const;
  }
  if (!original) records[role] = structuredClone(result);
  return (original ?? result).receipt;
}
export function validRecord(e: Execution, role: Role, record: Accepted) {
  const a = e[role],
    r = record.receipt;
  return !!(
    a?.writer &&
    a.plan &&
    r.execution === e.id &&
    r.role === role &&
    r.received < e.expires &&
    r.received >= e.created &&
    r.plan === digest(a.plan) &&
    r.challengeRef === a.challengeHash &&
    canonical(r.producer) === canonical(a.writer) &&
    r.batch === digest(record.checks) &&
    sameSet(
      a.checks,
      record.checks.map((c) => c.check),
    )
  );
}
export function completeSuite(s: Suite, r: SuiteReport | undefined) {
  if (
    !r ||
    !r.executed.length ||
    r.failed.length ||
    r.skipped.length ||
    digest(r.excluded) !== digest(s.quarantine)
  )
    return false;
  if (!sameSet(s.expected, r.planned) || !s.expected.every((t) => r.executed.includes(t))) return false;
  const expected = r.discovered.filter((t) => !Object.hasOwn(s.quarantine, t));
  return distinct(r.discovered) && sameSet(expected, r.executed) && r.inventory === digest(r.discovered);
}
export function successful(e: Execution, checks: Check[]) {
  return checks.every((c) => {
    if (c.check === "duplicates" || c.check === "mutation") return true;
    if (c.status !== "pass") return false;
    if (c.check === "suite") return completeSuite(e.suite, c.suite);
    if (c.check === "build") return !!c.artifact;
    if (c.check === "holdout")
      return (
        !!c.artifact &&
        c.artifact === e.verify?.plan?.artifact &&
        sameSet(e.scenarios, c.scenarios?.map((s) => s.id) ?? []) &&
        c.scenarios?.every((s) => s.passed)
      );
    return true;
  });
}
export type Verification = { status: Reconciliation; reason: string };
export async function verifyRecords(
  e: Execution,
  records: Records | undefined,
  current: Binding,
  api: Actions,
  now: number,
  buildOnly = false,
): Promise<Verification> {
  const fail = (reason: string): Verification => ({ status: "failure", reason });
  const wait = (reason: string): Verification => ({ status: "pending", reason });
  if (now >= e.expires) return fail("expired");
  if (e.superseded || digest(e.binding) !== digest(current)) return fail("stale");
  if (!records) return wait("store-unavailable");
  if (records.conflict) return fail("conflict");
  if (!e.verify && records.verify) return fail("unexpected-writer");
  for (const role of ["build", "verify"] as const) {
    const a = e[role],
      record = records[role];
    if (!a || (role === "verify" && buildOnly)) continue;
    if (!a.plan) return wait("missing-dispatch-id");
    if (record && (!validRecord(e, role, record) || !successful(e, record.checks)))
      return fail("invalid-" + role);
    let snapshot;
    try {
      snapshot = await api.attempt(a.observer, a.plan.run);
    } catch {
      return wait("github-unavailable");
    }
    if (!a.writer) {
      if (snapshot.run.status === "completed") return fail("unclaimed-job");
      return wait("awaiting-claim");
    }
    const state = reconcileAttempt(snapshot, a.observer, a.writer);
    if (state === "failure") return fail("unverified-attempt");
    if (state === "pending") return wait("running");
    if (!record) return fail("missing-batch");
  }
  if (
    !buildOnly &&
    e.verify &&
    records.build?.checks.find((c) => c.check === "build")?.artifact !==
      records.verify?.checks.find((c) => c.check === "holdout")?.artifact
  )
    return fail("artifact-mismatch");
  return { status: "success", reason: "complete" };
}
