import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { relayable } from "./broker.js";
import { verifiedAccess } from "./builder.js";
import { digest, filePath, requireThat, validTree, type Tree } from "./core.js";
import { bytesOf, git, temporary, textOf } from "./source.js";

export const sandboxImage = z
  .string()
  .regex(/^vcr\.vercel\.com\/[a-z0-9_-]+(?:\/[a-z0-9._-]+)+@sha256:[a-f0-9]{64}$/);
export type ExportedFile = { path: string; body: string };
export type SandboxRunner = { image: string; run(files: ExportedFile[]): Promise<Tree> };
const limit = 64 * 1024 * 1024;
const metadata =
  /^\.git\/(?:HEAD|index|refs\/heads\/main|line\/(?:assignment|symbols|edit)\.json|objects\/pack\/pack-[a-f0-9]{40}\.(?:idx|pack|rev))$/;
export function exportFiles(root: string) {
  const files: ExportedFile[] = [];
  let total = 0;
  function visit(dir: string) {
    for (const name of readdirSync(join(root, dir))) {
      const path = dir ? dir + "/" + name : name;
      const stat = lstatSync(join(root, path));
      requireThat(!stat.isSymbolicLink(), "link-not-allowed");
      if (stat.isDirectory()) {
        visit(path);
        continue;
      }
      // Never copy remotes, logs, dangling objects, hooks or host configuration.
      if (path.startsWith(".git/") && !metadata.test(path)) continue;
      requireThat(metadata.test(path) || relayable(path), "unsafe-export-path");
      total += stat.size;
      requireThat(
        stat.isFile() && stat.nlink === 1 && total <= limit && files.length < 40000,
        "sandbox-export-limit",
      );
      files.push({ path, body: readFileSync(join(root, path)).toString("base64") });
    }
  }
  visit("");
  for (const path of [".git/line/assignment.json", ".git/line/symbols.json", ".git/HEAD", ".git/index"])
    requireThat(
      files.some((f) => f.path === path),
      "incomplete-session",
    );
  requireThat(
    files.some((f) => f.path.endsWith(".pack") && metadata.test(f.path)),
    "missing-session-pack",
  );
  return files;
}

type Config = ReturnType<typeof sandboxOptions>;
export function sandboxOptions(image: string) {
  return {
    image: sandboxImage.parse(image),
    persistent: false,
    networkPolicy: "deny-all" as const,
    ports: [] as number[],
    credentials: {},
    env: {},
    mounts: {},
    timeout: 240000,
    resources: { vcpus: 2 },
  };
}
export function sandboxProfile(image: string, environment: string) {
  return digest({ version: 1, options: sandboxOptions(image), environment });
}
// No operator-supplied repository, credentials or real product bytes enter
// the first qualification VM. A reviewer checks this fixture independently.
export function sandboxCanary(): ExportedFile[] {
  const dir = temporary("canary");
  try {
    git(dir.path, ["init", "--quiet", "--initial-branch=main", "."]);
    const source = "export const canary = 11;\n";
    writeFileSync(join(dir.path, "allowed.ts"), source);
    git(dir.path, ["add", "--", "allowed.ts"]);
    return [
      { path: "allowed.ts", body: Buffer.from(source).toString("base64") },
      ...[".git/HEAD", ".git/index"].map((path) => ({
        path,
        body: readFileSync(join(dir.path, path)).toString("base64"),
      })),
      {
        path: ".git/line/assignment.json",
        body: Buffer.from(JSON.stringify({ change: "T11-sandbox", targets: ["allowed.ts"] })).toString(
          "base64",
        ),
      },
      { path: ".git/line/symbols.json", body: Buffer.from("[]").toString("base64") },
    ];
  } finally {
    dir.close();
  }
}

type Guest = {
  persistent: boolean;
  networkPolicy?: unknown;
  credentials?: unknown;
  mounts?: unknown;
  routes: unknown[];
  sourceSnapshotId?: string;
  writeFiles(files: { path: string; content: Buffer }[]): Promise<unknown>;
  runCommand(
    command: string,
    args: string[],
    options: { timeoutMs: number },
  ): Promise<{ exitCode: number; stdout(): Promise<string> }>;
  readFileToBuffer(file: { path: string }): Promise<Buffer | null>;
  delete(options: { deleteOrphanSnapshots: boolean }): Promise<unknown>;
};
async function create(config: Config): Promise<Guest> {
  const { Sandbox } = await import("@vercel/sandbox");
  return Sandbox.create(config);
}
export class VercelBuilder implements SandboxRunner {
  readonly image: string;
  constructor(
    image: string,
    private launch: (config: Config) => Promise<Guest> = create,
  ) {
    this.image = sandboxImage.parse(image);
  }
  async run(files: ExportedFile[]) {
    return this.execute(files, false);
  }
  async probe(files: ExportedFile[]) {
    return this.execute(files, true);
  }
  private async execute(files: ExportedFile[], probe: true): Promise<ReturnType<typeof verifiedAccess>>;
  private async execute(files: ExportedFile[], probe: false): Promise<Tree>;
  private async execute(files: ExportedFile[], probe: boolean) {
    const vm = await this.launch(sandboxOptions(this.image));
    try {
      requireThat(
        !vm.persistent &&
          vm.networkPolicy === "deny-all" &&
          !vm.routes.length &&
          !vm.sourceSnapshotId &&
          !Object.keys(vm.credentials ?? {}).length &&
          !Object.keys(vm.mounts ?? {}).length,
        "unsafe-sandbox",
      );
      let size = 0;
      const input = files.map(({ path, body }) => {
        requireThat(metadata.test(path) || relayable(path), "unsafe-export-path");
        const content = Buffer.from(body, "base64");
        size += content.length;
        requireThat(content.toString("base64") === body && size <= limit, "invalid-session-export");
        return { path: "/session/" + path, content };
      });
      for (let i = 0; i < input.length; i += 200) await vm.writeFiles(input.slice(i, i + 200));
      const execute = async (mode: "probe" | "run" | "output") => {
        const result = await vm.runCommand("/opt/line/isolated.sh", [mode], {
          timeoutMs: mode === "run" ? 150000 : 30000,
        });
        requireThat(result.exitCode === 0, "sandbox-" + mode + "-failed");
        return result;
      };
      const access = verifiedAccess(JSON.parse(await (await execute("probe")).stdout()));
      if (probe) return access;
      await execute("run");
      await execute("output");
      const data = await vm.readFileToBuffer({ path: "/var/lib/unslop-output.json" });
      requireThat(data && data.length <= 2 * limit, "sandbox-output-limit");
      const tree = validTree(z.record(filePath, z.string()).parse(JSON.parse(data.toString("utf8"))));
      let total = 0;
      for (const [path, value] of Object.entries(tree)) {
        const bytes = bytesOf(value);
        total += bytes.length;
        requireThat(
          relayable(path) && bytes.length <= 16777216 && textOf(bytes) === value && total <= limit,
          "invalid-sandbox-output",
        );
      }
      return tree;
    } finally {
      await vm.delete({ deleteOrphanSnapshots: true });
    }
  }
}
