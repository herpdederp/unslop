import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { digest, distinct, hash, requireThat } from "../core.js";
import { GitHub, Installation } from "../github.js";
import { configuredOperators, parseMeasurement, parsePolicy } from "../policy.js";
import { Database } from "../records/store.js";
import { sandboxImage, sandboxProfile, VercelBuilder } from "../sandbox.js";
import { Controller } from "./controller.js";
import { MeasurementLine } from "./measurement.js";
import { commandTransfer } from "./command-transfer.js";
import { expireParts } from "../records/transfers.js";
import { Operations } from "./operations.js";
import { RecordService, type Store } from "./records.js";
import type { Routes } from "./server.js";
import { Transactions, type Runtime } from "./transactions.js";

const fields = {
  LINE_WEBHOOK_SECRET: z.string().min(32),
  LINE_CONTROLLER_DATABASE: z.string().min(1),
  LINE_INGEST_DATABASE: z.string().min(1),
};
const authority = {
  LINE_PROFILE: hash,
  LINE_DRAW_KEY: z.string().min(32),
  LINE_CHALLENGE_KEY: z.string().min(32),
};
const local = z.object({
  ...fields,
  ...authority,
  LINE_POLICY: z.string().min(1),
  LINE_APPROVED_DIGEST_FILE: z.string().min(1),
  LINE_MODE: z.enum(["measure", "check", "land"]).default("measure"),
  LINE_SESSIONS: z.string().min(1),
  LINE_APP_PRIVATE_KEY_FILE: z.string().min(1),
  LINE_HOST: z.string().default("127.0.0.1"),
  LINE_PORT: z.coerce.number().int().positive().max(65535).default(8080),
});

