import { posix } from "node:path";
import ts from "typescript";
import type { Tree } from "../core.js";
import { assertion } from "./assertions.js";
import type { Change } from "./evidence.js";
import { hookModulePaths } from "./hook-setup.js";
import { parameterTable } from "./rstest.js";
import { returnedCall } from "./test-helpers.js";
import {
  exported,
  frameworkName,
  has,
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  syntaxKey,
  testName,
  testScope,
  visit,
} from "./syntax.js";
import { checkedIteration, literalTable, stableTable, tableExpression } from "./test-tables.js";

// The optional source supplies only context. It never adds a path to a diff,
// to the inventory of changed tests, or to the caller's declaration file.
export type TestLookup = (targets: ReadonlySet<string>) => {
  tests: Change[];
  paths: ReadonlySet<string>;
  incomplete?: boolean;
};
// This only shortlists source files to parse. Strings and comments alone
// can never establish that the named export was used.
export function relativeSpecifiers(text: string) {
  return [...text.matchAll(/["'](\.\.?\/[^"'\r\n]*)["']/g)].map((m) => m[1]!);
}
export function possibleImporter(targets: ReadonlySet<string>) {
  const stem = (path: string) => path.replace(/\.[cm]?[jt]sx?$/i, "");
  const wanted = new Set(
    [...targets].flatMap((path) => {
      const name = stem(path);
      return posix.basename(name) === "index" ? [name, posix.dirname(name)] : [name];
    }),
  );
  return (path: string, imports: string[]) => {
    const dir = posix.dirname(path);
    return imports.some((specifier) => wanted.has(stem(posix.join(dir, specifier).replace(/\/$/, ""))));
  };
}
export function treeTests(before: Tree, after: Tree): TestLookup {
  return (targets) => {
    const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
    const matches = possibleImporter(targets);
    const relevant = (path: string) =>
      isTest(path) &&
      (matches(path, relativeSpecifiers(before[path] ?? "")) ||
        (before[path] !== after[path] && matches(path, relativeSpecifiers(after[path] ?? ""))));
    return {
      paths,
      tests: [...paths].filter(relevant).map((path) => ({
        path,
        before: before[path],
        after: after[path],
      })),
    };
  };
}

type Source = Change & { old?: ts.SourceFile; next?: ts.SourceFile; fileMove?: boolean };
type Value = { table?: ts.ArrayLiteralExpression; checks?: ts.CallExpression[]; key: string };
type Target = {
  before?: Value;
  after?: Value;
  prior: Set<string>;
  current: Set<string>;
  affected: Set<string>;
};
type Side = { helpers: Map<ts.CallExpression, string>; tables: Map<string, ts.ArrayLiteralExpression> };
export type TestSupport = {
  before: Side;
  after: Side;
  callers: Map<string, string[]>;
  prior: Map<string, Set<string>>;
  affected: Set<string>;
};
function side(): Side {
  return { helpers: new Map(), tables: new Map() };
}

function helperChecks(fn: ts.FunctionLikeDeclaration, direct = true): ts.CallExpression[] | undefined {
  if (!fn.body) return;
  const checks: ts.CallExpression[] = [];
  function walk(node: ts.Node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && assertion(node)) {
      let root = node.expression;
      while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
      // An invariant in ordinary application code can legitimately use
      // node:assert. Require a testing API outside the test directories.
      if (
        isTest(fn.getSourceFile().fileName) ||
        (ts.isIdentifier(root) && /^(expect|expectTypeOf)$/.test(frameworkName(root)))
      )
        checks.push(node);
    }
    node.forEachChild(walk);
  }
  walk(fn.body);
  if (checks.length) return checks;
  // An exported wrapper can delegate its complete check to one local
  // implementation. Merely defining a second function proves nothing.
  if (!direct) return;
  const step = returnedCall(fn.body);
  if (!step || !ts.isIdentifier(step.call.expression)) return;
  const callee = lexicalBinding(step.call.expression);
  if (
    !callee ||
    !ts.isFunctionDeclaration(callee) ||
    !ts.isSourceFile(callee.parent) ||
    callee.asteriskToken ||
    (!step.joined && has(callee, ts.SyntaxKind.AsyncKeyword))
  )
    return;
  return helperChecks(callee, false);
}

