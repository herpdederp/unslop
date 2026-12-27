import { sha256, unique, validTree, type Tree } from "../core.js";
import { packageArea } from "../analysis/counts.js";
import { exportNames, isSource, parseSource, productionSource } from "../analysis/syntax.js";
import { comparison, type Issue } from "./findings.js";
import { inventory, links, packageFile, projectConfig } from "./imports.js";
import { duplicates, sourceChecks, type Copy } from "./source.js";
import { lint } from "./lint.js";
import type { Snapshot } from "../review/project.js";

export const projectFile = (p: string) =>
  (isSource(p) || packageFile(p) || projectConfig(p)) &&
  !/(?:^|\/)(?:node_modules|coverage|\.next|\.yarn|\.pnpm|dist|build|vendor)\//.test(p);

function analyze(path: string, text: string, typed: boolean, changed: boolean) {
  const file = parseSource(path, text);
  if ("parseDiagnostics" in file && Array.isArray(file.parseDiagnostics) && file.parseDiagnostics.length)
    return;
  const module = {
    ...links(file),
    exports: exportNames(file).map(({ name, node }) => ({
      name,
      line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    })),
  };
  const product = productionSource(path);
  return {
    module,
    ...(product ? sourceChecks(file) : { issues: [], copies: [] }),
    diagnostics: product && changed ? lint(file, typed) : [],
  };
}

type Features = ReturnType<typeof analyze>;
// Retain only normalized identities, config and parsed facts. A change to
// one importer still needs both complete graphs. A second pass over the
// candidate can reuse every unchanged module, including failed parses.
function collect(
  source: Snapshot,
  other: Snapshot,
  entries: string[],
  typed: boolean,
  reuse?: { features: Map<string, Features>; identities: Tree; config: Tree },
) {
  const features = new Map<string, Features>(),
    modules = new Map<string, NonNullable<Features>["module"]>();
  const issues: Issue[] = [],
    diagnostics: Issue[] = [],
    copies: Copy[] = [],
    skipped: string[] = [],
    unreadable = [...source.unreadable];
  const identities: Tree = Object.create(null);
  const config: Tree = Object.create(null);
  const same = (path: string) => source.ids.get(path) === other.ids.get(path);
  const paths = [...source.ids.keys()].sort();
  const pending = reuse ? paths.filter((path) => !same(path)) : paths;
  for (const batch of source.batches(pending)) {
    for (const [path, body] of Object.entries(batch)) {
      identities[path] = sha256(body);
      if (!isSource(path)) {
        config[path] = body;
        continue;
      }
      // Different object IDs can still represent identical normalized text.
      const changed = !same(path) && (!other.ids.has(path) || body !== other.read(path));
      features.set(path, analyze(path, body, typed, changed));
    }
  }
  for (const path of paths) {
    if (reuse && same(path) && Object.hasOwn(reuse.identities, path)) {
      identities[path] = reuse.identities[path]!;
      if (isSource(path)) features.set(path, reuse.features.get(path));
      else config[path] = reuse.config[path]!;
    }
    if (!Object.hasOwn(identities, path)) {
      unreadable.push(path);
      continue;
    }
    if (!isSource(path)) continue;
    const data = features.get(path);
    if (!data) {
      skipped.push(path);
      continue;
    }
    modules.set(path, data.module);
    issues.push(...data.issues);
    copies.push(...data.copies);
    diagnostics.push(...data.diagnostics);
  }
  // Validate collisions across the entire revision, including batch boundaries.
  validTree(identities);
  const graph = inventory(config, modules, entries, unreadable, source.read);
  return {
    identities,
    config,
    features,
    graph,
    issues: issues.concat(graph.issues),
    diagnostics,
    copies,
    skipped: [...skipped, ...unreadable, ...graph.invalid],
  };
}