function pooler(group: string) {
  return z.string().refine((value) => {
    try {
      const u = new URL(value);
      // pg-connection-string also accepts configuration in URL parameters.
      // Do not let those override the certificate check or choose a new host.
      return (
        (u.protocol === "postgresql:" || u.protocol === "postgres:") &&
        u.username.startsWith(group + ".") &&
        /^[a-z]{20}$/.test(u.username.slice(group.length + 1)) &&
        !!u.password &&
        /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(u.hostname) &&
        u.port === "6543" &&
        u.pathname === "/postgres" &&
        !u.search &&
        !u.hash
      );
    } catch {
      return false;
    }
  }, "expected a Supabase transaction pooler");
}
const cloud = z.object({
  ...fields,
  LINE_CONTROLLER_DATABASE: pooler("line_controller"),
  LINE_INGEST_DATABASE: pooler("line_ingest"),
  LINE_APPROVED_DIGEST: hash,
  LINE_MODE: z.literal("measure"),
  CRON_SECRET: z.string().min(32),
  PORT: z.coerce.number().int().positive().max(65535).default(8080),
});
const complete = z.object({
  ...authority,
  LINE_POLICY_JSON: z.string().min(1),
  LINE_APP_PRIVATE_KEY: z.string().min(1),
  LINE_SANDBOX_IMAGE: sandboxImage.optional(),
  LINE_SANDBOX_ENVIRONMENT: hash.optional(),
});
type Listener = { routes: Routes; pump?: () => Promise<void> };
export function cloudSettings(input: NodeJS.ProcessEnv) {
  const env = cloud.parse(input);
  const control = new URL(env.LINE_CONTROLLER_DATABASE),
    writer = new URL(env.LINE_INGEST_DATABASE);
  requireThat(
    control.host === writer.host &&
      control.username.split(".")[1] === writer.username.split(".")[1] &&
      control.password !== writer.password,
    "separate-project-roles-required",
  );
  requireThat(!!input.LINE_MEASUREMENT_JSON !== !!input.LINE_POLICY_JSON, "choose-one-profile");
  if (input.LINE_MEASUREMENT_JSON) {
    requireThat(
      !input.LINE_APP_PRIVATE_KEY && !input.LINE_DRAW_KEY && !input.LINE_CHALLENGE_KEY,
      "remove-unused-authority",
    );
    const profile = parseMeasurement(input.LINE_MEASUREMENT_JSON);
    requireThat(env.LINE_APPROVED_DIGEST === digest(profile), "unapproved-measurement-profile");
    requireThat(env.CRON_SECRET !== env.LINE_WEBHOOK_SECRET, "separate-service-keys-required");
    return { ...env, profile };
  }
  const full = complete.parse(input);
  if (full.LINE_SANDBOX_IMAGE || full.LINE_SANDBOX_ENVIRONMENT)
    requireThat(
      full.LINE_SANDBOX_IMAGE &&
        full.LINE_SANDBOX_ENVIRONMENT &&
        full.LINE_PROFILE === sandboxProfile(full.LINE_SANDBOX_IMAGE, full.LINE_SANDBOX_ENVIRONMENT),
      "sandbox-profile-mismatch",
    );
  const initial = parsePolicy(full.LINE_POLICY_JSON);
  requireThat(
    env.LINE_APPROVED_DIGEST === digest(initial) && configuredOperators(initial),
    "unapproved-policy",
  );
  requireThat(
    distinct([env.LINE_WEBHOOK_SECRET, env.CRON_SECRET, full.LINE_CHALLENGE_KEY, full.LINE_DRAW_KEY]),
    "separate-service-keys-required",
  );
  return { ...env, ...full, initial };
}
export async function fullLine(db: Store, config: Runtime, pem: string): Promise<Required<Listener>> {
  const { initial } = config;
  requireThat(
    distinct([config.key, config.challengeKey, config.webhookSecret]),
    "separate-service-keys-required",
  );
  mkdirSync(config.sessionDirectory, { recursive: true, mode: 0o700 });
  const api = new GitHub(new Installation(initial.app, pem));
  const tx = new Transactions(db, config);
  const controller = new Controller(tx, api),
    operators = new Operations(controller);
  const records = new RecordService(db, api, config.challengeKey, initial.audience);
  await tx.run("startup", async ({ s }) => {
    requireThat(configuredOperators(s.policy), "missing-operator-public-keys");
    requireThat(
      s.policy.app === initial.app && initial.audience === s.policy.audience,
      "deployment-policy-mismatch",
    );
  });
  return {
    routes: {
      records,
      webhook: controller.webhook.bind(controller),
      command: operators.execute.bind(operators),
      commandPart: commandTransfer(db, operators.execute.bind(operators)),
    },
    pump: async () => {
      await db.locked((j) => expireParts(j, Date.now()));
      await controller.pump();
    },
  };
}
export async function cloudRoutes(
  db: Store & Pick<Database, "checkRoles">,
  env: ReturnType<typeof cloudSettings>,
): Promise<Routes> {
  await db.checkRoles();
  if ("profile" in env) {
    const line = new MeasurementLine(db, env.profile, env.LINE_WEBHOOK_SECRET);
    await line.start();
    return {
      webhook: line.webhook.bind(line),
      preflight: line.preflight.bind(line),
      command: line.command.bind(line),
      commandPart: commandTransfer(db, line.command.bind(line)),
      cron: {
        secret: env.CRON_SECRET,
        reconcile: async () => {
          await line.check();
          await db.locked((j) => expireParts(j, Date.now()));
        },
      },
      health: async () => {
        await line.check();
        return { status: "up", mode: "measure", phase: 0, enrolled: false };
      },
    };
  }
  const app = await fullLine(
    db,
    {
      initial: env.initial,
      externalDigest: () => env.LINE_APPROVED_DIGEST,
      sessionDirectory: "/tmp/unslop-sessions",
      profile: env.LINE_PROFILE,
      key: env.LINE_DRAW_KEY,
      challengeKey: env.LINE_CHALLENGE_KEY,
      webhookSecret: env.LINE_WEBHOOK_SECRET,
      mode: "measure",
      hosted: { sandbox: env.LINE_SANDBOX_IMAGE ? new VercelBuilder(env.LINE_SANDBOX_IMAGE) : undefined },
    },
    env.LINE_APP_PRIVATE_KEY,
  );
  return {
    ...app.routes,
    cron: { secret: env.CRON_SECRET, reconcile: app.pump },
    health: async () => {
      await db.checkRoles();
      return { status: "up", mode: "measure" };
    },
  };
}

export async function runtime(input: NodeJS.ProcessEnv, hosted: boolean) {
  if (hosted) {
    const env = cloudSettings(input);
    const db = new Database(env.LINE_CONTROLLER_DATABASE, env.LINE_INGEST_DATABASE, true);
    try {
      const routes = await cloudRoutes(db, env);
      return { db, routes, host: "0.0.0.0", port: env.PORT, mode: env.LINE_MODE, pump: undefined };
    } catch (error) {
      await db.end();
      throw error;
    }
  }
  const env = local.parse(input);
  const db = new Database(env.LINE_CONTROLLER_DATABASE, env.LINE_INGEST_DATABASE);
  try {
    await db.checkRoles();
    const app = await fullLine(
      db,
      {
        initial: parsePolicy(readFileSync(env.LINE_POLICY, "utf8")),
        externalDigest: () => hash.parse(readFileSync(env.LINE_APPROVED_DIGEST_FILE, "utf8").trim()),
        sessionDirectory: resolve(env.LINE_SESSIONS),
        profile: env.LINE_PROFILE,
        key: env.LINE_DRAW_KEY,
        challengeKey: env.LINE_CHALLENGE_KEY,
        mode: env.LINE_MODE,
        webhookSecret: env.LINE_WEBHOOK_SECRET,
      },
      readFileSync(env.LINE_APP_PRIVATE_KEY_FILE, "utf8"),
    );
    return { db, ...app, host: env.LINE_HOST, port: env.LINE_PORT, mode: env.LINE_MODE };
  } catch (error) {
    await db.end();
    throw error;
  }
}