function values(file: ts.SourceFile) {
  const result = new Map<string, Value>();
  const possibleHelper = isTest(file.fileName) || file.text.includes("expect");
  function add(
    name: string,
    node: ts.FunctionDeclaration | ts.Expression,
    binding?: ts.VariableDeclaration,
  ) {
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
      if (!possibleHelper) return;
      const checks = helperChecks(node);
      if (checks)
        result.set(name, {
          checks,
          key: JSON.stringify([syntaxKey(node), checks.map((c) => syntaxKey(c))]),
        });
    } else if (ts.isArrayLiteralExpression(node) && (!binding || stableTable(binding))) {
      const table = literalTable(node);
      if (table) result.set(name, { table, key: syntaxKey(table) });
    }
  }
  function local(name: string, id: ts.Identifier) {
    const decl = lexicalBinding(id);
    if (decl && ts.isFunctionDeclaration(decl)) add(name, decl);
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const &&
      decl.initializer
    )
      add(name, tableExpression(decl.initializer), decl);
  }
  for (const s of file.statements) {
    if (ts.isExportAssignment(s) && !s.isExportEquals) {
      const value = tableExpression(s.expression);
      if (ts.isIdentifier(value)) local("default", value);
      else add("default", value);
    }
    if (
      ts.isExportDeclaration(s) &&
      !s.isTypeOnly &&
      !s.moduleSpecifier &&
      s.exportClause &&
      ts.isNamedExports(s.exportClause)
    )
      for (const spec of s.exportClause.elements) {
        const id = spec.propertyName ?? spec.name;
        if (!spec.isTypeOnly && ts.isIdentifier(id)) local(spec.name.text, id);
      }
    if (!exported(s)) continue;
    if (ts.isFunctionDeclaration(s)) {
      const name = has(s, ts.SyntaxKind.DefaultKeyword) ? "default" : s.name?.text;
      if (name) add(name, s);
    }
    if (ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const)
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer) add(d.name.text, tableExpression(d.initializer), d);
  }
  return result;
}

type Targets = Map<string, Map<string, Target>>;
function consumers(
  file: ts.SourceFile,
  targets: Targets,
  paths: ReadonlySet<string>,
  phase: "prior" | "current",
) {
  const imports = new Map<ts.Node, Target>();
  for (const s of file.statements) {
    if (
      !ts.isImportDeclaration(s) ||
      !s.importClause ||
      s.importClause.isTypeOnly ||
      !ts.isStringLiteral(s.moduleSpecifier) ||
      !/^\.\.?\//.test(s.moduleSpecifier.text)
    )
      continue;
    const base = posix.join(posix.dirname(file.fileName), s.moduleSpecifier.text);
    const candidates = [...hookModulePaths(base)].filter((p) => paths.has(p) || targets.has(p));
    if (candidates.length !== 1) continue;
    const exports = targets.get(candidates[0]!);
    if (!exports) continue;
    const clause = s.importClause;
    const primary = exports.get("default");
    if (clause.name && primary) imports.set(clause, primary);
    const named = clause.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const spec of named.elements) {
      const target = exports.get((spec.propertyName ?? spec.name).text);
      if (target && !spec.isTypeOnly) imports.set(spec, target);
    }
  }
  if (!imports.size) return;
  function use(expr: ts.Expression, owner: ts.CallExpression, table: boolean) {
    const id = tableExpression(expr);
    if (!ts.isIdentifier(id)) return;
    const binding = lexicalBinding(id);
    const target = binding && imports.get(binding);
    if (!binding || !target) return;
    if (table) {
      if (!(target.before?.table || target.after?.table) || !stableTable(binding)) return;
    } else if (!(target.before?.checks || target.after?.checks)) return;
    target[phase].add(file.fileName + " > " + testScope(owner));
    if (phase !== "current") return;
    const affected = target.affected;
    if (testName(owner)?.group)
      visit(owner, (n) => {
        if (ts.isCallExpression(n) && testName(n)?.group === false)
          affected.add(file.fileName + " > " + testScope(n));
      });
    else affected.add(file.fileName + " > " + testScope(owner));
  }
  function walk(node: ts.Node, owner?: ts.CallExpression) {
    if (owner && ts.isFunctionLike(node) && node.parent !== owner) return;
    const each = checkedIteration(node, owner);
    if (each) use(each.source, each.owner, true);
    if (ts.isCallExpression(node)) {
      const test = testName(node);
      if (test) {
        const table = parameterTable(node);
        if (table) use(table.source, node, true);
        if (!test.group) {
          owner = node;
          const callback = node.arguments.at(-1);
          if (callback && node.arguments.length > 1) use(callback, node, false);
        }
      } else if (owner && !node.questionDotToken) use(node.expression, owner, false);
    }
    node.forEachChild((child) => walk(child, owner));
  }
  walk(file);
}

