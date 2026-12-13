import { z } from "zod";
import { digest, gitSha, id, requireThat, sha256, signed } from "../core.js";
import { authenticateWebhook } from "../github.js";
import { summarizeBaseline } from "../line/baseline.js";
import { startBaseline, type Pilot } from "../line/phases.js";
import { measurementSchema, type Measurement, type Role } from "../policy.js";
import { identify, verifyToken, type Identity } from "../records/identity.js";
import type { Journal } from "../records/store.js";
import { parseJSON } from "../transport.js";
import { observations, recordObservation } from "./measurements.js";
import { envelope, verifyCommand } from "./operations.js";
import type { Store } from "./records.js";

const deliveryBody = z.object({
  repository: z.object({
    id: z.int().positive(),
    private: z.literal(true),
    full_name: z.string(),
  }),
  action: id.optional(),
  number: z.int().positive().optional(),
  pull_request: z.object({ number: z.int().positive(), head: z.object({ sha: gitSha }) }).optional(),
  after: gitSha.optional(),
});
const eventName = z.enum(["ping", "push", "pull_request", "pull_request_review"]);
type Signal = { event: z.infer<typeof eventName>; payload: string; delivery: string };

export function serviceAudience(value: string) {
  const u = new URL(value);
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.hash &&
    u.hostname.replace(/\.$/, "") !== "github.com"
  );
}

// A bad audience can prevent GitHub from issuing the first token. An
// operator can authorize one correction before the initial handshake.
// Never treat a different repository, revision or signer as that correction.
export function audienceApproval(previous: Measurement, next: Measurement) {
  requireThat(
    previous.observers &&
      next.observers &&
      next.observers.audience !== previous.observers.audience &&
      serviceAudience(next.observers.audience) &&
      digest({ ...previous, observers: { ...previous.observers, audience: next.observers.audience } }) ===
        digest(next),
    "audience-only",
    409,
  );
  return { purpose: "measurement-audience", previous: digest(previous), next: digest(next) };
}
async function canCorrect(j: Journal) {
  requireThat(
    !(await j.latest("line")) &&
      !(await j.latest("pilot")) &&
      !(await j.streams("preflight/")).length &&
      !(await j.latest("audience/applied")),
    "audience-locked",
    409,
  );
}

// Offline operator setup only. No HTTP route can stage or sign this change.
export async function stageAudience(db: Store, next: Measurement, signature: string) {
  await db.locked(async (j) => {
    await canCorrect(j);
    const old = await j.latest<Measurement>("measurement");
    requireThat(old, "missing-measurement-profile", 409);
    const approval = audienceApproval(old, measurementSchema.parse(next));
    requireThat(signed(old.publicKey, approval, signature), "invalid-audience-approval", 403);
    const path = "audience/pending";
    const prior = await j.latest<{ signature: string }>(path);
    if (prior) requireThat(prior.signature === signature, "audience-already-pending", 409);
    else await j.save(path, "approved", { ...approval, signature });
  });
}

