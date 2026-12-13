import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import {
  canonical,
  digest,
  filePath,
  gitSha,
  id,
  matches,
  nonce,
  paths,
  requireThat,
  validTree,
  type History,
  type Tree,
} from "./core.js";
import { symbolIndex } from "./analysis/syntax.js";
import type { Routed } from "./analysis/evidence.js";
import type { GitHub } from "./github.js";
import { bytesOf, fetchExact, git, gitTreeId, materialize, readTree, temporary, textOf } from "./source.js";
import type { Change, SessionRecord, State } from "./line/state.js";
import { builtinProtected, editRules, type RiskMap, type Policy, type Spec, type Step } from "./policy.js";

export type Inputs = {
  base: string;
  history: History;
  tree: Tree;
  index: ReturnType<typeof symbolIndex>;
  spec: Spec;
  feedback: string[];
  targets: string[];
  rules?: z.infer<typeof editRules>;
};
export function titleFor(c: Change) {
  return [id.parse(c.id), id.parse(c.spec.id), id.parse(c.spec.declared_class)].join(" · ");
}
export function signal(edits: Routed[]) {
  // Summaries come from a fixed vocabulary, never a reviewer transcript or the rejected lines.
  return edits.map(
    (e) =>
      "Restore " +
      id.parse(e.kind) +
      " evidence in " +
      filePath.parse(e.path) +
      " and meet the original requirement.",
  );
}
export function sanitized(base: Tree, current: Tree, flagged: string[]) {
  const clean = { ...validTree(current) };
  for (const p of flagged) {
    filePath.parse(p);
    if (Object.hasOwn(base, p)) clean[p] = base[p]!;
    else delete clean[p];
  }
  return clean;
}
// Replay the submitted delta, never the previous whole tree. If main moved
// through an edited path, start that file again on the new base.
export function retryInputs(
  base: Tree,
  previous: { before: Tree; after: Tree },
  flagged: Routed[],
  protectedPaths: string[],
) {
  const current = { ...base },
    feedback = signal(flagged);
  const rejected = new Set(flagged.map((e) => e.path));
  for (const path of paths(previous.before, previous.after)) {
    if (rejected.has(path)) continue;
    if (previous.before[path] !== base[path]) {
      feedback.push("The base changed in " + path + ". Reapply the intended work from the current base.");
      continue;
    }
    if (
      matches(path, [...builtinProtected, ...protectedPaths]) ||
      /(?:^|\/)(?:memory|notes|instructions|plan|handoff)(?:\.[^/]+)?$/i.test(path)
    ) {
      feedback.push("Use the approved version of " + path + ".");
      continue;
    }
    if (Object.hasOwn(previous.after, path)) current[path] = previous.after[path]!;
    else delete current[path];
  }
  return { current: validTree(current), feedback };
}
export function verificationInputs(spec: Spec, before: Tree, after: Tree) {
  return {
    spec: structuredClone(spec),
    diff: paths(before, after).map((path) => ({ path, before: before[path], after: after[path] })),
  };
}
export function agentInput(
  step: Step,
  spec: Spec,
  before: Tree,
  after: Tree,
  survivors: { path: string; line: number; mutation: string }[] = [],
) {
  if (step === "ambiguity") return { spec: structuredClone(spec) };
  if (step === "test-writer")
    return {
      spec: structuredClone(spec),
      survivors: survivors.map(({ path, line, mutation }) => ({ path, line, mutation })),
    };
  return verificationInputs(spec, before, after);
}
export function exportSession(
  source: string,
  destination: string,
  c: Change,
  history: History | undefined,
  base: string,
  current: Tree | undefined,
  flagged: Routed[],
  targets: string[],
  now: number,
  feedback = signal(flagged),
  rules?: RiskMap,
) {
  requireThat(c.agent && !c.takeover && !c.merged && c.rounds < 2, "agent-work-closed");
  const mode = history ?? "snapshot";
  const original = readTree(source, base);
  const tree = sanitized(
    original.files,
    current ?? original.files,
    flagged.map((e) => e.path),
  );
  const input: Inputs = {
    base,
    history: mode,
    tree,
    index: symbolIndex(original.files),
    spec: c.spec,
    feedback,
    targets,
    rules: rules ? editRules.parse(rules) : undefined,
  };
  const session: SessionRecord = {
    id: nonce(),
    base,
    history: mode,
    inputs: digest(input),
    at: now,
    change: c.id,
    spec: c.intent.hash,
    epoch: c.intent.epoch,
  };
  const root = join(destination, session.id);
  mkdirSync(root, { recursive: false });
  git(root, ["init", "--quiet", "--initial-branch=main", "."]);
  // Import just the reachable closure. A local clone or an alternate would expose other refs and dangling objects.
  const pack = git(
    source,
    ["pack-objects", "--stdout", "--revs"],
    Buffer.from((mode === "full" ? base : original.tree) + "\n"),
  );
  git(root, ["index-pack", "--stdin"], pack);
  if (mode === "full") git(root, ["update-ref", "refs/heads/main", base]);
  git(root, ["read-tree", original.tree]);
  materialize(root, tree);
  const metadata = join(root, ".git", "line");
  mkdirSync(metadata);
  writeFileSync(join(metadata, "symbols.json"), canonical(input.index));
  writeFileSync(
    join(metadata, "assignment.json"),
    canonical({ spec: c.spec, feedback: input.feedback, targets }),
  );
  if (input.rules)
    writeFileSync(join(metadata, "edit.json"), canonical({ tree: original.tree, rules: input.rules }));
  c.sessions.push(session);
  return { session, root, starting: tree };
}
export async function brokerSession(
  api: GitHub,
  s: State,
  destination: string,
  c: Change,
  previous: { before: Tree; after: Tree } | undefined,
  flagged: Routed[],
  targets: string[],
  now: number,
  findings: string[] = [],
  fetchCommit = fetchExact,
) {
  const { product, history } = s.policy;
  const base = await api.ref(product, "heads/" + product.branch);
  const token = await api.tokens.token(product, { contents: "read" });
  const temp = temporary("approved-base");
  try {
    git(temp.path, ["init", "--bare", "--quiet", "--initial-branch=main", "."]);
    fetchCommit(temp.path, product, base, token, history === "full");
    const work = previous
      ? retryInputs(readTree(temp.path, base).files, previous, flagged, s.policy.risk.protected)
      : undefined;
    const result = exportSession(
      temp.path,
      destination,
      c,
      history,
      base,
      work?.current,
      flagged,
      targets,
      now,
      [...(work?.feedback ?? []), ...findings],
      s.policy.risk,
    );
    result.session.policy = s.approved;
    return result;
  } finally {
    temp.close();
  }
}
export function relayable(path: string) {
  return (
    filePath.safeParse(path).success &&
    !/(^|\/)(node_modules|\.env(?:\.(?!example$)[^/]*)?|\.ssh|\.git)(\/|$)/i.test(path)
  );
}
// Read only a submitted list of relative files after the isolated session stops. Never run git or tools in that repo.
export function collect(root: string, submitted: string[], starting: Tree) {
  const result = { ...starting },
    absolute = realpathSync(root);
  requireThat(
    !lstatSync(root).isSymbolicLink() && resolve(absolute) === resolve(root),
    "invalid-session-root",
  );
  for (const p of submitted) {
    filePath.parse(p);
    requireThat(relayable(p), "unrelayable-path");
    const dest = join(absolute, p);
    let file = absolute;
    for (const part of p.split("/")) {
      file = join(file, part);
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (!st) {
        delete result[p];
        break;
      }
      requireThat(
        !st.isSymbolicLink() && realpathSync(file).startsWith(absolute + sep),
        "link-not-allowed",
      );
      if (file === dest) {
        requireThat(st.isFile() && st.nlink === 1 && st.size <= 16777216, "invalid-relay-file");
        result[p] = textOf(readFileSync(file));
      } else requireThat(st.isDirectory(), "invalid-parent");
    }
  }
  return validTree(result);
}
const created = z.object({ sha: gitSha });
export async function relay(
  api: GitHub,
  p: Policy,
  c: Change,
  sessionId: string,
  output: Tree,
  fetchCommit = fetchExact,
) {
  const session = c.sessions.at(-1);
  requireThat(
    c.agent && !c.takeover && session?.id === sessionId && !session.head && !c.merged && c.rounds < 2,
    "invalid-session-output",
  );
  requireThat(
    session.spec === c.intent.hash &&
      digest(c.spec) === session.spec &&
      session.epoch === c.intent.epoch &&
      session.policy === digest(p) &&
      !c.abandoned,
    "stale-session",
  );
  const repo = p.product,
    base = session.base;
  requireThat((await api.ref(repo, "heads/" + repo.branch)) === base, "base-moved");
  const temp = temporary("relay");
  try {
    git(temp.path, ["init", "--bare", "--quiet", "--initial-branch=main", "."]);
    fetchCommit(temp.path, repo, base, await api.tokens.token(repo, { contents: "read" }));
    const source = readTree(temp.path, base);
    const diff = paths(source.files, validTree(output));
    requireThat(diff.length, "empty-relay");
    const expected = gitTreeId(output, source.modes);
    const entries = [];
    for (const path of diff) {
      const data = output[path];
      const sha =
        data === undefined
          ? null
          : created.parse(
              await api.call(repo, "/git/blobs", { contents: "write" }, "POST", {
                content: bytesOf(data).toString("base64"),
                encoding: "base64",
              }),
            ).sha;
      entries.push({ path, mode: source.modes[path] ?? "100644", type: "blob", sha });
    }
    const tree = created.parse(
      await api.call(repo, "/git/trees", { contents: "write" }, "POST", {
        base_tree: source.tree,
        tree: entries,
      }),
    ).sha;
    requireThat(tree === expected, "relay-tree-changed");
    const title = titleFor(c);
    const head = created.parse(
      await api.call(repo, "/git/commits", { contents: "write" }, "POST", {
        message: title,
        tree,
        parents: [base],
      }),
    ).sha;
    const commit = await api.commit(repo, head);
    requireThat(
      commit.tree.sha === tree &&
        commit.parents.length === 1 &&
        commit.parents[0]!.sha === base &&
        commit.message.trim() === title,
      "relay-commit-changed",
    );
    requireThat((await api.ref(repo, "heads/" + repo.branch)) === base, "base-moved");
    const branch = "line/" + c.id + "/" + session.id;
    await api.call(repo, "/git/refs", { contents: "write" }, "POST", {
      ref: "refs/heads/" + branch,
      sha: head,
    });
    const pull = z.object({ number: z.int().positive(), head: z.object({ sha: gitSha }) }).parse(
      await api.call(repo, "/pulls", { pull_requests: "write", contents: "read" }, "POST", {
        head: branch,
        base: repo.branch,
        title,
        body: "",
        maintainer_can_modify: false,
      }),
    );
    requireThat(pull.head.sha === head, "relay-head-changed");
    Object.assign(session, { head, tree, output: digest(output), pull: pull.number });
    c.pulls.push(pull.number);
    return { number: pull.number, branch, title, head, tree };
  } finally {
    temp.close();
  }
}
