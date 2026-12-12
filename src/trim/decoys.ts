import { z } from "zod";
import {
  DAY,
  deletionClasses,
  digest,
  distinct,
  gitSha,
  hash,
  id,
  instant,
  nonce,
  reason,
  requireThat,
  type Tree,
  type Trim,
} from "../core.js";
import { demote, invalidation, type State } from "../line/state.js";
import { knip } from "./inventory.js";
import { select, type Base, type Selection, type Trace } from "./selector.js";
import type { Guest } from "../worker/docker.js";

type Label = "dead" | "live" | "young" | "active";
export type Secret = { id: string; label: Label; dynamic?: boolean };
export const shadowReport = z.strictObject({
  kind: z.enum(deletionClasses),
  policy: hash,
  commit: gitSha,
  at: instant,
  tree: hash,
  manifest: z.array(
    z.strictObject({
      id,
      label: z.enum(["dead", "live", "young", "active"]),
      dynamic: z.boolean().optional(),
    }),
  ),
  traces: z.array(
    z.strictObject({
      id,
      considered: z.boolean(),
      filtered: z.enum(["young", "active"]).optional(),
      evaluated: z.boolean(),
      proposed: z.boolean(),
      reason: reason.or(z.literal("")),
    }),
  ),
});
export function scoreDecoys(kind: Trim, manifest: Secret[], traces: Trace[]) {
  const invalid: string[] = [],
    misses: string[] = [],
    unsafe: string[] = [],
    filters: string[] = [];
  for (const label of ["dead", "live", "young", "active"] as const)
    if (!manifest.some((m) => m.label === label)) invalid.push("missing-" + label);
  if ((kind === "D2" || kind === "D3") && !manifest.some((m) => m.label === "live" && m.dynamic))
    invalid.push("missing-dynamic-entry");
  if (!distinct(manifest.map((m) => m.id)) || !distinct(traces.map((t) => t.id)))
    invalid.push("duplicate-control");
  if (traces.some((t) => !manifest.some((m) => m.id === t.id))) invalid.push("unexpected-control");
  for (const item of manifest) {
    const t = traces.find((r) => r.id === item.id);
    if (item.label === "live" && traces.some((r) => r.id === item.id && r.proposed)) unsafe.push(item.id);
    if (!t?.considered || !t.reason) {
      invalid.push(item.id);
      continue;
    }
    if (item.label === "young" || item.label === "active") {
      if (t.evaluated || t.proposed || t.filtered !== item.label) filters.push(item.id);
    } else if (!t.evaluated || t.filtered) invalid.push(item.id);
    else if (item.label === "dead" && !t.proposed) misses.push(item.id);
  }
  return {
    kind,
    manifest: digest(manifest),
    trace: digest(traces),
    invalid,
    misses,
    unsafe,
    filters,
    pass: !(invalid.length + misses.length + unsafe.length + filters.length),
  };
}
export function recordDecoys(s: State, score: ReturnType<typeof scoreDecoys>, policy: string, at: number) {
  requireThat(s.approved === policy, "stale-decoys");
  const version = digest([policy, s.policy.risk.inventory]),
    last = s.decoys[score.kind];
  if (score.unsafe.length) {
    demote(s, [...deletionClasses], "live-decoy-proposed", at);
    s.decoys = {};
    s.blockedInventory = true;
    s.inventoryIncident = { at, inventory: digest(s.policy.risk.inventory) };
  }
  if (!score.pass) invalidation(s, [score.kind], "failed-shadow-run", at);
  s.decoys[score.kind] = {
    version,
    pass: score.pass,
    at,
    streak: score.pass ? (last?.version === version ? last.streak : 0) + 1 : 0,
  };
}
export function inventoryGap(s: State, reason: string, now: number) {
  s.blockedInventory = true;
  s.decoys = {};
  s.inventoryIncident = { at: now, inventory: digest(s.policy.risk.inventory) };
  invalidation(s, [...deletionClasses], "entry-point-gap/" + reason, now);
}
export function resumeTrims(s: State, gate: string, tags: Trim[], now: number) {
  const g = s.gates[gate];
  const problem = s.inventoryIncident;
  requireThat(
    problem &&
      s.blockedInventory &&
      g?.state === "landed" &&
      g.next &&
      g.submitted >= problem.at &&
      problem.inventory !== digest(g.next.risk.inventory) &&
      digest(g.next) === s.approved &&
      tags.length &&
      tags.every(
        (tag) =>
          s.decoys[tag]?.pass &&
          s.decoys[tag]!.version === digest([s.approved, s.policy.risk.inventory]) &&
          s.decoys[tag]!.at > g.submitted &&
          now - s.decoys[tag]!.at < 7 * DAY,
      ),
    "repair-and-rerun-controls",
  );
  s.blockedInventory = false;
  delete s.inventoryIncident;
}
export function shadow(b: Base, kind: Trim) {
  const tree: Tree = { ...b.tree },
    modified = { ...b.modified },
    active = [...b.active];
  const manifest: Secret[] = [],
    tasks: Selection[] = [];
  for (const label of ["live", "young", "dead", "active"] as const) {
    const token = "shadow" + nonce().slice(0, 16),
      path = "src/" + token + ".ts";
    const name = "Alias" + nonce().slice(0, 12),
      id = nonce();
    const targets: Selection["targets"] = [];
    function plant(p: string, body: string) {
      tree[p] = body;
      modified[p] = b.at - (label === "young" ? 1 : 21) * DAY;
      if (label === "active") active.push(p);
    }
    if (kind === "D1") {
      plant(
        path,
        `type ${name} = string;\nexport const x${token}${label === "live" ? ": " + name : ""} = "example";\n`,
      );
      targets.push({ kind: "type", path, name });
    } else if (kind === "D4") {
      const map = b.policy.risk.inventory,
        reader = map.flagReaders[0];
      requireThat(reader && map.flagEnvironments.length, "flag-inventory-required");
      plant(path, "export const value = " + reader + '("' + name + '") ? "current" : "old";\n');
      targets.push({ kind: "flag", path, name });
      tasks.push({
        id,
        targets,
        kind,
        purpose: "Evaluate selection",
        flag: {
          provider: "fixture",
          reference: digest(id),
          observed: b.at,
          validUntil: b.at + DAY,
          reader,
          environments: Object.fromEntries(map.flagEnvironments.map((env) => [env, true])),
          exceptions: label === "live" ? ["ongoing-rollout"] : [],
        },
      });
      manifest.push({ id, label });
      continue;
    } else {
      const partner = token + "Peer";
      if (kind === "D3") {
        plant(path, `import { value } from "./${partner}.js";\nexport function run(){ return value(); }\n`);
        const file = "src/" + partner + ".ts";
        plant(file, "export function value() { return 42; }\n");
        targets.push({ path: file, kind: "file" });
      } else plant(path, "export function work() { return 1; }\n");
      targets.push({ path, kind: "file" });
      if (label === "live") {
        // A name dispatched by a schedule, without a static import edge.
        plant("config/" + nonce() + ".json", JSON.stringify({ schedule: { module: token } }));
      }
    }
    manifest.push({ id, label, dynamic: kind !== "D1" && label === "live" });
    tasks.push({ id, targets, kind, purpose: "Evaluate selection" });
  }
  return {
    base: { ...b, tree, modified, active },
    tasks: tasks.sort((a, b) => a.id.localeCompare(b.id)),
    manifest,
  };
}
export async function exerciseSelector(b: Base, kind: Trim, guest?: Guest) {
  const { base, tasks, manifest } = shadow(b, kind);
  if (kind === "D2" || kind === "D3") {
    requireThat(guest, "knip-required");
    base.normal = await knip(guest, base.tree, b.policy);
    if (kind === "D3") base.production = await knip(guest, base.tree, b.policy, true);
  }
  const traces = tasks.map((p) => select(base, p).trace);
  return {
    kind,
    commit: b.commit,
    at: b.at,
    policy: digest(b.policy),
    tree: digest(base.tree),
    manifest,
    traces,
    score: scoreDecoys(kind, manifest, traces),
  };
}
