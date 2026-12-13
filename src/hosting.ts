import { createHash, createHmac, generateKeyPairSync, pbkdf2Sync, randomBytes } from "node:crypto";
import { z } from "zod";
import { canonical, digest, requireThat } from "./core.js";
import { measurementSchema } from "./policy.js";
import { cloudSettings } from "./service/runtime.js";
import { serviceAudience } from "./service/measurement.js";

export const targetSchema = z.strictObject({
  scope: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  team: z.string().regex(/^team_[a-zA-Z0-9]+$/),
  project: z.string().regex(/^prj_[a-zA-Z0-9]+$/),
  database: z.string().regex(/^[a-z]{20}$/),
  pooler: z.string().regex(/^[a-z0-9-]+\.pooler\.supabase\.com$/),
  maintainer: measurementSchema.shape.maintainer,
  product: measurementSchema.shape.product,
  observers: measurementSchema.shape.observers,
});
export type Target = z.infer<typeof targetSchema>;
export function verifyLink(target: Target, value: unknown) {
  const current = z
    .object({ orgId: z.string(), projectId: z.string(), projectName: z.literal("unslop") })
    .parse(value);
  requireThat(current.orgId === target.team && current.projectId === target.project, "wrong-vercel-link");
}

// PostgreSQL accepts a salted SCRAM verifier in CREATE ROLE. The migration
// transcript does not need either generated database password.
export function scram(password: string) {
  requireThat(/^[a-z0-9]{48,100}$/i.test(password), "expected-generated-password");
  const salt = randomBytes(16),
    count = 4096;
  const salted = pbkdf2Sync(password, salt, count, 32, "sha256");
  const key = (name: string) => createHmac("sha256", salted).update(name).digest();
  const stored = createHash("sha256").update(key("Client Key")).digest("base64");
  return (
    "SCRAM-SHA-256$" +
    count +
    ":" +
    salt.toString("base64") +
    "$" +
    stored +
    ":" +
    key("Server Key").toString("base64")
  );
}
export function prepareHost(target: Target) {
  requireThat(!target.observers || serviceAudience(target.observers.audience), "invalid-observer-audience");
  const keys = generateKeyPairSync("ed25519");
  const profile = measurementSchema.parse({
    kind: "measurement",
    maintainer: target.maintainer,
    product: target.product,
    observers: target.observers,
    publicKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
  });
  const random = () => randomBytes(32).toString("hex");
  const control = random(),
    ingest = random();
  const connection = (name: string, password: string) =>
    "postgresql://" +
    name +
    "." +
    target.database +
    ":" +
    password +
    "@" +
    target.pooler +
    ":6543/postgres";
  const environment = {
    LINE_MODE: "measure",
    PORT: "8080",
    LINE_MEASUREMENT_JSON: canonical(profile),
    LINE_APPROVED_DIGEST: digest(profile),
    LINE_CONTROLLER_DATABASE: connection("line_controller", control),
    LINE_INGEST_DATABASE: connection("line_ingest", ingest),
    CRON_SECRET: random(),
    LINE_WEBHOOK_SECRET: random(),
  };
  cloudSettings(environment);
  const sql =
    [
      "CREATE ROLE line_controller LOGIN INHERIT PASSWORD '" + scram(control) + "';",
      "CREATE ROLE line_ingest LOGIN INHERIT PASSWORD '" + scram(ingest) + "';",
      "GRANT unslop_control TO line_controller;",
      "GRANT unslop_ingest TO line_ingest;",
    ].join("\n") + "\n";
  return {
    environment,
    profile,
    sql,
    operator: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