function relocations(before: Tree, after: Tree) {
  const removed = Map.groupBy(
    Object.keys(before).filter((p) => isSource(p) && !Object.hasOwn(after, p)),
    (p) => before[p],
  );
  const moves = new Map<string, string>();
  for (const path of Object.keys(after).sort()) {
    if (!isSource(path) || Object.hasOwn(before, path)) continue;
    const source = removed.get(after[path])?.pop();
    if (source) moves.set(source, path);
  }
  return moves;
}

type Unreadable = { base: string[]; head: string[] };
export function compareSources(
  before: Tree,
  after: Tree,
  entries: string[] = [],
  typed = false,
  unreadable: Unreadable = { base: [], head: [] },
) {
  const fromTree = (tree: Tree, skipped: string[]): Snapshot => ({
    ids: new Map(Object.entries(tree)),
    unreadable: skipped,
    batches: (paths) => [Object.fromEntries(paths.map((path) => [path, tree[path]!]))],
    read: (path) => tree[path]!,
  });
  return compareSnapshots(
    fromTree(before, unreadable.base),
    fromTree(after, unreadable.head),
    entries,
    typed,
  );
}

export function compareSnapshots(
  prior: Snapshot,
  current: Snapshot,
  entries: string[],
  typed = false,
  listInherited = false,
) {
  const base = collect(prior, current, entries, typed);
  const head = collect(current, prior, entries, typed, base);
  const before = base.identities,
    after = head.identities;
  const moves = relocations(before, after);
  const result = comparison(moves, listInherited);
  const warnings: string[] = [];
  const skipped = [...new Set([...base.skipped, ...head.skipped])].sort();
  if (skipped.length)
    warnings.push("Some files could not be read or parsed. Project-wide findings can miss their effects.");
  if (base.graph.dynamic || head.graph.dynamic)
    warnings.push("Computed imports can hide consumers. Check unused items against runtime entry points.");
  // A first consumer can reveal other exports of a previously unused file.
  // Keep those exports in the baseline without listing all of them on an
  // unused file or suppressing a genuinely new export.
  const formerlyUnused = new Map(
    base.issues.filter((i) => i.kind === "unused-file").map((i) => [moves.get(i.path) ?? i.path, i.path]),
  );
  for (const issue of head.issues) {
    if (issue.kind !== "unused-export") continue;
    const path = formerlyUnused.get(issue.path);
    if (path && base.features.get(path)?.module.exports.some((e) => e.name === issue.output))
      base.issues.push({ ...issue, path });
  }
  // Compare project-wide copy counts, rather than treating a moved function as
  // newly duplicated or depending on the first file visited.
  result.compare(
    "source",
    base.issues.concat(duplicates(base.copies)),
    head.issues.concat(duplicates(head.copies, base.copies)),
  );
  result.compare("typescript", base.diagnostics, head.diagnostics);
  for (const issue of result.added) {
    if (issue.kind === "unused-file" || issue.kind === "unused-export") {
      issue.related = base.graph.incoming
        .get(issue.path)
        ?.find(
          (site) =>
            (issue.kind === "unused-file" || site.name === issue.output || site.name === "*") &&
            before[site.path] !== after[site.path],
        );
    } else if (issue.kind === "unused-dependency") {
      issue.related = base.graph.packagesUsed
        .get(issue.path + "#" + issue.output)
        ?.find((site) => before[site.path] !== after[site.path]);
    }
  }
  const scope = (s: typeof base) => ({
    sources: s.features.size,
    entries: s.graph.entries,
    dynamic: s.graph.dynamic,
    skipped: unique(s.skipped).sort(),
  });
  const oldOwners = base.graph.owners,
    owners = head.graph.owners;
  // A failure limited to the base cannot hide a problem in the candidate. Its
  // older problems count as new because there is nothing to compare them with.
  return {
    ...result,
    identities: { base: before, head: after },
    areaOf: (path: string) => packageArea(path, Object.hasOwn(after, path) ? owners : oldOwners),
    warnings,
    unresolved: head.skipped,
    ungoverned: head.graph.ungoverned,
    scope: { base: scope(base), head: scope(head) },
  };
}
