import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { githubId, gitSha, LineError, requireThat } from "../core.js";
import type { Observer, Role } from "../policy.js";

const numberId = z.union([githubId, z.int().positive().transform(String)]);
const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"));
const claims = z.object({
  repository_id: numberId,
  repository: z.string(),
  repository_visibility: z.literal("private").optional(),
  workflow_ref: z.string(),
  workflow_sha: gitSha,
  run_id: numberId,
  run_attempt: numberId,
  check_run_id: numberId,
  event_name: z.literal("workflow_dispatch"),
  aud: z.string(),
  iat: z.int(),
  exp: z.int(),
});
export type Claims = z.infer<typeof claims>;
export async function verifyToken(
  token: string,
  audience: string,
  now: number,
  resolve: JWTVerifyGetKey = keys,
) {
  try {
    const { payload } = await jwtVerify(token, resolve, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["iat", "exp", "sub"],
      maxTokenAge: "10m",
      currentDate: new Date(now),
    });
    const c = claims.parse(payload);
    requireThat(c.exp - c.iat <= 600 && c.iat * 1000 <= now + 5000, "token-age");
    return c;
  } catch {
    throw new LineError("invalid-actions-token", 401);
  }
}
export type Identity = {
  role: Role;
  repoId: string;
  workflow: string;
  revision: string;
  run: string;
  attempt: 1;
  checkRun: string;
};
export function identify(
  c: Claims,
  role: Role,
  observer: Pick<Observer, "id" | "name" | "workflow" | "ref" | "revision">,
  run: string,
): Identity {
  const workflow = observer.name + "/" + observer.workflow + "@" + observer.ref;
  requireThat(
    c.repository_id === observer.id &&
      c.repository === observer.name &&
      c.workflow_ref === workflow &&
      c.workflow_sha === observer.revision &&
      c.run_id === run &&
      c.run_attempt === "1",
    "unregistered-producer",
    403,
  );
  return {
    role,
    repoId: c.repository_id,
    workflow,
    revision: c.workflow_sha,
    run,
    attempt: 1,
    checkRun: c.check_run_id,
  };
}
const status = z.object({ status: z.string(), conclusion: z.string().nullable() });
export const attemptSchema = status.extend({
  id: numberId,
  run_attempt: z.int(),
  head_sha: gitSha,
  path: z.string(),
  event: z.string(),
  repository: z.object({ id: numberId, full_name: z.string() }),
});
export const jobSchema = status.extend({
  id: numberId,
  name: z.string(),
  run_id: numberId,
  run_attempt: z.int().optional(),
  head_sha: gitSha,
  check_run_url: z.string(),
  steps: z.array(status.extend({ name: z.string() })).optional(),
});
export const jobPage = z.object({ total_count: z.int().nonnegative(), jobs: z.array(jobSchema) });
export type Attempt = { run: z.infer<typeof attemptSchema>; jobs: z.infer<typeof jobSchema>[] };
export interface Actions {
  attempt(observer: Observer, run: string): Promise<Attempt>;
}
export type Reconciliation = "pending" | "success" | "failure";
function outcome(s: z.infer<typeof status>): Reconciliation {
  if (s.status === "completed") return s.conclusion === "success" ? "success" : "failure";
  return ["queued", "waiting", "pending", "requested", "in_progress"].includes(s.status) &&
    s.conclusion === null
    ? "pending"
    : "failure";
}
export function reconcileAttempt(
  snapshot: Attempt,
  observer: Observer,
  writer: Identity,
  claiming = false,
): Reconciliation {
  const { run, jobs } = snapshot;
  if (
    run.id !== writer.run ||
    run.run_attempt !== 1 ||
    run.repository.id !== observer.id ||
    run.repository.full_name !== observer.name ||
    run.event !== "workflow_dispatch" ||
    run.path !== observer.workflow ||
    run.head_sha !== observer.revision
  )
    return "failure";
  const verdict = outcome(run);
  if (verdict === "failure") return verdict;
  const wanted = { [observer.job]: observer.steps, ...observer.otherJobs };
  for (const [name, steps] of Object.entries(wanted)) {
    const hits = jobs.filter((job) => job.name === name);
    if (!hits.length && verdict === "pending" && name !== observer.job) continue;
    if (hits.length !== 1) return "failure";
    const job = hits[0]!;
    if (
      job.run_id !== run.id ||
      (job.run_attempt ?? 1) !== 1 ||
      job.head_sha !== observer.revision ||
      (name === observer.job &&
        job.check_run_url !==
          "https://api.github.com/repos/" + observer.name + "/check-runs/" + writer.checkRun)
    )
      return "failure";
    const jobStatus = outcome(job);
    if (jobStatus === "failure" || (jobStatus === "pending" && verdict === "success")) return "failure";
    if (jobStatus === "pending") continue;
    for (const step of steps) {
      const matches = job.steps?.filter((s) => s.name === step) ?? [];
      if (matches.length !== 1 || outcome(matches[0]!) !== "success") return "failure";
    }
  }
  if (claiming && verdict !== "pending") return "failure";
  return verdict;
}
