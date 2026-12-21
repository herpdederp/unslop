import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { digest, requireThat, sha256 } from "../core.js";
import type { Report } from "../evidence/check.js";
import { requireExternal } from "../evidence/profile.js";

type Checks = Pick<Report, "counts" | "findings">;
type Signal = { kind: string; signal: string };
type Stored = { checks: Checks; revisits: Record<string, Signal[]> };
const limit = 32 * 1024 * 1024;

// Only derived evidence goes on disk. Git supplies the current file
// identities and content, so a partial clone still has to meet the same
// completeness checks, and later changes can close earlier findings.
export function auditCache(repo: string, directory: string) {
  requireThat(directory.trim(), "invalid-audit-cache");
  const target = resolve(directory);
  let ancestor = target;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
    const next = dirname(ancestor);
    requireThat(next !== ancestor, "invalid-audit-cache");
    ancestor = next;
  }
  const parent = realpathSync.native(ancestor);
  requireExternal(repo, parent, "cache-must-be-outside-repository");
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(target);
  if (root !== parent) requireExternal(repo, root, "cache-must-be-outside-repository");
  return function open(commit: string, namespace: string, inputs: unknown) {
    const key = digest([namespace, commit, inputs]);
    const path = join(root, "unslop-" + commit + "-" + key + ".json");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    let data: Stored | undefined;
    if (stat) {
      requireThat(stat.isFile() && stat.nlink === 1, "unsafe-audit-cache-entry");
      if (stat.size <= limit) {
        const text = readFileSync(path, "utf8");
        // A checksum detects accidental damage. As with a profile, the
        // directory itself must be controlled by the person running the audit.
        try {
          const parsed = JSON.parse(text) as { checksum: string; data: Stored };
          if (parsed.checksum === sha256(key + JSON.stringify(parsed.data))) data = parsed.data;
        } catch {
          // Treat damaged entries as cold and replace them on completion.
        }
      }
    }
    let dirty = !data;
    const revisits = data?.revisits ?? {};
    return {
      checks: data?.checks,
      revisit(
        path: string,
        before: string | undefined,
        after: string | undefined,
        compute: () => Signal[],
      ) {
        const id = digest([path, before, after]);
        if (Object.hasOwn(revisits, id)) return revisits[id]!;
        dirty = true;
        return (revisits[id] = compute());
      },
      save(checks: Checks) {
        if (!dirty) return;
        const data = { checks, revisits };
        const text = JSON.stringify({ checksum: sha256(key + JSON.stringify(data)), data });
        if (Buffer.byteLength(text) > limit) return;
        const tmp = join(root, ".unslop-" + randomUUID() + ".tmp");
        writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
        try {
          renameSync(tmp, path);
        } catch (error) {
          unlinkSync(tmp);
          throw error;
        }
      },
    };
  };
}

export type AuditCache = ReturnType<typeof auditCache>;
