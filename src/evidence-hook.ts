import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { LineError } from "./core.js";
import { explain } from "./evidence/check.js";
import { scan } from "./evidence/scan.js";

const event = z.discriminatedUnion("hook_event_name", [
  z.object({
    hook_event_name: z.literal("PostToolUse"),
    cwd: z.string().min(1),
    tool_name: z.enum(["Edit", "Write", "MultiEdit"]),
    tool_input: z.object({ file_path: z.string().min(1) }),
  }),
  z.object({
    hook_event_name: z.literal("Stop"),
    cwd: z.string().min(1),
    stop_hook_active: z.boolean().optional(),
  }),
]);

type Check = { name: string; program: string; args: string[] };
function run(root: string, step: Check) {
  const result = spawnSync(step.program, step.args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 300_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, CI: "true" },
  });
  if (result.status === 0) return;
  const error = result.error?.message ?? (result.stderr + "\n" + result.stdout).trim().slice(-1800);
  return step.name + " failed. " + (error || "Run this check locally to inspect its output.");
}

// Run installed product tools only. The Windows shell receives a fixed command,
// never hook input, paths or revision text. Vitest receives a resolved Git ID.
function checks(root: string, base: string, full: boolean): Check[] {
  const local = (path: string) => join(root, "node_modules", path);
  const windows = process.platform === "win32";
  return [
    {
      name: "npm run lint",
      program: windows ? join(process.env.SystemRoot!, "System32/cmd.exe") : "npm",
      args: windows ? ["/d", "/s", "/c", "npm run lint"] : ["run", "lint"],
    },
    {
      name: "tsc",
      program: process.execPath,
      args: [local("typescript/bin/tsc"), "--noEmit", "--incremental", "false"],
    },
    {
      name: "Vitest",
      program: process.execPath,
      args: [local("vitest/vitest.mjs"), "run", ...(full ? [] : ["--changed", base])],
    },
  ];
}

export function handleHook(input: unknown, env = process.env, execute = run) {
  const e = event.parse(input);
  const stopping = e.hook_event_name === "Stop";
  const respond = (message: string, blocking: boolean) => {
    if (!message) return {};
    if (blocking && !(stopping && e.stop_hook_active)) return { decision: "block", reason: message };
    if (stopping) return { systemMessage: message };
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: message } };
  };
  try {
    const { root, report, changes } = scan({
      repo: e.cwd,
      base: env.UNSLOP_BASE || "HEAD",
      file: stopping ? undefined : [resolve(e.cwd, e.tool_input.file_path)],
      declarations: env.UNSLOP_DECLARATIONS,
      log: env.UNSLOP_LOG,
      task: env.UNSLOP_TASK,
    });
    const messages = [explain(report)];
    let blocked = report.blocking > 0;
    if (stopping && changes.length) {
      const full = changes.some(
        (c) =>
          c.after === undefined ||
          /(^|\/)(?:package(?:-lock)?\.json|vitest\.config\..+|vite\.config\..+|tsconfig.*\.json)$/.test(
            c.path,
          ),
      );
      for (const step of checks(root, report.base, full)) {
        const failure = execute(root, step);
        if (failure) {
          messages.push(failure);
          blocked = true;
        }
      }
    }
    return respond(messages.filter(Boolean).join("\n"), blocked);
  } catch (error) {
    const code = error instanceof LineError ? error.code : "invalid input or unavailable files";
    return respond(
      "Unslop could not check the changes. Verify the working tree, base and inputs. " + code,
      true,
    );
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(handleHook(JSON.parse(readFileSync(0, "utf8")))));
  } catch {
    console.error("Invalid hook input. Check the event and command configuration.");
    process.exitCode = 2;
  }
}
