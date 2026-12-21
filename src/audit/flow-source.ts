import { posix } from "node:path";
import ts from "typescript";
import type { Change } from "../analysis/evidence.js";
import { hookModulePaths } from "../analysis/hook-setup.js";
import { mockCall } from "../analysis/rstest.js";
import {
  exportNames,
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  syntaxKey,
  visit,
} from "../analysis/syntax.js";
import { digest, filePath, gitSha } from "../core.js";
import { git, readBlobs } from "../source.js";
import type { AuditCache } from "./cache.js";
import { blobSizes, maxBlob } from "./history.js";
import type { AuditProgress } from "./report.js";
import { productionSource } from "./review.js";

type Features = {
  imports: [string, string][];
  exports: string[];
  blocks: string[];
  mocks: number;
};

// One fingerprint per substantial function body. Normalize the names of
// parameters and locals by binding. Keep literals, property names, globals,
// shorthand keys and operator order. Never execute the audited code.
function fingerprint(body: ts.Block) {
  const fn = body.parent;
  if (!ts.isFunctionLike(fn) || body.statements.length < 3) return;
  const replacements = new Map<ts.Node, ts.Node>();
  const slots = new Map<ts.Node, ts.Node>();
  visit(body, (n) => {
    if (
      !ts.isIdentifier(n) ||
      ((ts.isPropertyAssignment(n.parent) ||
        ts.isPropertyAccessExpression(n.parent) ||
        ts.isMethodDeclaration(n.parent)) &&
        n.parent.name === n) ||
      ts.isShorthandPropertyAssignment(n.parent) ||
      ts.isTypeNode(n.parent)
    )
      return;
    const decl = lexicalBinding(n);
    if (
      !decl ||
      !(ts.isVariableDeclaration(decl) || ts.isParameter(decl)) ||
      !ts.isIdentifier(decl.name) ||
      decl.pos < fn.pos ||
      decl.end > fn.end
    )
      return;
    let slot = slots.get(decl);
    if (!slot) {
      slot = ts.factory.createStringLiteral("local-" + slots.size);
      slots.set(decl, slot);
    }
    replacements.set(n, slot);
  });
  return digest(syntaxKey(body, undefined, replacements));
}

