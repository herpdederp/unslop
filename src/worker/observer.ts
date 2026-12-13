import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { digest, gitSha, hash, id, requireThat, sha256 } from "../core.js";
import { GitHub } from "../github.js";
import { encodeHeader, limits, partBytes, sendParts, type Part } from "../transport.js";
import { policySchema, roleSchema, type Role } from "../policy.js";
import { jobPlanSchema, type Check } from "../records/contract.js";
import { checkoutPair } from "../source.js";
import { supervisedBase, type ApprovedTrim } from "../trim/supervised.js";
import { verifyTrim } from "../trim/selector.js";
import { DockerGuest } from "./docker.js";
import { regressionFixture } from "./suite.js";
import { supervise } from "./supervisor.js";
import { scenarioSchema, verifyArtifact } from "./verify.js";

const url = z.url().refine((value) => new URL(value).protocol === "https:");
const env = z.object({
  LINE_URL: url,
  LINE_AUDIENCE: url,
  ACTIONS_ID_TOKEN_REQUEST_URL: url,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: z.string().min(1),
  GITHUB_RUN_ID: z.string(),
  GITHUB_RUN_ATTEMPT: z.literal("1"),
  GITHUB_EVENT_NAME: z.literal("workflow_dispatch"),
});
async function observe(role: Role) {
  const settings = env.parse(process.env);
  const preflight = process.argv[3] === "--preflight";
  const execution = preflight
    ? ""
    : z
        .string()
        .regex(/^[0-9a-f]{48}$/)
        .parse(process.env.LINE_EXECUTION);
  const endpoint = new URL(
    preflight ? "/v1/observers/" + role + "/" : "/v1/executions/" + execution + "/",
    settings.LINE_URL,
  );
  async function send(
    path: string,
    body?: object | Buffer,
    challenge?: string,
    method = "POST",
    part?: Part,
  ): Promise<Response> {
    if (!part && body && (path === "artifact" || path === "results")) {
      const content = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      if (content.length > partBytes)
        return sendParts(content, limits[path], (meta, bytes) =>
          send(path, bytes, challenge, method, meta),
        );
    }
    const tokenUrl = new URL(settings.ACTIONS_ID_TOKEN_REQUEST_URL);
    tokenUrl.searchParams.set("audience", settings.LINE_AUDIENCE);
    const response = await fetch(tokenUrl, {
      headers: { Authorization: "Bearer " + settings.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    requireThat(response.ok, "oidc-unavailable");
    const { value } = z.object({ value: z.string().min(1) }).parse(await response.json());
    const binary = Buffer.isBuffer(body);
    const result = await fetch(new URL(path, endpoint), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(90000),
      headers: {
        Authorization: "Bearer " + value,
        "Content-Type": binary ? "application/octet-stream" : "application/json",
        ...(challenge ? { "X-Line-Challenge": challenge } : {}),
        ...(part ? { "X-Line-Part": encodeHeader(part), "X-Line-Role": role } : {}),
      },
      body: binary ? Uint8Array.from(body) : body ? JSON.stringify(body) : undefined,
    });
    requireThat(result.ok, "record-service-" + result.status);
    return result;
  }
  if (preflight) {
    const result = z
      .object({ role: roleSchema, run: z.string(), revision: gitSha, mode: z.literal("measure") })
      .parse(await (await send("preflight")).json());
    requireThat(
      result.role === role &&
        result.run === settings.GITHUB_RUN_ID &&
        result.revision === process.env.GITHUB_SHA,
      "unexpected-preflight-receipt",
    );
    console.log("Authenticated " + role + " observer on revision " + result.revision);
    return;
  }
  const response = z
    .object({
      plan: jobPlanSchema,
      digest: hash,
      challenge: hash,
      work: z.object({ trim: z.unknown().optional(), releaseOf: gitSha.optional() }).optional(),
      policy: policySchema.optional(),
    })
    .parse(await (await send("claim", { role })).json());
  const { plan, challenge } = response;
  requireThat(
    plan.role === role &&
      plan.execution === execution &&
      plan.run === settings.GITHUB_RUN_ID &&
      plan.expires > Date.now() &&
      digest(plan) === response.digest,
    "unbound-plan",
  );
  execFileSync("docker", ["pull", plan.worker], { stdio: "ignore", timeout: 180000 });
  const guest = new DockerGuest(plan.worker);
  let checks: Check[];
  if (role === "build") {
    const policy = response.policy,
      work = response.work;
    requireThat(
      policy &&
        work &&
        digest(policy) === plan.binding.policy &&
        digest(work) === plan.inputs &&
        policy.product.id === plan.binding.product,
      "stale-observer-inputs",
    );
    const token = z.string().min(1).parse(process.env.PRODUCT_READ_TOKEN);
    const api = new GitHub({
      token: async (repo) => {
        requireThat(repo.id === policy.product.id, "product-only");
        return token;
      },
    });
    const pair = checkoutPair(
      policy.product,
      { ...plan.binding, head: work.releaseOf ?? plan.binding.head },
      token,
    );
    const regression = plan.regression
      ? regressionFixture.parse(
          JSON.parse(readFileSync(join("regressions", plan.regression.fixture + ".json"), "utf8")),
        )
      : undefined;
    const trim = work.trim as ApprovedTrim | undefined;
    const result = await supervise(
      plan,
      {
        ...pair,
        map: policy.risk,
        regression,
        trim: trim
          ? async (outputs) => {
              const base = await supervisedBase(
                api,
                guest,
                policy,
                pair.before,
                plan.binding.base,
                Date.now(),
                trim,
                !!work.releaseOf,
              );
              requireThat(digest(trim.spec) === plan.binding.spec, "standing-spec-mismatch");
              return verifyTrim(base, trim.selection, trim.spec, pair.after, trim.proof, outputs);
            }
          : undefined,
      },
      guest,
    );
    checks = result.checks;
    if (result.bytes) {
      const saved = z
        .object({ digest: hash })
        .parse(await (await send("artifact", result.bytes, challenge, "PUT")).json());
      requireThat(saved.digest === sha256(result.bytes), "artifact-upload");
    }
  } else {
    const artifact = Buffer.from(await (await send("artifact", undefined, challenge, "GET")).arrayBuffer());
    const manifest = z
      .array(scenarioSchema)
      .parse(JSON.parse(readFileSync("private/scenarios.json", "utf8")));
    const required = manifest.filter((s) => plan.scenarios?.includes(id.parse(s.id)));
    checks = [await verifyArtifact(plan, artifact, required, guest)];
  }
  const batch = { role, plan: response.digest, challenge, checks };
  let result;
  for (let retry = 0; retry < 3; retry++) {
    try {
      result = await (await send("results", batch, challenge)).json();
      break;
    } catch (error) {
      if (retry === 2 || Date.now() >= plan.expires) throw error;
    }
  }
  const receipt = z.object({ execution: id, batch: hash, plan: hash, role: roleSchema }).parse(result);
  requireThat(
    receipt.batch === digest(checks) &&
      receipt.execution === plan.execution &&
      receipt.plan === response.digest &&
      receipt.role === role,
    "unexpected-receipt",
  );
  console.log("Recorded " + checks.length + " observations for " + receipt.execution);
}
observe(roleSchema.parse(process.argv[2])).catch((error) => {
  console.error(
    "Observer stopped",
    error instanceof Error && /^[a-z0-9-]+$/.test(error.message) ? error.message : "unavailable",
  );
  process.exitCode = 1;
});