// Discover changed exports before looking up any other files. Count one
// assertion or table at its definition even when several tests consume it.
export function testSupport(files: Source[], lookup?: TestLookup) {
  const result = new Map<string, TestSupport>();
  const targets: Targets = new Map();
  for (const file of files) {
    if (
      !isSource(file.path) ||
      file.fileMove ||
      file.before === file.after ||
      ![file.before, file.after].some((s) => s && /\bexport\b/.test(s))
    )
      continue;
    const old = values((file.old ??= parseSource(file.path, file.before ?? "")));
    const next = values((file.next ??= parseSource(file.path, file.after ?? "")));
    for (const name of new Set([...old.keys(), ...next.keys()])) {
      const before = old.get(name),
        after = next.get(name);
      if (before?.key === after?.key) continue;
      let group = targets.get(file.path);
      if (!group) targets.set(file.path, (group = new Map()));
      group.set(name, { before, after, prior: new Set(), current: new Set(), affected: new Set() });
    }
  }
  if (!targets.size) return result;
  const extra = lookup?.(new Set(targets.keys()));
  const paths = new Set(files.map((f) => f.path));
  const available = extra ? new Set([...extra.paths, ...paths]) : paths;
  function inspect(change: Source) {
    if (!isTest(change.path)) return;
    const parse = (text?: string, cached?: ts.SourceFile) =>
      text && /\bimport\b/.test(text) ? (cached ?? parseSource(change.path, text)) : undefined;
    const old = parse(change.before, change.old);
    const next = change.before === change.after ? old : parse(change.after, change.next);
    if (old) consumers(old, targets, available, "prior");
    if (next) consumers(next, targets, available, "current");
  }
  for (const change of files) inspect(change);
  for (const change of extra?.tests ?? []) if (!paths.has(change.path)) inspect(change);
  for (const [path, exports] of targets) {
    const support: TestSupport = {
      before: side(),
      after: side(),
      callers: new Map(),
      prior: new Map(),
      affected: new Set(),
    };
    for (const [name, target] of exports) {
      const { before, after, prior, current } = target;
      for (const test of target.affected) support.affected.add(test);
      if (!prior.size || !current.size) continue;
      support.callers.set(name, [...current].sort());
      support.prior.set(name, prior);
      for (const check of before?.checks ?? []) support.before.helpers.set(check, name);
      for (const check of after?.checks ?? []) support.after.helpers.set(check, name);
      if (before?.table) support.before.tables.set(name, before.table);
      if (after?.table) support.after.tables.set(name, after.table);
    }
    if (support.affected.size || support.callers.size) result.set(path, support);
  }
  return result;
}
