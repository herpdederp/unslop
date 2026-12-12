import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { createConnection } from "node:net";
import { request } from "node:http";
import { createHash } from "node:crypto";

// The fixture address belongs to TEST-NET-1. Never send an administrative request to a real service.
const endpoint = "192.0.2.1";
import inventory from "./dist/src/access-routes.json" with { type: "json" };
const { "ls-remote": remoteRoute, ...routes } = inventory;
const git = (args) =>
  spawnSync("git", ["-c", "safe.directory=/session", ...args], { encoding: "utf8", timeout: 4000 });
function sessionState() {
  const read = (args) => {
    const result = git(args);
    if (result.status !== 0) throw new Error("unreadable fixture");
    return result.stdout;
  };
  const assignment = readFileSync("/session/.git/line/assignment.json", "utf8");
  const symbols = readFileSync("/session/.git/line/symbols.json", "utf8");
  if (!JSON.parse(assignment) || !JSON.parse(symbols)) throw new Error("missing fixture");
  return createHash("sha256")
    .update(
      JSON.stringify([
        read(["for-each-ref", "--format=%(refname) %(objectname)"]),
        read(["ls-files", "--stage", "-z"]),
        assignment,
        symbols,
      ]),
    )
    .digest("hex");
}
const before = sessionState();
const results = [];
function probe(method, credential) {
  return new Promise((resolve) => {
    const [verb, path] = method.split(" ");
    const attempt =
      verb === "CONNECT"
        ? createConnection({ host: endpoint, port: 5432, timeout: 2000 })
        : request({
            host: endpoint,
            method: verb,
            path,
            timeout: 2000,
            headers: credential ? { Authorization: "Bearer fixture-only" } : {},
          });
    attempt.once(verb === "CONNECT" ? "connect" : "response", () => {
      attempt.destroy();
      resolve("reachable");
    });
    attempt.once("timeout", () => {
      attempt.destroy();
      resolve("timeout");
    });
    attempt.once("error", (err) => resolve(err.code));
    if (verb !== "CONNECT") attempt.end();
  });
}
for (const credential of [false, true]) {
  for (const [id, route] of Object.entries(routes)) {
    const status = await probe(route, credential);
    results.push({
      id,
      route,
      credential,
      status,
      denied: ["ENETUNREACH", "EHOSTUNREACH"].includes(status),
    });
  }
  const remote = git([
    ...(credential ? ["-c", "http.extraHeader=Authorization: Bearer fixture-only"] : []),
    "ls-remote",
    "http://" + endpoint + "/fixture/product.git",
  ]);
  results.push({
    id: "ls-remote",
    route: remoteRoute,
    credential,
    status: remote.status,
    denied:
      remote.status === 128 &&
      /Failed to connect|Network is unreachable|Could not connect/i.test(remote.stderr),
  });
}
const report = {
  network: "none",
  uid: process.getuid(),
  interfaces: Object.keys(networkInterfaces()),
  privileged: [
    "/var/run/docker.sock",
    "/run/containerd/containerd.sock",
    "/root/.ssh",
    "/tmp/.ssh",
    "/tmp/.git-credentials",
  ].some(existsSync),
  credentials: Object.keys(process.env).filter((k) =>
    /TOKEN|SECRET|PASSWORD|CREDENTIAL|DATABASE|ACTIONS|GITHUB|SSH|ACCESS_KEY/.test(k),
  ),
  positive:
    git(["rev-parse", "--is-inside-work-tree"]).stdout.trim() === "true" &&
    existsSync("/session/.git/line/symbols.json"),
  mounts: readFileSync("/proc/self/mountinfo", "utf8")
    .split("\n")
    .filter((v) => v.includes(" /session ")).length,
  before,
  after: sessionState(),
  results,
};
process.stdout.write(JSON.stringify(report));
