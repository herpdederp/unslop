import ts from "typescript";
import { posix } from "node:path";
import { z } from "zod";
import {
  DAY,
  covers,
  deletionClasses,
  digest,
  distinct,
  filePath,
  hash,
  id,
  instant,
  matches,
  paths,
  reason,
  requireThat,
  sameSet,
  type Tree,
} from "../core.js";
import { builtinProtected, type Policy, type Spec } from "../policy.js";
import { isSource, isTest, parseSource, typeTargets } from "../analysis/syntax.js";
import type { ObservedPair } from "../worker/supervisor.js";
import { exclusion, incoming, inventory, mentions, type Graph } from "./inventory.js";
import {
  applyRanges,
  effectFree,
  flagRemoval,
  runtimeRemoval,
  runtimeTargets,
  typeRemoval,
  type EditRange,
} from "./transform.js";

export const selectionSchema = z.strictObject({
  id,
  kind: z.enum(deletionClasses),
  purpose: reason,
  targets: z
    .array(
      z.strictObject({
        path: filePath,
        kind: z.enum(["type", "file", "local", "import", "dependency", "export", "test", "flag"]),
        name: reason.optional(),
      }),
    )
    .nonempty()
    .refine((x) => distinct(x.map(digest))),
  flag: z
    .strictObject({
      reader: reason,
      environments: z.record(id, z.boolean()),
      exceptions: z.array(reason),
      provider: reason,
      reference: hash,
      observed: instant,
      validUntil: instant,
    })
    .optional(),
});
export type Selection = z.infer<typeof selectionSchema>;
export type Base = {
  commit: string;
  tree: Tree;
  policy: Policy;
  at: number;
  modified: Record<string, number>;
  active: string[];
  normal?: Graph;
  production?: Graph;
};
export type Trace = {
  id: string;
  considered: boolean;
  filtered?: "young" | "active";
  evaluated: boolean;
  proposed: boolean;
  reason: string;
};
export function discover(base: Base) {
  const selections: Selection[] = [];
  const propose = (kind: Selection["kind"], target: Selection["targets"][number]) => {
    const id = digest([kind, target]);
    selections.push({ id, kind, purpose: "Remove unused " + target.kind, targets: [target] });
  };
  for (const [path, text] of Object.entries(base.tree)) {
    if (!isSource(path) || isTest(path)) continue;
    for (const { name } of typeTargets(parseSource(path, text)))
      propose("D1", { path, kind: "type", name });
    if (base.normal)
      for (const { kind, name } of runtimeTargets(path, text)) propose("D2", { path, kind, name });
    if (base.normal?.files.includes(path)) propose("D2", { path, kind: "file" });
  }
  for (const kind of ["dependency", "export"] as const) {
    const list = kind === "dependency" ? base.normal?.dependencies : base.normal?.exports;
    for (const entry of list ?? []) {
      const index = entry.lastIndexOf("#");
      propose("D2", { path: entry.slice(0, index), kind, name: entry.slice(index + 1) });
    }
  }
  if (base.production) {
    const inv = inventory(base.tree, base.policy.risk.inventory);
    const unused = new Set(base.production.files.filter((path) => isSource(path) && !isTest(path)));
    while (unused.size) {
      const group = new Set([unused.values().next().value!]);
      for (const path of group) {
        for (const p of unused)
          if (inv.dependencies[path]?.includes(p) || inv.dependencies[p]?.includes(path)) group.add(p);
      }
      for (const p of group) unused.delete(p);
      const tests = Object.keys(inv.dependencies).filter(
        (p) => isTest(p) && inv.dependencies[p]!.some((t) => group.has(t)),
      );
      if (group.size + tests.length < 2) continue;
      const targets: Selection["targets"] = [
        ...[...group].map((path) => ({ path, kind: "file" as const })),
        ...tests.map((path) => ({ path, kind: "test" as const })),
      ];
      selections.push({ id: digest(targets), kind: "D3", targets, purpose: "Remove isolated cluster" });
    }
  }
  return selections;
}
function checkGraph(b: Base, production = false) {
  const g = production ? b.production : b.normal;
  requireThat(
    g && g.production === production && g.tree === digest(b.tree) && !g.unresolved.length,
    "unverified-graph",
  );
  return g;
}
function removeDependency(tree: Tree, path: string, name: string) {
  requireThat(posix.basename(path) === "package.json", "not-package-manifest");
  const lock = posix.join(posix.dirname(path), "package-lock.json");
  const pkg = JSON.parse(tree[path]!);
  const entries = ["dependencies", "optionalDependencies", "devDependencies"].filter((k) =>
    Object.hasOwn(pkg[k] ?? {}, name),
  );
  requireThat(
    entries.length === 1 && !Object.hasOwn(pkg.peerDependencies ?? {}, name),
    "ambiguous-dependency",
  );
  const group = entries[0]!;
  delete pkg[group][name];
  const clean = JSON.stringify(pkg, null, 2) + "\n";
  if (Object.hasOwn(tree, lock)) {
    const json = JSON.parse(tree[lock]!);
    const packages = json.packages;
    requireThat(
      json.lockfileVersion === 3 && packages?.[""]?.[group]?.[name] && packages["node_modules/" + name],
      "unsupported-lock",
    );
    const removed = packages["node_modules/" + name];
    requireThat(
      !removed.dependencies && !removed.optionalDependencies && !removed.peerDependencies,
      "dependency-has-children",
    );
    delete packages[""][group][name];
    delete packages["node_modules/" + name];
    const next = JSON.stringify(json, null, 2) + "\n";
    requireThat(!mentions(next, name), "shared-dependency");
    tree[lock] = next;
  }
  tree[path] = clean;
  requireThat(
    Object.values(tree).every((body) => !mentions(body, name)),
    "release-or-runtime-use",
  );
}
function transform(b: Base, p: Selection) {
  const { tree, policy } = b,
    map = policy.risk.inventory;
  const after = { ...tree },
    edits: Record<string, EditRange[]> = {};
  const full = p.targets.filter((t) => ["file", "test"].includes(t.kind)).map((t) => t.path);
  const inv = inventory(tree, map);
  requireThat(!inv.missing.length, "missing-inventory");
  if (p.kind === "D2" || p.kind === "D3") {
    checkGraph(b);
    requireThat(!inv.unknown.length, "unresolved-dynamic-reference");
    requireThat(!incoming(tree, map, full, []).length, "live-incoming");
  }
  if (p.kind === "D3") {
    const prod = checkGraph(b, true);
    requireThat(
      full.length === p.targets.length && full.length >= 2 && p.targets.some((t) => t.kind === "file"),
      "not-a-cluster",
    );
    for (const path of full) {
      if (!isTest(path)) {
        requireThat(prod.files.includes(path), "production-reachable");
        requireThat(
          (inv.dependencies[path] ?? []).every((dep) => full.includes(dep) || dep.startsWith("node:")),
          "uncertain-cluster-initializer",
        );
        requireThat(
          full.some(
            (other) =>
              other !== path &&
              (inv.dependencies[other]?.includes(path) || inv.dependencies[path]?.includes(other)),
          ),
          "unrelated-cluster-member",
        );
      } else {
        const imports = inv.dependencies[path] ?? [];
        requireThat(
          imports.some((t) => full.includes(t) && !isTest(t)) &&
            imports.every(
              (t) => full.includes(t) || ["vitest", "node:test", "node:assert/strict"].includes(t),
            ),
          "test-ownership",
        );
      }
    }
  }
  const allowed = {
    D1: ["type"],
    D2: ["file", "dependency", "export", "local", "import"],
    D3: ["file", "test"],
    D4: ["flag"],
  };
  for (const t of p.targets) {
    const { path, kind, name } = t,
      body = tree[path]!;
    requireThat(allowed[p.kind].includes(kind), "not-allowed");
    requireThat(!exclusion(map, full, name ? [name, path + "#" + name] : []), "excluded");
    requireThat(
      !Object.keys(map.exclusions).some((pattern) => matches(path, [pattern])),
      "annotated-exception",
    );
    requireThat(!isTest(path) || kind === "test", "test-needs-cluster");
    if (kind === "file" || kind === "test") {
      requireThat(
        isSource(path) && isTest(path) === (kind === "test") && !inv.ops.includes(path),
        "protected-file",
      );
      if (p.kind === "D2") requireThat(b.normal!.files.includes(path), "default-graph-reachable");
      if (kind === "file") requireThat(effectFree(path, body, p.kind === "D3"), "module-effects");
      delete after[path];
      continue;
    }
    requireThat(name, "symbol-required");
    if (kind === "dependency") {
      requireThat(b.normal!.dependencies.includes(path + "#" + name), "default-graph-dependency");
      removeDependency(after, path, name);
      continue;
    }
    requireThat(isSource(path), "not-source");
    const list = (edits[path] ??= []);
    if (kind === "type") list.push(typeRemoval(path, body, name));
    else if (kind === "flag") {
      const flag = p.flag;
      requireThat(
        flag &&
          map.flagReaders.includes(flag.reader) &&
          flag.observed <= b.at &&
          flag.validUntil > b.at &&
          !flag.exceptions.length &&
          map.flagEnvironments.length &&
          sameSet(map.flagEnvironments, Object.keys(flag.environments)) &&
          new Set(Object.values(flag.environments)).size === 1,
        "unproven-flag-state",
      );
      list.push(...flagRemoval(path, body, name, Object.values(flag.environments)[0]!, flag.reader));
    } else {
      if (kind === "export") {
        requireThat(
          b.normal!.exports.includes(path + "#" + name) &&
            !inv.entry.includes(path) &&
            !Object.entries(tree).some(([p, content]) => p !== path && mentions(content, name)),
          "live-public-export",
        );
      }
      const config = ts.parseConfigFileTextToJson("tsconfig.json", tree["tsconfig.json"] ?? "{}").config;
      list.push(
        runtimeRemoval(path, body, name, kind, config?.compilerOptions?.verbatimModuleSyntax === true),
      );
    }
  }
  for (const [path, parts] of Object.entries(edits)) {
    requireThat(Object.hasOwn(after, path), "mixed-removals");
    after[path] = applyRanges(tree[path]!, parts);
    if (p.kind === "D2")
      requireThat(ts.isExternalModule(parseSource(path, after[path])), "module-scope-changed");
  }
  if (p.kind === "D4")
    for (const t of p.targets)
      requireThat(!Object.values(after).some((text) => mentions(text, t.name!)), "remaining-flag-use");
  const diff = paths(tree, after);
  requireThat(diff.length > 0, "empty-trim");
  const removed = diff.reduce((n, path) => {
    const lines = (tree[path] ?? "").split("\n");
    const remaining = (after[path] ?? "").split("\n");
    for (const line of lines) {
      const index = remaining.indexOf(line);
      if (index < 0) n++;
      else remaining.splice(index, 1);
    }
    return n;
  }, 0);
  return { after, edits, removed, diff };
}
export function select(base: Base, input: Selection) {
  const p = selectionSchema.parse(input);
  const trace: Trace = { id: p.id, considered: true, evaluated: false, proposed: false, reason: "" };
  const touched = p.targets
    .flatMap((t) =>
      t.kind === "dependency" ? [t.path, posix.join(posix.dirname(t.path), "package-lock.json")] : [t.path],
    )
    .filter((p) => Object.hasOwn(base.tree, p));
  if (
    !p.targets.every((t) => Object.hasOwn(base.tree, t.path)) ||
    !touched.every((t) => Number.isFinite(base.modified[t]))
  ) {
    trace.reason = "missing-base-history";
    return { trace };
  }
  if (touched.some((t) => base.at - base.modified[t]! < 14 * DAY)) {
    trace.filtered = "young";
    trace.reason = "age-under-14-days";
    return { trace };
  }
  if (touched.some((t) => base.active.includes(t))) {
    trace.filtered = "active";
    trace.reason = "open-branch";
    return { trace };
  }
  trace.evaluated = true;
  try {
    // Removing a dependency also rewrites its sibling lockfile when present.
    const protectedPaths = [...builtinProtected, ...base.policy.risk.protected];
    requireThat(!touched.some((path) => covers(path, protectedPaths)), "not-allowed");
    const patch = transform(base, p);
    requireThat(patch.removed <= 400, "size-cap");
    trace.proposed = true;
    trace.reason = "eligible";
    const proof = {
      commit: base.commit,
      base: digest(base.tree),
      policy: digest(base.policy),
      inventory: digest(base.policy.risk.inventory),
      plan: digest(p),
      outputs: digest(patch.after),
      diff: patch.diff,
      removed: patch.removed,
      edits: patch.edits,
      history: Object.fromEntries(touched.map((path) => [path, base.modified[path]])),
      active: touched.filter((p) => base.active.includes(p)),
      normal: p.kind === "D2" || p.kind === "D3" ? digest(base.normal) : undefined,
      production: p.kind === "D3" ? digest(base.production) : undefined,
    };
    return { trace, proof, after: patch.after };
  } catch (error) {
    trace.reason = error instanceof Error ? error.message : "unproven";
    return { trace };
  }
}
export type Proof = NonNullable<ReturnType<typeof select>["proof"]>;
export function verifyTrim(
  b: Base,
  p: Selection,
  spec: Spec,
  candidate: Tree,
  recorded: Proof,
  outputs: ObservedPair,
) {
  const standing = spec.standing;
  requireThat(
    standing &&
      standing.kind === p.kind &&
      standing.purpose === p.purpose &&
      b.policy.standing.includes(digest(spec)) &&
      recorded.removed <= standing.maxLines &&
      recorded.diff.every((path) => matches(path, standing.allowed)),
    "standing-spec",
  );
  const current = select(b, p);
  requireThat(
    current.trace.proposed &&
      digest(current.proof) === digest(recorded) &&
      digest(candidate) === recorded.outputs,
    "trim-patch-or-proof-changed",
  );
  const inv = inventory(candidate, b.policy.risk.inventory);
  requireThat(
    !inv.missing.length && !outputs.base.skipped && !outputs.candidate.skipped,
    "unverified-candidate",
  );
  const emit = (tree: Tree, types: boolean) =>
    Object.fromEntries(Object.entries(tree).filter(([p]) => /\.d\.[cm]?ts$/.test(p) === types));
  const js = [outputs.base, outputs.candidate].map((o) => emit(o.emitted, false));
  const api = [outputs.base, outputs.candidate].map((o) => emit(o.emitted, true));
  if (p.kind === "D1") {
    requireThat(
      [outputs.base, outputs.candidate].every((o) => !o.findings.some((f) => f.tool === "types")) &&
        js.every((t) => Object.keys(t).length) &&
        api.every((t) => Object.keys(t).length) &&
        digest(js[0]) === digest(js[1]) &&
        digest(api[0]) === digest(api[1]),
      "runtime-or-public-declarations",
    );
  }
  return {
    passed: true,
    proof: {
      before: recorded,
      after: {
        tree: digest(candidate),
        inventory: inv.version,
        entryPoints: inv.entry,
        js: js.map(digest),
        api: api.map(digest),
        flag: p.flag,
      },
    },
  };
}
