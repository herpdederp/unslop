// Explicit opt-in only. No mounts, credentials, network or fallback execution.
// The only inputs accepted by prepare() are the exact reviewed payloads.
// A local Docker daemon and the specified image are required in advance.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { prepare } from "./prepare.mjs";
import { study } from "./verify.mjs";

const [file, opt, ...extra] = process.argv.slice(2);
assert(
  file && opt === "--docker" && !extra.length,
  "Use isolated.mjs repos.json --docker to run the recorded public code in local Docker",
);
const windows = process.platform === "win32";
const endpoint = windows ? "npipe:////./pipe/dockerDesktopLinuxEngine" : "unix:///var/run/docker.sock";
const guest = readFileSync(new URL("guest.cjs", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const docker = [
  "--host",
  endpoint,
  "run",
  "--rm",
  "--pull=never",
  "--network",
  "none",
  "--read-only",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--user",
  "65534:65534",
  "--pids-limit",
  "48",
  "--cpus=0.65",
  "--memory=512m",
  "--memory-swap=512m",
  "--ulimit",
  "nofile=128:128",
  "--log-driver=none",
  "-i",
  "sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df",
  "node",
  "--max-old-space-size=296",
  "--unhandled-rejections=strict",
  "-e",
  guest,
];
const batches = prepare(file);
for (const [i, { input, expected }] of batches.entries()) {
  const out = spawnSync("docker", docker, {
    input,
    windowsHide: true,
    timeout: 360000,
    maxBuffer: 65536,
    encoding: "utf8",
  });
  if (out.error) throw out.error;
  assert.equal(out.status, 0, "Container failed. Check the local engine and installed image.");
  const results = JSON.parse(out.stdout);
  assert(Array.isArray(results) && results.length === expected.length);
  assert(results.every((r) => typeof r === "string" && /^[?pmfe-]{4}$/.test(r)));
  assert.deepEqual(results, expected);
  console.log("Exact replay", study.batches[i].name, results.length);
}
