import { z } from "zod";
import { digest, filePath, gitSha, requireThat, unique, type Tree } from "../core.js";
import type { GitHub, Repo } from "../github.js";
import type { Policy, Spec } from "../policy.js";
import type { Guest } from "../worker/docker.js";
import { knip } from "./inventory.js";
import { discover, select, type Base, type Proof, type Selection } from "./selector.js";

const branch = z.object({ name: z.string(), commit: z.object({ sha: gitSha }) });
const pull = z.object({ number: z.int(), head: z.object({ ref: z.string(), sha: gitSha }) });
const file = z.object({ filename: filePath, previous_filename: filePath.optional() });
const filenames = (f: z.infer<typeof file>) =>
  f.previous_filename ? [f.filename, f.previous_filename] : [f.filename];
export async function activePaths(api: GitHub, p: Policy, base: string, own?: number) {
  const repo = p.product;
  const pulls = await api.pages(repo, "/pulls?state=open", { pull_requests: "read" }, pull);
  const branches = await api.pages(repo, "/branches", { contents: "read" }, branch);
  const active: string[] = [];
  for (const other of pulls) {
    if (other.number === own) continue;
    const path = "/pulls/" + other.number;
    const paths = await api.pages(repo, path + "/files", { pull_requests: "read" }, file);
    const detail = pull
      .extend({ changed_files: z.int() })
      .parse(await api.call(repo, path, { pull_requests: "read" }));
    requireThat(
      paths.length === detail.changed_files && detail.head.sha === other.head.sha,
      "incomplete-branch-report",
    );
    active.push(...paths.flatMap(filenames));
  }
  for (const b of branches) {
    if (
      b.name === repo.branch ||
      b.commit.sha === base ||
      pulls.some((pr) => pr.head.sha === b.commit.sha && pr.head.ref === b.name)
    )
      continue;
    const diff = z.object({ files: z.array(file) }).parse(
      await api.call(repo, "/compare/" + base + "..." + b.commit.sha + "?per_page=1", {
        contents: "read",
      }),
    );
    requireThat(diff.files.length < 300, "branch-comparison-truncated");
    active.push(...diff.files.flatMap(filenames));
  }
  return unique(active).sort();
}
export async function modifiedAt(api: GitHub, repo: Repo, base: string, paths: string[]) {
  const modified: Record<string, number> = {};
  for (const path of unique(paths)) {
    const latest = z
      .array(z.object({ commit: z.object({ committer: z.object({ date: z.string() }) }) }))
      .length(1)
      .parse(
        await api.call(
          repo,
          "/commits?per_page=1&sha=" +
            gitSha.parse(base) +
            "&path=" +
            encodeURIComponent(filePath.parse(path)),
          { contents: "read" },
        ),
      );
    modified[path] = Date.parse(latest[0]!.commit.committer.date);
  }
  return modified;
}
export type ApprovedTrim = { selection: Selection; proof: Proof; spec: Spec; pull?: number };
export async function supervisedBase(
  api: GitHub,
  guest: Guest,
  policy: Policy,
  tree: Tree,
  commit: string,
  at: number,
  trim?: ApprovedTrim,
  landed = false,
) {
  requireThat(
    (landed && trim) || (await api.ref(policy.product, "heads/" + policy.product.branch)) === commit,
    "stale-base",
  );
  const b: Base = {
    commit,
    tree,
    policy,
    at,
    active: landed ? trim!.proof.active : await activePaths(api, policy, commit, trim?.pull),
    modified: {},
  };
  if (!trim || trim.selection.kind === "D2" || trim.selection.kind === "D3")
    b.normal = await knip(guest, tree, policy);
  if (!trim || trim.selection.kind === "D3") b.production = await knip(guest, tree, policy, true);
  const paths = trim ? Object.keys(trim.proof.history) : Object.keys(tree);
  b.modified = await modifiedAt(api, policy.product, commit, paths);
  return b;
}
export function proposals(b: Base, manual: Selection[] = []) {
  return [...discover(b), ...manual].map((selection) => {
    const { trace, proof, after } = select(b, selection);
    const files =
      proof && after
        ? Object.fromEntries(proof.diff.map((path) => [path, after[path] ?? null]))
        : undefined;
    return { selection, trace, proof, files };
  });
}
export async function checkSelectionAtLanding(
  api: GitHub,
  p: Policy,
  proof: Proof,
  pr: number,
  at: number,
) {
  requireThat(
    proof.policy === digest(p) &&
      proof.inventory === digest(p.risk.inventory) &&
      (await api.ref(p.product, "heads/" + p.product.branch)) === proof.commit,
    "stale-selection",
  );
  const active = await activePaths(api, p, proof.commit, pr);
  const modified = await modifiedAt(api, p.product, proof.commit, Object.keys(proof.history));
  requireThat(
    digest(modified) === digest(proof.history) &&
      Object.entries(modified).every(
        ([path, when]) => !active.includes(path) && at - when >= 14 * 86_400_000,
      ),
    "selection-no-longer-eligible",
  );
}
