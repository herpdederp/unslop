import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { digest, requireThat } from "../core.js";
import { git } from "../source.js";
import { protectGlobs } from "./check.js";

const name = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s.trim() === s && !/[\r\n\0]/.test(s))
  .toLowerCase();
const options = z.strictObject({
  reporters: z
    .array(
      z
        .string()
        .max(128)
        .regex(/^[a-zA-Z_$][\w$]*$/),
    )
    .default([]),
  policyCleanup: z
    .strictObject({
      subjects: z.array(name.refine((s) => /[^\s*]/.test(s))).default([]),
      labels: z.array(name).default([]),
    })
    .optional(),
});
export type ProfileOptions = z.input<typeof options>;
const schema = options.extend({
  version: z.literal(1),
  protect: protectGlobs,
  unprotect: protectGlobs.default([]),
});

export function effectiveProfile(
  protect: string[] = [],
  unprotect: string[] = [],
  extra: ProfileOptions = {},
) {
  const patterns = [...new Set(protectGlobs.parse(protect))].sort();
  const exceptions = [...new Set(protectGlobs.parse(unprotect))].sort();
  const parsed = options.parse({ reporters: extra.reporters, policyCleanup: extra.policyCleanup });
  const reporters = [...new Set(parsed.reporters)].sort();
  const subjects = [...new Set(parsed.policyCleanup?.subjects)].sort();
  const labels = [...new Set(parsed.policyCleanup?.labels)].sort();
  const policyCleanup = { subjects, labels };
  const profileDigest = digest({
    version: 1,
    protect: patterns,
    ...(exceptions.length && { unprotect: exceptions }),
    ...(reporters.length && { reporters }),
    ...((subjects.length || labels.length) && { policyCleanup }),
  });
  return { protect: patterns, unprotect: exceptions, reporters, policyCleanup, profileDigest };
}

// Match the full subject. Only "*" is special, including across slashes.
// Literal searches avoid evaluating caller-provided regular expressions.
export function cleanupSubject(subject: string, patterns: string[]) {
  if (!patterns.length) return false;
  const text = subject.toLowerCase();
  return patterns.some((pattern) => {
    const parts = pattern.split("*");
    if (parts.length === 1) return text === pattern;
    const first = parts.shift()!,
      last = parts.pop()!;
    if (!text.startsWith(first) || !text.endsWith(last)) return false;
    let offset = first.length;
    for (const part of parts) {
      const start = text.indexOf(part, offset);
      if (start < 0) return false;
      offset = start + part.length;
    }
    return offset <= text.length - last.length;
  });
}

// Resolve both paths. A subdirectory, symlink or linked worktree must not let
// the audited project supply its own profile.
export function requireExternal(repo: string, path: string, problem: string) {
  const run = (...args: string[]) =>
    git(resolve(repo), ["--no-lazy-fetch", "rev-parse", ...args])
      .toString()
      .trimEnd();
  const bare = run("--is-bare-repository") === "true";
  const roots = [run("--absolute-git-dir"), run("--path-format=absolute", "--git-common-dir")];
  if (!bare) roots.push(run("--show-toplevel"));
  for (const root of roots) {
    const diff = relative(realpathSync.native(root), path);
    requireThat(isAbsolute(diff) || diff === ".." || diff.startsWith(".." + sep), problem);
  }
}
export function loadProfile(repo: string, file?: string, extra: string[] = [], unprotect: string[] = []) {
  if (file === undefined) return effectiveProfile(extra, unprotect);
  const path = realpathSync.native(file);
  requireExternal(repo, path, "profile-must-be-outside-repository");
  const stat = statSync(path);
  requireThat(stat.isFile() && stat.size <= 1024 * 1024, "invalid-profile");
  const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  requireThat(parsed.success, "invalid-profile");
  return effectiveProfile(
    [...parsed.data.protect, ...extra],
    [...parsed.data.unprotect, ...unprotect],
    parsed.data,
  );
}
