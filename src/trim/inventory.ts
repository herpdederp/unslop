import { posix } from "node:path";
import { z } from "zod";
import { covers, digest, filePath, unique, type Tree } from "../core.js";
import { imported, isSource, parseSource, resolveFrom } from "../analysis/syntax.js";
import type { Inventory, Policy } from "../policy.js";
import type { Guest } from "../worker/docker.js";

const names = z.array(z.object({ name: z.string(), line: z.int().nonnegative().optional() })).default([]);
export const knipReport = z.object({
  issues: z.array(
    z.object({
      file: z.string(),
      files: names,
      dependencies: names,
      devDependencies: names,
      optionalPeerDependencies: names,
      exports: names,
      types: names,
      unlisted: names,
      unresolved: names,
    }),
  ),
});
export type Graph = {
  tree: string;
  production: boolean;
  files: string[];
  dependencies: string[];
  exports: string[];
  unlisted: string[];
  unresolved: string[];
};
export function graph(tree: Tree, report: unknown, production = false): Graph {
  const { issues } = knipReport.parse(report);
  return {
    tree: digest(tree),
    production,
    files: unique(issues.flatMap((i) => i.files.map((f) => filePath.parse(f.name)))),
    dependencies: unique(
      issues.flatMap((i) =>
        [...i.dependencies, ...i.devDependencies, ...i.optionalPeerDependencies].map(
          (d) => i.file + "#" + d.name,
        ),
      ),
    ),
    exports: unique(issues.flatMap((i) => [...i.exports, ...i.types].map((e) => i.file + "#" + e.name))),
    unlisted: unique(issues.flatMap((i) => i.unlisted.map((u) => i.file + "#" + u.name))),
    unresolved: unique(issues.flatMap((i) => i.unresolved.map((u) => i.file + "#" + u.name))),
  };
}
export async function knip(guest: Guest, tree: Tree, p: Policy, production = false) {
  const inventory = p.risk.inventory;
  const entries = unique([
    ...inventory.entryPoints,
    ...Object.values(inventory.dynamic),
    ...(production ? [] : inventory.scripts),
  ]);
  const data = await guest.run({
    action: "knip",
    tree,
    tools: p.tools,
    config: tree["tsconfig.json"],
    entries,
    production,
    plugins: inventory.plugins,
  });
  return graph(tree, data, production);
}
export function inventory(tree: Tree, map: Inventory) {
  const all = Object.keys(tree);
  const entry = unique([...map.entryPoints, ...map.scripts, ...Object.values(map.dynamic)]);
  // Like every guard against a trim, match hidden names too. These are
  // built-in names, so letter case is no way around them.
  const ops = all.filter((path) =>
    covers(
      path,
      [
        "**/package.json",
        "**/.github/workflows/**",
        "**/Dockerfile*",
        "**/docker-compose*",
        "**/vercel.json",
        "**/{deploy,release,scripts,cron,jobs,codegen,config}/**",
        "**/*.{sql,graphql,html,sh,ps1,yml,yaml}",
      ],
      true,
    ),
  );
  const dependencies: Record<string, string[]> = {};
  const unknown: string[] = [];
  for (const path of all.filter(isSource)) {
    const imports = imported(parseSource(path, tree[path]!));
    dependencies[path] = imports.targets.map((d) => resolveFrom(tree, path, d) ?? d);
    if (imports.dynamic && !Object.hasOwn(map.names, path)) unknown.push(path);
  }
  return {
    entry,
    ops,
    dependencies,
    unknown,
    missing: entry.filter((p) => !Object.hasOwn(tree, p)),
    version: digest(map),
    tree: digest(tree),
  };
}
const escaped = (name: string) => name.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&");
export function mentions(text: string, name: string) {
  return new RegExp("(^|[^a-zA-Z0-9_$])" + escaped(name) + "($|[^a-zA-Z0-9_$])").test(text);
}
export function nameKeys(path: string, map: Inventory) {
  const base = posix.basename(path).replace(/\.[^.]+$/, "");
  return unique([path, path.replace(/\.[^.]+$/, ""), base, ...(map.names[path] ?? [])]);
}
export function incoming(tree: Tree, map: Inventory, paths: string[], symbols: string[]) {
  const inv = inventory(tree, map);
  const keys = unique([...symbols, ...paths.flatMap((p) => nameKeys(p, map))]);
  const live: string[] = [];
  const internal = new Set(paths);
  for (const [path, body] of Object.entries(tree)) {
    if (internal.has(path)) continue;
    if (inv.dependencies[path]?.some((p) => internal.has(p)) || keys.some((k) => mentions(body, k)))
      live.push(path);
  }
  return unique([...live, ...inv.unknown, ...inv.missing]);
}
export function exclusion(map: Inventory, files: string[], names: string[]) {
  const keys = unique([...files, ...names, ...files.flatMap((p) => nameKeys(p, map))]);
  const denied = [
    ...map.external,
    ...map.tools,
    ...Object.keys(map.exclusions),
    ...map.entryPoints,
    ...map.scripts,
    ...Object.values(map.dynamic),
    ...Object.keys(map.dynamic),
  ];
  return denied.find((item) => keys.some((key) => item === key || covers(key, [item])));
}
