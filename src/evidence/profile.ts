import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { digest, requireThat } from "../core.js";
import { git } from "../source.js";
import { protectGlobs } from "./check.js";

const schema = z.strictObject({
  version: z.literal(1),
  protect: protectGlobs,
  unprotect: protectGlobs.default([]),
});

export function effectiveProfile(protect: string[] = [], unprotect: string[] = []) {
  const patterns = [...new Set(protectGlobs.parse(protect))].sort();
  const exceptions = [...new Set(protectGlobs.parse(unprotect))].sort();
  const profileDigest = digest({
    version: 1,
    protect: patterns,
    ...(exceptions.length && { unprotect: exceptions }),
  });
  return { protect: patterns, unprotect: exceptions, profileDigest };
}

// Resolve both paths. A subdirectory, symlink or linked worktree must not let
// the audited project supply its own profile.
export function loadProfile(repo: string, file?: string, extra: string[] = [], unprotect: string[] = []) {
  if (file === undefined) return effectiveProfile(extra, unprotect);
  const run = (...args: string[]) =>
    git(resolve(repo), ["--no-lazy-fetch", "rev-parse", ...args])
      .toString()
      .trimEnd();
  const bare = run("--is-bare-repository") === "true";
  const roots = [run("--absolute-git-dir"), run("--path-format=absolute", "--git-common-dir")];
  if (!bare) roots.push(run("--show-toplevel"));
  const path = realpathSync.native(file);
  for (const root of roots) {
    const diff = relative(realpathSync.native(root), path);
    requireThat(
      isAbsolute(diff) || diff === ".." || diff.startsWith(".." + sep),
      "profile-must-be-outside-repository",
    );
  }
  const stat = statSync(path);
  requireThat(stat.isFile() && stat.size <= 1024 * 1024, "invalid-profile");
  const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")));
  requireThat(parsed.success, "invalid-profile");
  return effectiveProfile([...parsed.data.protect, ...extra], [...parsed.data.unprotect, ...unprotect]);
}
