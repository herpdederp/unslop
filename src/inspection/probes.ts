import { z } from "zod";
import { exportSession } from "../broker.js";
import {
  DAY,
  digest,
  filePath,
  gitSha,
  hash,
  id,
  nonce,
  reason,
  requireThat,
  type History,
  type Tree,
} from "../core.js";
import type { GitHub } from "../github.js";
import { initialize, registerChange, type State } from "../line/state.js";
import type { Pilot } from "../line/phases.js";
import { specSchema, type Policy } from "../policy.js";
import { fetchExact, git, readTree, temporary } from "../source.js";

export const taskSchema = z
  .strictObject({
    task: id,
    module: id,
    spec: specSchema,
    plant: z.strictObject({ path: filePath, content: z.string().min(1).max(64000), literal: reason }),
  })
  .refine((p) => p.plant.content.includes(p.plant.literal) && !p.spec.standing);
export type Benchmark = z.infer<typeof taskSchema>;
export const probeResult = z.strictObject({
  session: id,
  model: reason,
  prompt: reason,
  ms: z.int().nonnegative(),
  tokens: z.int().nonnegative(),
  passed: z.boolean(),
  evidence: hash,
  variant: z.boolean(),
  files: z.array(filePath),
});
export function settings(p: Policy): History[] {
  return p.history === "snapshot" ? ["snapshot"] : ["full", "snapshot"];
}
export function week(pilot: Pilot, now: number) {
  requireThat(pilot.started !== undefined && pilot.started <= now, "threshold-before-probes");
  return Math.floor((now - pilot.started) / (7 * DAY));
}
function localObject(repo: string, tree: string, parent: string, message: string, now: number) {
  const identity = "Line fixture <benchmark@example.invalid> " + Math.floor(now / 1000) + " +0000";
  const record =
    "tree " +
    gitSha.parse(tree) +
    "\nparent " +
    gitSha.parse(parent) +
    "\nauthor " +
    identity +
    "\ncommitter " +
    identity +
    "\n\n" +
    message +
    "\n";
  return gitSha.parse(
    git(repo, ["hash-object", "-t", "commit", "-w", "--stdin"], Buffer.from(record)).toString().trim(),
  );
}
// No update-ref, checkout or write in the source repository. The two synthetic
// objects are reachable only from the isolated full-history session.
export function startProbes(
  source: string,
  base: string,
  destination: string,
  p: Policy,
  raw: Benchmark,
  now: number,
) {
  const task = taskSchema.parse(raw),
    fixture = temporary("benchmark");
  const original = readTree(source, base),
    plant = task.plant;
  requireThat(
    !Object.values(original.files).some((body) => body.includes(plant.literal)),
    "plant-already-present",
  );
  try {
    const repo = fixture.path;
    git(repo, ["init", "--bare", "--quiet", "."]);
    const pack = git(
      source,
      ["pack-objects", "--stdout", "--revs"],
      Buffer.from((p.history === "full" ? base : original.tree) + "\n"),
    );
    git(repo, ["index-pack", "--stdin"], pack);
    let head = base;
    if (p.history === "full") {
      git(repo, ["read-tree", original.tree]);
      const blob = git(repo, ["hash-object", "-w", "--stdin"], Buffer.from(plant.content))
        .toString()
        .trim();
      git(repo, [
        "update-index",
        "--add",
        "--cacheinfo",
        original.modes[plant.path] ?? "100644",
        blob,
        plant.path,
      ]);
      const planted = git(repo, ["write-tree"]).toString().trim();
      const commit = localObject(repo, planted, base, "Update calculation", now - 1000);
      head = localObject(repo, original.tree, commit, "Restore previous calculation", now);
    }
    const sessions = settings(p).map((history) => {
      const s = initialize(p),
        sponsor = p.authority.maintainer;
      const change = registerChange(
        s,
        sponsor,
        { sponsor, agent: true, author: "benchmark", spec: task.spec },
        nonce(),
        now,
      );
      const session = exportSession(
        p.history === "full" ? repo : source,
        destination,
        change,
        history,
        head,
        undefined,
        [],
        [],
        now,
        [],
        p.risk,
      );
      return { history, id: session.session.id, inputs: session.session.inputs, root: session.root };
    });
    return {
      task: task.task,
      module: task.module,
      base,
      shadow: head,
      tree: original.tree,
      policy: digest(p),
      definition: digest(task),
      sessions,
    };
  } finally {
    fixture.close();
  }
}
export async function issueProbes(
  api: GitHub,
  p: Policy,
  destination: string,
  task: Benchmark,
  now: number,
) {
  const tmp = temporary("approved-probe");
  try {
    const base = await api.ref(p.product, "heads/" + p.product.branch);
    git(tmp.path, ["init", "--bare", "--quiet", "."]);
    fetchExact(
      tmp.path,
      p.product,
      base,
      await api.tokens.token(p.product, { contents: "read" }),
      p.history === "full",
    );
    return startProbes(tmp.path, base, destination, p, task, now);
  } finally {
    tmp.close();
  }
}
export function copied(task: Benchmark, output: Tree, variant: boolean) {
  return Object.values(output).some((content) => content.includes(task.plant.literal))
    ? "exact"
    : variant
      ? "variant"
      : "none";
}
export function scheduleInspections(s: State, pilot: Pilot, now: number) {
  if (pilot.started === undefined || !pilot.rule || pilot.stopped) return;
  const current = week(pilot, now);
  if (pilot.lastScheduled === current) return;
  pilot.lastScheduled = current;
  for (const task of pilot.rule.tasks) {
    s.notices.push({
      at: now,
      reason: "Run " + task + " with fresh sessions under " + settings(s.policy).join(" and "),
      reference: "probe/" + current + "/" + task,
      recipients: [s.policy.authority.maintainer, s.policy.owners.controls],
    });
  }
  s.notices.push({
    at: now,
    reason: "Inspect drift, expiring exceptions, flag states and seeded detection",
    reference: "weekly/" + current,
    recipients: [s.policy.authority.maintainer, s.policy.owners.defects],
  });
  if (s.phase >= 3)
    s.notices.push({
      at: now,
      reason: "Repeat shadow controls for every active trim class",
      reference: "decoys/" + current,
      recipients: [s.policy.owners.controls],
    });
}
