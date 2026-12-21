import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { LineError } from "./core.js";
import { explain, protectGlobs } from "./evidence/check.js";
import { scan } from "./evidence/scan.js";
import { realPath, selectable, workingChanges, worktreeRoot } from "./evidence/worktree.js";
import { logStop } from "./evidence/log.js";
import { observedCommand, verifyCompletion } from "./evidence/completion-claims.js";

// Claude Code and Codex send these events as they are. Copilot stamps each event
// and adds its own name for the tool result and the stop reason.
const event = z.discriminatedUnion("hook_event_name", [
  z.object({
    hook_event_name: z.literal("PostToolUse"),
    cwd: z.string().min(1),
    tool_name: z.string().trim().min(1),
    tool_input: z.unknown().optional(),
    tool_result: z.unknown().optional(),
    tool_response: z.unknown().optional(),
    session_id: z.unknown().optional(),
    sessionId: z.unknown().optional(),
    timestamp: z.unknown().optional(),
  }),
  z.object({
    hook_event_name: z.literal("Stop"),
    session_id: z.unknown().optional(),
    sessionId: z.unknown().optional(),
    cwd: z.string().min(1),
    stop_hook_active: z.boolean().optional(),
    stop_reason: z.unknown().optional(),
    last_assistant_message: z.unknown().optional(),
    lastAssistantMessage: z.unknown().optional(),
    timestamp: z.unknown().optional(),
  }),
]);

// Copilot's own event names send camelCase fields and no event name. A tool
// result marks the event after a tool. A stop reason marks the end of a turn.
function named(input: unknown) {
  if (!input || typeof input !== "object") return input;
  if ("hook_event_name" in input)
    return input.hook_event_name === "PostToolUseFailure"
      ? { ...input, hook_event_name: "PostToolUse", tool_response: { is_error: true } }
      : input;
  const { toolName, toolArgs, toolResult, stopReason, ...rest } = input as Record<string, unknown>;
  const name = toolResult !== undefined ? "PostToolUse" : stopReason !== undefined ? "Stop" : undefined;
  return {
    ...rest,
    hook_event_name: name,
    tool_name: toolName,
    tool_input: toolArgs,
    tool_result: toolResult,
    stop_reason: stopReason,
  };
}

// Claude Code names the edited file and Copilot calls it `path`. Codex, and
// Copilot for apply_patch, send the patch, whose file headers name the paths.
// Copilot can deliver the arguments as JSON text. Arguments in any other form
// name no file, and the caller then compares every change.
function edited(input: unknown) {
  let args = input;
  if (typeof input === "string") {
    try {
      args = JSON.parse(input);
    } catch {
      args = input;
    }
  }
  const fields: Record<string, unknown> = args && typeof args === "object" ? { ...args } : { patch: args };
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const path = text(fields.file_path) || text(fields.path);
  if (path) return [path];
  const header = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
  // A shell command can quote a header line. Only a patch begins with the marker.
  return Object.values(fields)
    .map(text)
    .filter((value) => /^\s*\*\*\* Begin Patch/.test(value))
    .flatMap((value) => [...value.matchAll(header)].map((m) => m[1]!.trim()));
}

function protectedPaths(value: string | undefined) {
  if (value === undefined) return;
  try {
    return protectGlobs.parse(JSON.parse(value));
  } catch {
    throw new LineError("Invalid UNSLOP_PROTECT. Supply a JSON array of path globs.");
  }
}

const failure = (error: unknown) =>
  "Unslop could not check the changes. Verify the working tree, base and inputs. " +
  (error instanceof LineError ? error.code : "invalid input or unavailable files");

