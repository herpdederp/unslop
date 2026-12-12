import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { hash, requireThat } from "../core.js";
import { GitHub, Installation } from "../github.js";
import { configuredOperators, parsePolicy } from "../policy.js";
import { Database } from "../records/store.js";
import { Controller } from "./controller.js";
import { Operations } from "./operations.js";
import { RecordService } from "./records.js";
import { server } from "./server.js";
import { Transactions } from "./transactions.js";

const settings = z.object({
  LINE_POLICY: z.string().min(1),
  LINE_APPROVED_DIGEST_FILE: z.string().min(1),
  LINE_PROFILE: hash,
  LINE_MODE: z.enum(["measure", "check", "land"]).default("measure"),
  LINE_SESSIONS: z.string().min(1),
  LINE_APP_PRIVATE_KEY_FILE: z.string().min(1),
  LINE_WEBHOOK_SECRET: z.string().min(32),
  LINE_DRAW_KEY: z.string().min(32),
  LINE_CHALLENGE_KEY: z.string().min(32),
  LINE_CONTROLLER_DATABASE: z.string().min(1),
  LINE_INGEST_DATABASE: z.string().min(1),
  LINE_HOST: z.string().default("127.0.0.1"),
  LINE_PORT: z.coerce.number().int().positive().max(65535).default(8080),
});
async function main() {
  const env = settings.parse(process.env);
  requireThat(
    new Set([env.LINE_DRAW_KEY, env.LINE_CHALLENGE_KEY, env.LINE_WEBHOOK_SECRET]).size === 3,
    "separate-service-keys-required",
  );
  const initial = parsePolicy(readFileSync(env.LINE_POLICY, "utf8"));
  const sessionDirectory = resolve(env.LINE_SESSIONS);
  mkdirSync(sessionDirectory, { recursive: true, mode: 0o700 });
  const api = new GitHub(
    new Installation(initial.app, readFileSync(env.LINE_APP_PRIVATE_KEY_FILE, "utf8")),
  );
  const db = new Database(env.LINE_CONTROLLER_DATABASE, env.LINE_INGEST_DATABASE);
  await db.checkRoles();
  const externalDigest = () => hash.parse(readFileSync(env.LINE_APPROVED_DIGEST_FILE, "utf8").trim());
  const tx = new Transactions(db, {
    initial,
    externalDigest,
    sessionDirectory,
    profile: env.LINE_PROFILE,
    key: env.LINE_DRAW_KEY,
    challengeKey: env.LINE_CHALLENGE_KEY,
    mode: env.LINE_MODE,
    webhookSecret: env.LINE_WEBHOOK_SECRET,
  });
  const controller = new Controller(tx, api),
    operators = new Operations(controller);
  const records = new RecordService(db, api, env.LINE_CHALLENGE_KEY, initial.audience);
  const app = server({
    records,
    webhook: controller.webhook.bind(controller),
    command: operators.execute.bind(operators),
  });
  await tx.run("startup", async ({ s }) => {
    requireThat(configuredOperators(s.policy), "missing-operator-public-keys");
    requireThat(
      s.policy.app === initial.app && initial.audience === s.policy.audience,
      "deployment-policy-mismatch",
    );
  });
  let busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    try {
      await controller.pump();
    } catch {
      console.error("Controller reconciliation unavailable. Automatic landing withheld.");
    } finally {
      busy = false;
    }
  };
  app.listen(env.LINE_PORT, env.LINE_HOST, () => {
    console.log("Anti-slop line listening in " + env.LINE_MODE + " mode");
    void pump();
  });
  const timer = setInterval(pump, 15000);
  const stop = () => {
    clearInterval(timer);
    app.close(() => void db.end());
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch((error) => {
  if (error instanceof z.ZodError)
    console.error(
      "Configuration rejected",
      error.issues.map((issue) => issue.path.join(".")),
    );
  else console.error("Startup rejected. Verify configuration, role grants and protected policy.");
  process.exitCode = 1;
});