// Keep the original pilot, signed command history and observation streams when
// a reviewed full policy takes over. No App identity or reviewer is implied here.
export class MeasurementLine {
  readonly profile: Measurement;
  readonly approved: string;
  constructor(
    readonly db: Store,
    profile: Measurement,
    private secret: string,
    private clock: () => number = Date.now,
    private authenticate = verifyToken,
  ) {
    this.profile = measurementSchema.parse(profile);
    this.approved = digest(this.profile);
  }
  private async current(j: Journal, initialize = false) {
    requireThat(!(await j.latest("line")), "profile-retired", 409);
    const old = await j.latest<Measurement>("measurement");
    if (old && digest(old) === this.approved) return;
    if (initialize && old?.observers && this.profile.observers) {
      const pending = await j.latest<{ signature: string }>("audience/pending");
      if (pending) {
        await canCorrect(j);
        const approval = audienceApproval(old, this.profile);
        requireThat(signed(old.publicKey, approval, pending.signature), "invalid-audience-approval", 403);
        await j.save("audience/applied", "activated", approval, this.clock());
        await j.save("measurement", "audience-corrected", this.profile, this.clock());
        return;
      }
    }
    if (initialize && this.profile.observers)
      requireThat(serviceAudience(this.profile.observers.audience), "invalid-observer-audience");
    requireThat(
      initialize &&
        (!old ||
          (!old.product &&
            this.profile.product &&
            old.maintainer === this.profile.maintainer &&
            old.publicKey === this.profile.publicKey)),
      "measurement-profile-mismatch",
      409,
    );
    await j.save("measurement", "configured", this.profile, this.clock());
  }
  async start() {
    await this.db.locked((j) => this.current(j, true));
  }
  async check() {
    await this.db.locked((j) => this.current(j));
  }
  // Prove the protected workflows can reach this installation. These receipts
  // do not register executions, grant artifact access or satisfy a check.
  async preflight(role: Role, token: string) {
    const observers = this.profile.observers;
    requireThat(observers, "observers-unconfigured", 404);
    const claims = await this.authenticate(token, observers.audience, this.clock());
    requireThat(claims.repository_visibility === "private", "private-observer-required", 403);
    const identity = identify(
      claims,
      role,
      {
        ...observers[role],
        workflow: ".github/workflows/preflight.yml",
        ref: "refs/heads/main",
      },
      claims.run_id,
    );
    return this.db.locked(async (j) => {
      await this.current(j);
      const name = "preflight/" + role + "/" + identity.run;
      const seen = await j.latest<Identity>(name);
      if (seen) requireThat(digest(seen) === digest(identity), "preflight-conflict", 409);
      else await j.save(name, "authenticated", identity, this.clock());
      return { role, run: identity.run, revision: identity.revision, mode: "measure" };
    });
  }
  async webhook(delivery: string, event: string, signature: string, body: Buffer) {
    authenticateWebhook(body, signature, this.secret);
    const product = this.profile.product;
    requireThat(product, "product-unconfigured", 409);
    id.parse(delivery);
    const kind = eventName.parse(event);
    const payload = deliveryBody.parse(parseJSON(body));
    requireThat(
      String(payload.repository.id) === product.id &&
        payload.repository.full_name.toLowerCase() === product.name.toLowerCase(),
      "unregistered-product",
      403,
    );
    const hash = sha256(body);
    return this.db.locked(async (j) => {
      await this.current(j);
      if (!(await j.delivery(delivery, hash))) return { duplicate: true };
      // Headers are not part of the signed body. Suppress repeated bodies too.
      // A signal is never a signed observation, a verdict or graduation credit.
      const path = "signal/" + hash;
      if (await j.latest(path)) return { duplicate: true };
      await j.save(
        path,
        "received",
        {
          event: kind,
          delivery,
          payload: hash,
          pr: payload.pull_request?.number ?? payload.number,
          action: payload.action,
          sha: payload.pull_request?.head.sha ?? payload.after,
        },
        this.clock(),
      );
      return { accepted: true };
    });
  }
  async command(body: unknown) {
    const message = envelope.parse(body);
    const { command, actor } = message;
    requireThat(actor === this.profile.maintainer, "invalid-operator", 403);
    verifyCommand(message, this.profile.publicKey, this.approved, this.clock());
    return this.db.locked(async (j) => {
      const at = this.clock();
      await this.current(j);
      const path = "operator/" + message.nonce;
      requireThat(!(await j.latest(path)), "command-replay", 409);
      const pilot = (await j.latest<Pilot>("pilot")) ?? { exits: [] };
      let result: unknown;
      switch (command.action) {
        case "threshold":
          requireThat(this.profile.product, "product-unconfigured", 409);
          startBaseline(pilot, command.rule, at);
          await j.save("pilot", "threshold", pilot, at);
          result = { ok: true, policy: this.approved, started: at };
          break;
        case "observe":
          requireThat(this.profile.product, "product-unconfigured", 409);
          result = await recordObservation(j, pilot, at, command.observation);
          break;
        case "report": {
          requireThat(command.from <= at, "invalid-report-period");
          const signals = [];
          for (const row of await j.latestByPrefix<Signal>("signal/")) {
            if (row.at >= command.from && row.at <= at) signals.push({ ...row.data, received: row.at });
          }
          result = {
            mode: "measure",
            phase: 0,
            enrolled: false,
            policy: this.approved,
            product: this.profile.product ?? null,
            preflight: (await j.latestByPrefix<Identity>("preflight/")).map((r) => ({
              ...r.data,
              at: r.at,
            })),
            pilot: { started: pilot.started, threshold: pilot.rule, stopped: pilot.stopped ?? false },
            baseline: summarizeBaseline(
              await observations(j),
              Math.max(command.from, pilot.started ?? 0),
              at,
            ),
            signals: signals.sort((a, b) => a.received - b.received),
          };
          break;
        }
        default:
          requireThat(false, "measurement-only", 403);
      }
      await j.save(path, command.action, message, at);
      return result;
    });
  }
}