type Check = { name: string; program: string; args: string[] };
function run(root: string, step: Check): string | { interrupted: string } | undefined {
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
  const message = step.name + " failed. " + (error || "Run this check locally to inspect its output.");
  return result.error || result.status === null ? { interrupted: message } : message;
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

type Reply =
  | { decision: "block"; reason: string }
  | { systemMessage?: string }
  | { additionalContext: string }
  | { warning: string }
  | { hookSpecificOutput: { hookEventName: "PostToolUse"; additionalContext: string } };
export function handleHook(input: unknown, env = process.env, execute = run): Reply {
  const e = event.parse(named(input));
  const stopping = e.hook_event_name === "Stop";
  const observation = env.UNSLOP_OBSERVE_LOG;
  const session = [e.session_id, e.sessionId, env.UNSLOP_SESSION].find(
    (s): s is string => typeof s === "string" && !!s.trim(),
  );
  const claims = env.UNSLOP_CLAIMS_LOG;
  const command =
    claims && !stopping
      ? observedCommand(e.tool_name, e.tool_input, e.tool_response ?? e.tool_result, e.cwd)
      : undefined;
  const final =
    stopping && !e.stop_hook_active ? (e.last_assistant_message ?? e.lastAssistantMessage) : undefined;
  function inspectClaims({ root, base, changes }: ReturnType<typeof workingChanges>) {
    if (!claims) return [];
    // Never let an optional log failure change the result of a project scan.
    try {
      const run =
        command && realPath(resolve(e.cwd)) !== root ? { ...command, status: "limited" as const } : command;
      return verifyCompletion(claims, root, session, base, changes, run, final);
    } catch (error) {
      return [
        "[claims] Could not verify completion claims. " +
          (error instanceof LineError ? error.code : "Check the claims log."),
      ];
    }
  }
  // Observation is an explicit, silent alternative to enforcement. Leave
  // tool calls and recursive stops out of the interruption denominator.
  if (observation && !stopping) {
    if (!command) return {};
    try {
      const notes = inspectClaims(workingChanges(e.cwd, env.UNSLOP_BASE || "HEAD"));
      return notes.length ? { systemMessage: notes.join("\n") } : {};
    } catch {
      return { systemMessage: "[claims] Could not associate this check with the working tree." };
    }
  }
  function record(
    root: string | undefined,
    status: Parameters<typeof logStop>[3],
    checks: Parameters<typeof logStop>[4],
    rules: string[] = [],
  ) {
    try {
      logStop(observation!, root ?? worktreeRoot(e.cwd), session, status, checks, rules);
      return {};
    } catch (error) {
      return {
        systemMessage:
          "Unslop could not record this stop. " +
          (error instanceof LineError ? error.code : "Check the observation log."),
      };
    }
  }
  if (observation && stopping && e.stop_hook_active) return record(undefined, "guarded", "unavailable");
  const copilot = e.timestamp !== undefined && (stopping ? e.stop_reason : e.tool_result) !== undefined;
  const respond = (message: string, blocking: boolean): Reply => {
    if (!message) return {};
    // Copilot cannot block after an edit. It appends this context to the result.
    if (copilot && !stopping) return { additionalContext: message };
    if (blocking && !(stopping && e.stop_hook_active)) return { decision: "block", reason: message };
    // Copilot reads no message for the user. It shows stderr after exit code 2.
    if (copilot) return { warning: message };
    if (stopping) return { systemMessage: message };
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: message } };
  };
  // After a tool call, only a check of files that the call named may block. Any
  // other call gets every change, or a failed check, as context. A shell command
  // or a search would otherwise block for as long as any blocker exists.
  let mayBlock = stopping;
  try {
    // A search or a read carries a path too, often a directory, a link or a
    // file outside the checkout. Only a path that the scan accepts as a file,
    // present or deleted, names an edit.
    const named = stopping ? [] : edited(e.tool_input).map((path) => resolve(e.cwd, path));
    const file = stopping ? undefined : selectable(e.cwd, named);
    mayBlock ||= !!file?.length;
    const check = (file?: string[]) =>
      scan({
        repo: e.cwd,
        base: env.UNSLOP_BASE || "HEAD",
        file,
        protect: protectedPaths(env.UNSLOP_PROTECT),
        declarations: env.UNSLOP_DECLARATIONS,
        log: env.UNSLOP_LOG,
        task: env.UNSLOP_TASK,
      });
    let checked = check(file);
    let unchecked = "";
    // A patch can name a path that the scoped check refuses, such as a file
    // behind a link, next to one that it accepts. Nothing compared that edit,
    // so unless a named file already blocks, every change follows as context.
    // If that wider check fails, the findings for the named files stand.
    if (file?.length && file.length < named.length && !checked.report.blocking) {
      mayBlock = false;
      try {
        checked = check();
      } catch (error) {
        unchecked = failure(error);
      }
    }
    const { root, report, changes } = checked;
    const notes =
      !file?.length && (command || final) ? inspectClaims({ root, base: report.base, changes }) : [];
    const messages = [explain(report), unchecked, ...notes];
    const rules = report.findings
      .filter((f) => f.severity === "blocking" && !f.declared)
      .map((f) => f.kind);
    let blocked = mayBlock && report.blocking > 0;
    let incomplete = report.counts.incomplete;
    if (stopping && changes.length && env.UNSLOP_SKIP_PROJECT_CHECKS !== "1") {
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
          rules.push(
            step.name === "Vitest"
              ? "project-tests"
              : step.name === "tsc"
                ? "project-types"
                : "project-lint",
          );
          if (typeof failure !== "string") incomplete = true;
          messages.push(typeof failure === "string" ? failure : failure.interrupted);
          blocked = true;
        }
      }
    }
    if (observation)
      return record(
        root,
        incomplete ? "incomplete" : "completed",
        !changes.length ? "unchanged" : env.UNSLOP_SKIP_PROJECT_CHECKS === "1" ? "evidence" : "project",
        rules,
      );
    return respond(messages.filter(Boolean).join("\n"), blocked);
  } catch (error) {
    if (observation) return record(undefined, "incomplete", "unavailable");
    return respond(failure(error), mayBlock);
  }
}

if (import.meta.main) {
  try {
    const reply = handleHook(JSON.parse(readFileSync(0, "utf8")));
    if ("warning" in reply) {
      console.error(reply.warning);
      process.exitCode = 2;
    } else console.log(JSON.stringify(reply));
  } catch {
    console.error("Invalid hook input. Check the event and command configuration.");
    process.exitCode = 2;
  }
}
