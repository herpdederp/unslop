import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const root = resolve(import.meta.dirname, "..");
export function npm(cwd, args) {
  const cli =
    process.env.npm_execpath ??
    (process.platform === "win32"
      ? join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")
      : undefined);
  return promisify(execFile)(cli ? process.execPath : "npm", cli ? [cli, ...args] : args, { cwd });
}

// Ask npm to use its configured registry and credentials. Never echo the
// registry, raw errors, request URLs, or configuration into a shared log.
export async function checkPackage(name, registry) {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const prefix = "node_modules/" + name;
  const versions = new Map();
  for (const [path, pkg] of Object.entries(lock.packages))
    if (path === prefix || path.endsWith("/" + prefix)) versions.set(pkg.version, pkg.integrity);
  if (!versions.size) throw new Error("Package is absent from the root lock");
  mkdirSync(join(root, ".work"), { recursive: true });
  const scratch = mkdtempSync(join(root, ".work/registry-"));
  const results = [];
  try {
    writeFileSync(join(scratch, "package.json"), '{"private":true}');
    for (const [version, integrity] of versions) {
      const spec = name + "@" + version;
      try {
        const { stdout } = await npm(scratch, [
          "pack",
          spec,
          "--prefix",
          ".",
          "--ignore-scripts",
          "--cache",
          ".cold-cache",
          "--fetch-retries=0",
          "--json",
          ...(registry ? ["--registry", registry] : []),
        ]);
        const [{ filename }] = JSON.parse(stdout);
        const data = readFileSync(join(scratch, filename));
        const actual = "sha512-" + createHash("sha512").update(data).digest("base64");
        results.push({ spec, status: integrity === actual ? "verified" : "integrity mismatch" });
      } catch (error) {
        const code = error.stderr?.match(
          /\b(E404|ETARGET|E401|E403|ENEEDAUTH|EINTEGRITY|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED)\b/,
        )?.[1];
        results.push({ spec, status: code ?? "npm check failed" });
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
  return results;
}

if (import.meta.main) {
  const results = await checkPackage(process.argv[2] ?? "caniuse-lite");
  for (const { spec, status } of results) {
    console.log(spec, status);
    if (status !== "verified") process.exitCode = 1;
  }
}
