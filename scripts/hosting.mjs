// One-time bootstrap. Provider authentication stays in the operator's CLIs.
// No Vercel token, Supabase owner password or GitHub credential is needed here.
import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { canonical, digest, LineError, requireThat, signed } from "../dist/src/core.js";
import { prepareHost, targetSchema, verifyLink } from "../dist/src/hosting.js";
import { Database } from "../dist/src/records/store.js";
import { cloudSettings } from "../dist/src/service/runtime.js";
import { audienceApproval, stageAudience } from "../dist/src/service/measurement.js";
import { signCommand } from "../dist/src/service/operations.js";

const {
  positionals: [action],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    directory: { type: "string" },
    target: { type: "string" },
    scope: { type: "string" },
    cli: { type: "string" },
    url: { type: "string" },
  },
});
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (dir, name, data) => writeFileSync(join(dir, name), data, { flag: "wx", mode: 0o600 });
function api(path, scope) {
  requireThat(
    values.cli && isAbsolute(values.cli) && basename(values.cli) === "vc.js",
    "supply-vercel-cli-entry",
  );
  const result = spawnSync(process.execPath, [values.cli, "api", path, "--scope", scope, "--raw"], {
    encoding: "utf8",
    timeout: 45000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  requireThat(result.status === 0, "vercel-inspection-failed");
  return JSON.parse(result.stdout);
}
function outside(path) {
  const rel = relative(realpathSync("."), path);
  requireThat(
    isAbsolute(rel) || rel.startsWith(".." + sep),
    "choose-a-private-directory-outside-the-checkout",
  );
}
function privateDirectory(path) {
  const dir = join(realpathSync(dirname(path)), basename(path));
  outside(dir);
  mkdirSync(dir, { mode: 0o700 });
  if (process.platform === "win32") {
    const current = spawnSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      windowsHide: true,
    });
    const sid = /S-1-[0-9-]+/.exec(current.stdout)?.[0];
    requireThat(current.status === 0 && sid, "cannot-identify-private-user");
    const result = spawnSync("icacls.exe", [dir, "/inheritance:r", "/grant:r", "*" + sid + ":(OI)(CI)F"], {
      windowsHide: true,
    });
    requireThat(result.status === 0, "cannot-protect-directory");
  }
  return dir;
}
function setVariable(target, operation, name, value) {
  const config = ["LINE_MODE", "PORT", "LINE_APPROVED_DIGEST"].includes(name);
  const result = spawnSync(
    process.execPath,
    [
      values.cli,
      "env",
      operation,
      name,
      "--environment",
      "production",
      "--yes",
      "--scope",
      target.scope,
      "--project",
      target.project,
      "--type",
      config ? "config" : "secret",
    ],
    { input: String(value), timeout: 60000, windowsHide: true },
  );
  requireThat(result.status === 0, "could-not-" + operation + "-" + name);
}
function requirePrivate(path) {
  outside(realpathSync(path));
  const info = lstatSync(path);
  requireThat(
    info.isDirectory() &&
      !info.isSymbolicLink() &&
      (process.platform === "win32" || (info.mode & 0o077) === 0),
    "private-directory-required",
  );
}
async function main() {
  requireThat(values.directory && values.scope, "supply-directory-and-scope");
  const path = resolve(values.directory);
  const target = targetSchema.parse(json(action === "prepare" ? values.target : join(path, "target.json")));
  requireThat(target.scope === values.scope, "wrong-vercel-scope");
  verifyLink(target, json(".vercel/project.json"));
  const project = api("/v9/projects/" + target.project, target.scope);
  requireThat(
    project.name === "unslop" && project.id === target.project && project.accountId === target.team,
    "wrong-vercel-project",
  );
  if (action === "prepare") {
    const dir = privateDirectory(path);
    const data = prepareHost(target);
    write(dir, "target.json", canonical(target));
    write(dir, "operator.pem", data.operator);
    write(dir, "profile.json", canonical(data.profile));
    write(dir, "roles.sql", data.sql);
    write(dir, "production.json", canonical(data.environment));
    write(dir, "report.json", canonical({ action: "report" }));
    return {
      scope: target.scope,
      project: target.project,
      ref: target.database,
      profile: digest(data.profile),
    };
  }
  requirePrivate(path);
  const data = json(join(path, "production.json"));
  const env = cloudSettings(data);
  requireThat(
    "profile" in env &&
      env.profile.maintainer === target.maintainer &&
      env.profile.product?.id === target.product?.id &&
      digest(env.profile) === digest(json(join(path, "profile.json"))) &&
      new URL(env.LINE_CONTROLLER_DATABASE).username === "line_controller." + target.database &&
      new URL(env.LINE_CONTROLLER_DATABASE).hostname === target.pooler,
    "incorrect-host-profile",
  );
  if (action === "check" || action === "env") {
    const db = new Database(env.LINE_CONTROLLER_DATABASE, env.LINE_INGEST_DATABASE, true);
    try {
      await db.checkRoles();
    } finally {
      await db.end();
    }
    if (action === "check") return { database: target.database, roles: "verified" };
    const existing = new Set(
      (project.env ?? []).filter((e) => e.target?.includes("production")).map((e) => e.key),
    );
    for (const name of [
      "LINE_MODE",
      "PORT",
      "LINE_APPROVED_DIGEST",
      "LINE_MEASUREMENT_JSON",
      "LINE_CONTROLLER_DATABASE",
      "LINE_INGEST_DATABASE",
      "LINE_WEBHOOK_SECRET",
      "CRON_SECRET",
    ]) {
      if (existing.has(name)) {
        console.log("Kept existing " + name);
        continue;
      }
      setVariable(target, "add", name, data[name]);
      console.log("Added " + name);
    }
    return { scope: target.scope, project: target.project, redeploy: true };
  }
  requireThat(
    (action === "smoke" || action === "correct-audience") && values.url,
    "choose-prepare-check-env-correct-audience-or-smoke",
  );
  const url = new URL(values.url);
  requireThat(
    url.origin === values.url && url.protocol === "https:" && url.hostname.endsWith(".vercel.app"),
    "supply-verified-vercel-production-origin",
  );
  const deployment = api("/v13/deployments/" + url.hostname, target.scope);
  requireThat(
    deployment.id &&
      deployment.id === project.targets?.production?.id &&
      deployment.target === "production" &&
      deployment.readyState === "READY" &&
      (deployment.url === url.hostname || deployment.alias?.includes(url.hostname)),
    "wrong-production-deployment",
  );
  const request = async (route, options, status) => {
    const result = await fetch(new URL(route, url), {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(45000),
    });
    requireThat(result.status === status, "unexpected-http-" + result.status);
    return result.json();
  };
  const health = await request("/health", {}, 200);
  requireThat(
    health.status === "up" && health.mode === "measure" && health.enrolled === false,
    "unexpected-live-profile",
  );
  await request("/internal/reconcile", {}, 401);
  await request(
    "/v1/github",
    {
      method: "POST",
      body: "{}",
      headers: {
        "x-hub-signature-256": "invalid",
        "x-github-delivery": "negative",
        "x-github-event": "ping",
      },
    },
    401,
  );
  const command = signCommand(
    target.maintainer,
    env.LINE_APPROVED_DIGEST,
    { action: "report" },
    readFileSync(join(path, "operator.pem"), "utf8"),
  );
  const { signature, ...message } = command;
  requireThat(signed(env.profile.publicKey, message, signature), "operator-key-mismatch");
  const options = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: canonical(command),
  };
  const report = await request("/v1/commands", options, 200);
  requireThat(
    report.policy === env.LINE_APPROVED_DIGEST && report.enrolled === false && report.phase === 0,
    "wrong-deployment",
  );
  await request("/v1/commands", options, 409);
  await request("/internal/reconcile", { headers: { authorization: "Bearer " + env.CRON_SECRET } }, 200);
  if (action === "correct-audience") {
    requireThat(
      report.pilot.started === undefined &&
        !report.preflight.length &&
        env.profile.observers &&
        digest(env.profile.observers) === digest(target.observers) &&
        deployment.alias?.includes(url.hostname),
      "audience-locked",
    );
    const names = ["LINE_MEASUREMENT_JSON", "LINE_APPROVED_DIGEST"];
    for (const name of names) {
      const matches = project.env?.filter((e) => e.key === name && e.target?.includes("production"));
      requireThat(
        matches?.length === 1 && matches[0].target.length === 1 && !matches[0].gitBranch,
        "production-only-required",
      );
    }
    const observers = { ...env.profile.observers, audience: url.origin + "/v1/observers" };
    const next = { ...env.profile, observers };
    const proof = audienceApproval(env.profile, next);
    const operator = readFileSync(join(path, "operator.pem"), "utf8");
    const signature = sign(null, Buffer.from(canonical(proof)), operator).toString("base64");
    const updated = { ...data, LINE_MEASUREMENT_JSON: canonical(next), LINE_APPROVED_DIGEST: proof.next };
    cloudSettings(updated);
    const db = new Database(env.LINE_CONTROLLER_DATABASE, env.LINE_INGEST_DATABASE, true);
    try {
      await db.checkRoles();
      await stageAudience(db, next, signature);
    } finally {
      await db.end();
    }
    // Keep the original material intact until the replacement deployment is verified.
    const dir = join(path, "service-audience");
    if (!existsSync(dir)) privateDirectory(dir);
    requirePrivate(dir);
    for (const [name, content] of Object.entries({
      "operator.pem": operator,
      "profile.json": canonical(next),
      "target.json": canonical({ ...target, observers }),
      "production.json": canonical(updated),
      "report.json": canonical({ action: "report" }),
    })) {
      const file = join(dir, name);
      if (existsSync(file))
        requireThat(
          lstatSync(file).isFile() && readFileSync(file, "utf8") === content,
          "different-existing-setup",
        );
      else write(dir, name, content);
    }
    for (const name of names) setVariable(target, "update", name, updated[name]);
    return {
      scope: target.scope,
      project: target.project,
      profile: proof.next,
      audience: observers.audience,
      redeploy: true,
    };
  }
  return {
    health,
    policy: report.policy,
    started: report.pilot.started ?? null,
    observations: report.baseline.changes,
    signals: report.signals.length,
    preflight: report.preflight.map(({ role, run, revision }) => ({ role, run, revision })),
    rejectedWebhook: 401,
    protectedCron: 401,
    rejectedReplay: 409,
    reconcile: 200,
  };
}
main()
  .then((result) => console.log(JSON.stringify(result)))
  .catch((error) => {
    console.error(
      error instanceof LineError
        ? error.code
        : error instanceof z.ZodError
          ? "Check configuration fields " + error.issues.map((issue) => issue.path.join(".")).join(", ")
          : "Bootstrap stopped. Check the project link, private directory, network, database and provider access.",
    );
    process.exitCode = 1;
  });
