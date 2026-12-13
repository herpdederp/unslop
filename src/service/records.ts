import { digest, equalSecret, hash, requireThat } from "../core.js";
import type { State, Change } from "../line/state.js";
import type { Role } from "../policy.js";
import { accept, authenticate, claim, verifyWriter, type Execution } from "../records/contract.js";
import { verifyToken, type Actions } from "../records/identity.js";
import { ingest, Journal, storeArtifact, type Connection } from "../records/store.js";
import { receivePart } from "../records/transfers.js";
import { limits, parseJSON, type Part } from "../transport.js";
import type { ApprovedTrim } from "../trim/supervised.js";
import type { Analysis } from "../analysis/diff.js";
import type { Evidence } from "../line/behavior.js";
import type { Decision } from "../line/verdict.js";

export type Work = { trim?: ApprovedTrim; releaseOf?: string };
export type Job = {
  pr: number;
  title: string;
  spec: Change["spec"];
  intent: Change["intent"];
  execution: Execution;
  analysis: Analysis;
  work: Work;
  extra: Evidence;
  status:
    | "reserved"
    | "running"
    | "review"
    | "landing"
    | "checked"
    | "landed"
    | "released"
    | "failed"
    | "superseded";
  check?: string;
  last?: Decision;
  reason?: string;
  actual?: string;
  acceptedAt?: number;
  blockedAt?: number;
  suggestions?: string[];
  rejected?: string[];
  published?: { at: number; check: string; decision: string };
};
export const stream = (execution: string) => "execution/" + execution;
export interface Store {
  locked<T>(fn: (journal: Journal) => Promise<T>): Promise<T>;
  writer: Connection;
}
export async function loadJob(j: Journal, execution: string) {
  const job = await j.latest<Job>(stream(execution));
  requireThat(job && job.execution.id === execution, "unknown-execution", 404);
  return job;
}
export class RecordService {
  constructor(
    readonly db: Store,
    private api: Actions,
    private key: string,
    private audience: string,
    private authenticateToken = verifyToken,
    private clock: () => number = Date.now,
  ) {}
  async request(
    id: string,
    operation: "claim" | "results" | "upload" | "download",
    bearer: string,
    role: Role,
    body: unknown,
    challenge?: string,
    part?: Part,
  ) {
    const claims = await this.authenticateToken(bearer, this.audience, this.clock());
    return this.db.locked(async (j) => {
      const job = await loadJob(j, id),
        e = job.execution,
        now = this.clock();
      requireThat(!["superseded", "failed"].includes(job.status), "closed-execution", 409);
      if (part) {
        requireThat(
          Buffer.isBuffer(body) &&
            (operation === "results" || (operation === "upload" && role === "build")),
          "invalid-transfer",
          400,
        );
        const { assignment, who } = authenticate(e, role, claims, now);
        requireThat(
          assignment.writer &&
            digest(who) === digest(assignment.writer) &&
            challenge &&
            equalSecret(digest(challenge), assignment.challengeHash),
          "part-writer",
          403,
        );
        const result = await receivePart(
          j,
          [id, role, operation].join("/"),
          part,
          body,
          operation === "results" ? limits.results : limits.artifact,
          now,
          e.expires,
        );
        if (!Buffer.isBuffer(result)) return result;
        body = operation === "results" ? parseJSON(result) : result;
      }
      if (operation === "claim") {
        const response = await claim(e, role, claims, this.key, now, this.api);
        await j.register(e, role);
        await j.save(stream(id), "claimed-" + role, job, now);
        const state = await j.latest<State>("line");
        requireThat(state?.approved === e.binding.policy, "stale-policy", 409);
        return { ...response, ...(role === "build" ? { work: job.work, policy: state.policy } : {}) };
      }
      if (operation === "results") {
        const writer = verifyWriter(e, body, claims, now);
        requireThat(writer.role === role, "role-mismatch", 403);
        const original = (await j.records(id))[role];
        if (original) {
          // Authenticate before comparing. A changed second submission must
          // conflict even if the second body is malformed or omits a check.
          const { challenge: secret, ...submitted } = body as Record<string, unknown>;
          const expected = { role, plan: original.receipt.plan, checks: original.checks };
          requireThat(typeof secret === "string", "challenge", 403);
          if (digest(submitted) !== digest(expected)) {
            const batch = digest(submitted);
            const conflict = await ingest(this.db.writer, {
              receipt: { ...original.receipt, batch, received: now },
              checks: [],
            });
            requireThat("conflict" in conflict, "conflict-store-failed", 503);
            await j.save("alerts/" + id, "conflicting-replay", { at: now, role, batch }, now);
            return conflict;
          }
          return original.receipt;
        }
        const record = accept(e, body, claims, now);
        const artifact = record.checks.find((c) => c.check === "build");
        if (artifact?.status === "pass") await j.artifact(id, hash.parse(artifact.artifact));
        const receipt = await ingest(this.db.writer, record);
        if ("conflict" in receipt) {
          await j.save(
            "alerts/" + id,
            "conflicting-replay",
            { at: now, role: record.receipt.role, batch: record.receipt.batch },
            now,
          );
        }
        return receipt;
      }
      const { assignment, who, plan } = authenticate(e, role, claims, now);
      requireThat(
        assignment.writer &&
          digest(who) === digest(assignment.writer) &&
          challenge &&
          equalSecret(digest(challenge), assignment.challengeHash),
        "artifact-writer",
        403,
      );
      if (operation === "upload") {
        requireThat(role === "build" && Buffer.isBuffer(body), "build-only", 403);
        return { digest: await storeArtifact(this.db.writer, e, body) };
      }
      requireThat(role === "verify" && plan.artifact, "verifier-only", 403);
      return j.artifact(id, plan.artifact);
    });
  }
}
