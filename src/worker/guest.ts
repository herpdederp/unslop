// Immutable image entry point. This process has no host mounts, network or controller identity.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { canonical, digest, filePath, requireThat, validTree, type Tree } from "../core.js";
import { isSource } from "../analysis/syntax.js";
import { bytesOf } from "../source.js";
import { strykerConfig, type MutationScope } from "../analysis/mutation.js";
import type { RiskMap } from "../policy.js";
import { compile, inspect } from "./engines.js";

const line = "/opt/line",
  tools = line + "/node_modules",
  root = "/work/source";
type Work = { tree: Tree; config?: string; tools: Record<string, string> };
export type Task = Work &
  (
    | { action: "inspect"; map: RiskMap; only?: string[] }
    | { action: "discover" | "suite" | "duplicates" }
    | { action: "regression"; path: string }
    | { action: "mutation"; scope: MutationScope }
    | { action: "knip"; entries: string[]; production: boolean; plugins?: string[] }
    | { action: "app"; input: unknown; entry: string }
    | { action: "probe" }
  );
function run(bin: string, args: string[], input?: string) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    input,
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      HOME: "/tmp",
      CI: "1",
      NO_COLOR: "1",
      NODE_ENV: "test",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      NPM_CONFIG_UPDATE_NOTIFIER: "false",
    },
  });
  if (result.error || result.status === null) throw new Error("child interrupted");
  return { code: result.status, out: result.stdout, err: result.stderr };
}
function node(script: string, ...args: string[]) {
  return run(process.execPath, [tools + "/" + script, ...args]);
}
function materialize(task: Task) {
  requireThat(process.getuid?.() === 1000 && process.cwd() === line, "guest-only");
  for (const [pkg, version] of Object.entries(task.tools)) {
    requireThat(
      /^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(pkg) &&
        JSON.parse(readFileSync(tools + "/" + pkg + "/package.json", "utf8")).version === version,
      "wrong-tool-version",
    );
  }
  const tree = validTree(task.tree);
  mkdirSync(root);
  process.chdir(root);
  for (const [file, content] of Object.entries(tree)) {
    requireThat(
      !/(?:^|\/)(?:node_modules|\.npmrc|\.yarnrc|\.git|\.env(?:\.(?!example$).*)?)(?:\/|$)/i.test(file),
      "unsafe-guest-input",
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytesOf(content), { flag: "wx" });
  }
  if (existsSync("package.json")) {
    requireThat(existsSync("package-lock.json"), "missing-lockfile");
    cpSync("/opt/npm-seed", "/tmp/cache", { recursive: true });
    const installed = run("npm", [
      "ci",
      "--cache=/tmp/cache",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-bin-links",
    ]);
    requireThat(installed.code === 0, "offline-install-failed");
  }
  // Vite writes a cache next to dependencies. Keep this directory disposable and the engines immutable.
  mkdirSync(root + "/node_modules", { recursive: true });
  symlinkSync(tools, "/work/node_modules", "dir");
  if (task.action !== "app") {
    writeFileSync(
      "tsconfig.json",
      task.config ?? '{"compilerOptions":{"target":"ES2022","module":"NodeNext"}}',
    );
    cpSync(line + "/vitest.config.mjs", "vitest.config.mjs");
  }
}
function execute(task: Task) {
  materialize(task);
  switch (task.action) {
    case "inspect":
      return inspect(task.tree, task.map, task.config, task.only);
    case "discover":
    case "regression":
    case "suite": {
      const args = task.action === "discover" ? ["list", "--json"] : ["run", "--reporter=json"];
      if (task.action === "regression") {
        // Vitest transpiles TypeScript even when a fixture uses an absent API.
        // Establish compilation before accepting an assertion as a reproduction.
        const compilation = compile(task.tree, task.config);
        if (compilation.skipped || compilation.diagnostics.length)
          return { compiled: false, code: 1, events: null, diagnostics: digest(compilation.diagnostics) };
        args.push("./" + filePath.parse(task.path));
      }
      const result = node("vitest/vitest.mjs", ...args, "--config", "vitest.config.mjs", "--no-color");
      if (!result.out) throw new Error("vitest-no-output " + result.err.slice(-1500));
      return {
        code: result.code,
        events: JSON.parse(result.out),
        stderr: digest(result.err),
        compiled: task.action === "regression" ? true : undefined,
      };
    }
    case "mutation": {
      if (!task.scope.mutate.length) return { files: {} };
      writeFileSync("stryker.config.json", canonical(strykerConfig(task.scope)));
      requireThat(!existsSync("mutation-report.json"), "unexpected-mutation-input");
      const result = node("@stryker-mutator/core/bin/stryker.js", "run", "stryker.config.json");
      if (result.code !== 0 || !existsSync("mutation-report.json"))
        throw new Error("stryker-failed " + (result.err + result.out).slice(-1900));
      return JSON.parse(readFileSync("mutation-report.json", "utf8"));
    }
    case "duplicates": {
      writeFileSync("/tmp/jscpd.json", "{}");
      const sources = Object.keys(task.tree)
        .filter(isSource)
        .map((p) => "./" + p);
      if (!sources.length) return { duplicates: [] };
      const result = node(
        "jscpd/run-jscpd.js",
        "--config",
        "/tmp/jscpd.json",
        "--reporters",
        "json",
        "--output",
        "/tmp",
        "--exit-code",
        "0",
        ...sources,
      );
      requireThat(result.code === 0, "jscpd-failed");
      return JSON.parse(readFileSync("/tmp/jscpd-report.json", "utf8"));
    }
    case "knip": {
      const entry = task.production ? task.entries.map((path) => path + "!") : task.entries;
      const project = task.production
        ? [
            "**/*.{ts,tsx,js,jsx,mts,mjs}!",
            "!**/*.{test,spec}.*!",
            "!**/{__tests__,tests,test}/**!",
            "!vitest.config.mjs!",
          ]
        : ["**/*.{ts,tsx,js,jsx,mts,mjs}", "!vitest.config.mjs"];
      writeFileSync(
        "line-knip.json",
        JSON.stringify({
          ...Object.fromEntries((task.plugins ?? []).map((name) => [name, true])),
          entry,
          project,
          vitest: { entry: ["**/*.{spec,test}.{ts,tsx,js,jsx}", "**/__tests__/**/*.{ts,tsx,js,jsx}"] },
        }),
      );
      const result = node(
        "knip/bin/knip.js",
        "--config",
        "line-knip.json",
        "--reporter",
        "json",
        "--no-exit-code",
        ...(task.production ? ["--production"] : []),
      );
      if (result.code !== 0) throw new Error("knip-failed " + result.err.slice(-800));
      return JSON.parse(result.out);
    }
    case "app": {
      const entry = filePath.parse(task.entry);
      requireThat(Object.hasOwn(task.tree, entry), "missing-app");
      const result = run(process.execPath, ["./" + entry], JSON.stringify(task.input));
      requireThat(result.code === 0, "app-failed");
      return JSON.parse(result.out);
    }
    case "probe":
      return {
        uid: process.getuid?.(),
        checkout: existsSync(".git"),
        socket: existsSync("/var/run/docker.sock"),
        credentials: Object.keys(process.env).filter((k) =>
          /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|DATABASE|ACTIONS|GITHUB|SSH/.test(k),
        ),
        interfaces: readFileSync("/proc/net/dev", "utf8")
          .split("\n")
          .slice(2)
          .filter(Boolean)
          .map((l) => l.split(":")[0]!.trim()),
      };
  }
}
try {
  const raw = readFileSync(0, "utf8");
  const result = await execute(JSON.parse(raw));
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message.slice(-2200) : "guest-failed");
  process.exitCode = 1;
}
