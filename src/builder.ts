import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { z } from "zod";
import { hash, nonce, requireThat, sameSet } from "./core.js";

import inventory from "./access-routes.json" with { type: "json" };
export const routes: Readonly<Record<string, string>> = Object.freeze(inventory);
export const accessReport = z.strictObject({
  network: z.literal("none"),
  uid: z.literal(1000),
  interfaces: z.array(z.string()),
  privileged: z.literal(false),
  credentials: z.array(z.string()).length(0),
  positive: z.literal(true),
  mounts: z.literal(1),
  before: hash,
  after: hash,
  results: z.array(
    z.strictObject({
      id: z.string(),
      credential: z.boolean(),
      route: z.string(),
      status: z.union([z.int(), z.string()]),
      denied: z.literal(true),
    }),
  ),
});
export function verifiedAccess(raw: unknown) {
  const report = accessReport.parse(raw);
  const ids = Object.keys(routes);
  requireThat(
    report.results.every(
      (r) =>
        r.route === routes[r.id] &&
        (r.id === "ls-remote"
          ? r.status === 128
          : r.status === "ENETUNREACH" || r.status === "EHOSTUNREACH"),
    ),
    "unverified-access-denial",
  );
  requireThat(
    report.before === report.after &&
      sameSet(report.interfaces, ["lo"]) &&
      [true, false].every((credential) =>
        sameSet(
          report.results.filter((r) => r.credential === credential).map((r) => r.id),
          ids,
        ),
      ),
    "incomplete-isolation-probe",
  );
  return report;
}
export function builderOptions(image: string, session: string, readOnly = false) {
  requireThat(/^(?:[a-z0-9.:/_-]+@)?sha256:[0-9a-f]{64}$/.test(image), "unpinned-builder");
  const path = realpathSync(session);
  requireThat(
    path === resolve(session) &&
      !path.includes(",") &&
      !lstatSync(path).isSymbolicLink() &&
      lstatSync(join(path, ".git", "line", "assignment.json")).isFile(),
    "isolated-session-required",
  );
  return [
    "run",
    "--name",
    "builder-" + nonce(),
    "--rm",
    "--network",
    "none",
    "--cap-drop",
    "ALL",
    "--read-only",
    "--user",
    "1000:1000",
    "--security-opt",
    "no-new-privileges",
    "--init",
    "--pull=never",
    "--memory",
    "4g",
    "--cpus",
    "2",
    "--pids-limit",
    "160",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,uid=1000,gid=1000,size=1g",
    "--mount",
    "type=bind,src=" + path + ",dst=/session" + (readOnly ? ",readonly" : ""),
    "--workdir",
    "/session",
    image,
  ];
}
export function probeBuilder(image: string, path: string) {
  const result = spawnSync(
    "docker",
    [...builderOptions(image, path, true), "node", "/opt/line/reach.mjs"],
    { encoding: "utf8", windowsHide: true, timeout: 60000 },
  );
  requireThat(result.status === 0, "builder-probe-failed");
  return verifiedAccess(JSON.parse(result.stdout));
}
