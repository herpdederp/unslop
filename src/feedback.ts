import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { evidenceBatch } from "./analysis/evidence.js";
import { treeTests } from "./analysis/test-support.js";
import { filePath, gitSha, paths, requireThat, validTree, type Tree } from "./core.js";
import { editRules, type RiskMap } from "./policy.js";
import { git, readTree, textOf } from "./source.js";
import { inspect } from "./worker/engines.js";
import { ratchet } from "./worker/findings.js";

export const editProfile = z.strictObject({ tree: gitSha, rules: editRules });
function workingTree(root: string) {
  const files = git(root, [
    "-c",
    "safe.directory=" + root,
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ])
    .toString()
    .split("\0")
    .filter(Boolean);
  return validTree(
    Object.fromEntries(
      files
        .filter((path) => existsSync(join(root, path)))
        .map((path) => {
          const target = join(root, filePath.parse(path));
          requireThat(lstatSync(target).isFile(), "unsupported-working-tree-entry");
          return [path, textOf(readFileSync(target))];
        }),
    ) as Tree,
  );
}
// CLI-only. All file access and engine execution here stay in the builder account.
export async function editFeedback(root: string, file?: string, policy?: RiskMap, base?: string) {
  root = resolve(root);
  process.chdir(root);
  const settings = policy
    ? { rules: editRules.parse(policy), tree: base ?? git(root, ["rev-parse", "HEAD"]).toString().trim() }
    : editProfile.parse(JSON.parse(readFileSync(join(root, ".git", "line", "edit.json"), "utf8")));
  const { rules } = settings;
  const before = readTree(root, gitSha.parse(settings.tree)).files;
  const tree = workingTree(root);
  const touched = paths(before, tree).filter((p) => !file || p === filePath.parse(file));
  const batch = evidenceBatch(
    touched.map((path) => ({ path, before: before[path], after: tree[path] })),
    rules,
    treeTests(before, tree),
  );
  const changes = touched.map((path) => ({ path, ...batch.get(path)! }));
  const current = await inspect(tree, rules, before["tsconfig.json"], file ? [file] : undefined);
  const { findings } = ratchet(current.findings, rules.baseline);
  const edits = changes.flatMap((c) => c.edits);
  return {
    advisory: true,
    authoritative: false,
    findings,
    edits,
    directives: edits.filter((e) => e.kind === "suppression"),
    warnings: changes.flatMap((c) => c.warnings.map((message) => ({ path: c.path, message }))),
  };
}