function analyze(path: string, text: string): Features | null {
  if (text.startsWith("\u241fbase64:")) return null;
  const file = parseSource(path, text);
  if ((file as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics?.length)
    return null;
  const imports: Features["imports"] = [];
  const blocks: string[] = [];
  let mocks = 0;
  const product = productionSource(path),
    test = isTest(path);
  function add(spec: ts.Node | undefined, name: string) {
    if (spec && ts.isStringLiteralLike(spec) && /^\.\.?\//.test(spec.text)) imports.push([spec.text, name]);
  }
  visit(file, (n) => {
    if (ts.isImportDeclaration(n)) {
      const c = n.importClause,
        list = c?.namedBindings;
      if (c?.name) add(n.moduleSpecifier, "default");
      if (list && ts.isNamespaceImport(list)) add(n.moduleSpecifier, "*");
      if (list && ts.isNamedImports(list))
        for (const e of list.elements) add(n.moduleSpecifier, (e.propertyName ?? e.name).text);
    }
    if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      if (n.exportClause && ts.isNamedExports(n.exportClause)) {
        for (const e of n.exportClause.elements) add(n.moduleSpecifier, (e.propertyName ?? e.name).text);
      } else add(n.moduleSpecifier, "*");
    }
    if (ts.isCallExpression(n)) {
      if (test && mockCall(n)) mocks++;
      if (
        n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require" && !lexicalBinding(n.expression))
      )
        add(n.arguments[0], "*");
    }
    if (product && ts.isBlock(n)) {
      const key = fingerprint(n);
      if (key) blocks.push(key);
    }
  });
  return { imports, blocks, mocks, exports: exportNames(file).map((e) => e.name) };
}

// Only the first parent snapshot needs a tree scan. Subsequent landings
// replace changed paths. An unreadable source file makes negative conclusions
// about importers or prior copies unavailable until that file is readable.
export class FlowSources {
  private files = new Map<string, Features>();
  private unknown = new Set<string>();
  private copies = new Map<string, number>();
  private hits = 0;
  constructor(
    private readonly repo: string,
    private readonly included: (path: string) => boolean,
    private readonly namespace: string,
    private readonly cache?: AuditCache,
    private readonly progress?: AuditProgress,
  ) {}

  get missing() {
    return this.unknown.size;
  }
  mocks(path: string) {
    return this.files.get(path)?.mocks;
  }

  private features(path: string, text: string) {
    if (!this.cache) return analyze(path, text);
    this.hits++;
    return this.cache.derived([this.namespace, "source", path, digest(text)], () => {
      this.hits--;
      return analyze(path, text);
    });
  }

  private replace(path: string, info: Features | null | undefined, delta: Map<string, number>) {
    const count = (key: string, n: number) => delta.set(key, (delta.get(key) ?? 0) + n);
    for (const key of this.files.get(path)?.blocks ?? []) count(key, -1);
    this.files.delete(path);
    this.unknown.delete(path);
    if (info === null) this.unknown.add(path);
    if (!info) return;
    for (const key of info.blocks) count(key, 1);
    this.files.set(path, info);
  }

  private apply(delta: Map<string, number>) {
    let duplicates = 0;
    for (const [key, change] of delta) {
      const before = this.copies.get(key) ?? 0;
      const after = before + change;
      // Relocations do not create new copies. A batch of new identical
      // bodies counts once for each additional occurrence after the first.
      duplicates += Math.max(0, after - Math.max(1, before));
      if (after) this.copies.set(key, after);
      else this.copies.delete(key);
    }
    return duplicates;
  }

  reset(parent: string | null) {
    this.files.clear();
    this.unknown.clear();
    this.copies.clear();
    if (!parent) return;
    const base = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
    const names = new Map<string, string[]>();
    let total = 0,
      done = 0;
    this.hits = 0;
    const records = git(this.repo, [...base, "ls-tree", "-r", "--full-tree", "-z", gitSha.parse(parent)])
      .toString()
      .split("\0");
    for (const record of records) {
      if (!record) continue;
      const tab = record.indexOf("\t"),
        path = record.slice(tab + 1);
      if (!isSource(path) || !this.included(path)) continue;
      const [mode, kind, id] = record.slice(0, tab).split(" ");
      if (
        !filePath.safeParse(path).success ||
        !id ||
        kind !== "blob" ||
        (mode !== "100644" && mode !== "100755")
      ) {
        this.unknown.add(path);
        continue;
      }
      const paths = names.get(id) ?? [];
      paths.push(path);
      total++;
      names.set(id, paths);
    }
    if (!names.size) return;
    this.progress?.("source", 0, total, 0);
    const ids = [...names.keys()];
    const sizes = blobSizes(this.repo, ids);
    let bytes = 0,
      batch: string[] = [];
    const delta = new Map<string, number>();
    const flush = () => {
      if (!batch.length) return;
      for (const [id, text] of readBlobs(this.repo, batch, true))
        for (const path of names.get(id)!) {
          this.replace(path, this.features(path, text), delta);
          this.progress?.("source", ++done, total, this.hits);
        }
      bytes = 0;
      batch = [];
    };
    for (const id of ids) {
      const size = sizes.get(id);
      if (size === undefined || size > maxBlob) {
        for (const path of names.get(id)!) {
          this.unknown.add(path);
          this.progress?.("source", ++done, total, this.hits);
        }
        continue;
      }
      if (bytes + size > 24 * 1024 * 1024) flush();
      batch.push(id);
      bytes += size;
    }
    flush();
    this.apply(delta);
  }

  update(changes: Change[], skipped: { path: string }[], entries: ReadonlyMap<string, { after?: string }>) {
    const delta = new Map<string, number>();
    const incomplete = () => [...this.unknown].some(productionSource);
    const partial = incomplete();
    for (const { path, after } of changes)
      if (isSource(path) && this.included(path))
        this.replace(path, after === undefined ? undefined : this.features(path, after), delta);
    for (const { path } of skipped)
      if (isSource(path) && this.included(path))
        this.replace(path, entries.get(path)?.after ? null : undefined, delta);
    const count = this.apply(delta);
    return partial || incomplete() ? null : count;
  }

  // Resolve against the end snapshot, including importers unchanged since
  // before the selected period. A wildcard or ambiguous edge is inconclusive.
  exportStatus() {
    const named = new Map<string, Set<string>>();
    const uncertain = new Set<string>();
    for (const [from, info] of this.files) {
      for (const [spec, name] of info.imports) {
        const base = posix.join(posix.dirname(from), spec);
        const matches = [...hookModulePaths(base)].filter((path) => this.files.has(path) && path !== from);
        for (const path of matches) {
          if (name === "*" || matches.length !== 1) uncertain.add(path);
          else {
            const used = named.get(path) ?? new Set();
            used.add(name);
            named.set(path, used);
          }
        }
      }
    }
    return (path: string, name: string) => {
      if (this.unknown.has(path) || name.startsWith("* from ")) return "unknown";
      if (!this.files.get(path)?.exports.includes(name)) return "removed";
      if (named.get(path)?.has(name)) return "imported";
      return this.missing || uncertain.has(path) ? "unknown" : "noImporter";
    };
  }
}
