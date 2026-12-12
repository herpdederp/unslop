import { digest, gitSha, requireThat, type Tree } from "../core.js";
import { gitTreeId } from "../source.js";
import { analyze } from "../analysis/diff.js";
import type { Policy, Spec } from "../policy.js";
import type { Binding } from "../records/contract.js";

export type Member = {
  change: string;
  head: string;
  predecessor: string;
  commit: string;
  tree: string;
  files: Tree;
  modes?: Record<string, string>;
  spec: Spec;
};
// Adapters must supply the GitHub-resolved, ordered intermediate trees. A group never inherits a PR's jobs.
export function groupCandidates(
  policy: Policy,
  base: { sha: string; files: Tree },
  target: string,
  members: Member[],
) {
  requireThat(
    members.length &&
      members.at(-1)?.commit === target &&
      new Set(members.map((m) => m.change)).size === members.length &&
      new Set([base.sha, ...members.map((m) => gitSha.parse(m.commit))]).size === members.length + 1,
    "ambiguous-group",
  );
  const group = digest([
    base.sha,
    target,
    members.map((m) => [m.change, m.head, m.predecessor, m.commit, m.tree]),
  ]);
  let previous = base;
  return members.map((m) => {
    requireThat(m.predecessor === previous.sha, "group-order");
    requireThat(gitTreeId(m.files, m.modes) === m.tree, "group-tree");
    const analysis = analyze(previous.files, m.files, m.spec, policy);
    const binding: Binding = {
      product: policy.product.id,
      change: m.change,
      head: gitSha.parse(m.head),
      tree: gitSha.parse(m.tree),
      base: gitSha.parse(m.predecessor),
      checkSha: gitSha.parse(target),
      policy: digest(policy),
      diff: analysis.hash,
      spec: digest(m.spec),
      group,
    };
    previous = { sha: m.commit, files: m.files };
    return { binding, analysis };
  });
}
export function groupVerdict(current: Binding[], verdicts: { binding: Binding; success: boolean }[]) {
  return (
    current.length > 0 &&
    verdicts.length === current.length &&
    new Set(current.map((b) => b.change)).size === current.length &&
    current.every((b, i) => {
      const result = verdicts[i];
      return (
        !!b.group &&
        b.group === current[0]!.group &&
        b.checkSha === current[0]!.checkSha &&
        result?.success &&
        digest(result.binding) === digest(b)
      );
    })
  );
}
