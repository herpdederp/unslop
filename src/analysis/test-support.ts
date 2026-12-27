import ts from "typescript";
import type { Tree } from "../core.js";
import { assertion } from "./assertions.js";
import type { Change } from "./evidence.js";
import { aliasConfig, importedValue, runnerConfig, mayForward } from "./support-modules.js";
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
export type TestLookup = (
  targets: ReadonlySet<string>,
  purpose?: "setup" | "files",
) => {
  tests: Change[];
  paths: ReadonlySet<string>;
  incomplete?: boolean;
  uncertain?: (path: string) => void;
  caller?: (path: string) => void;
};
export function treeTests(before: Tree, after: Tree): TestLookup {
  return (_targets, purpose) => {
    const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
    const relevant = (path: string) =>
      purpose === "files"
        ? _targets.has(path)
        : purpose === "setup"
          ? runnerConfig(path)
          : aliasConfig(path) ||
            isTest(path) ||
            (isSource(path) && [before[path], after[path]].some((text) => text && mayForward(text)));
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

// Only swap a module outside test directories if its other code is unchanged.
// Protected assertion rewrites keep tables in the comparison. Local suite
// replay can also move literal data proven to feed tests on both sides.
export function supportShape(side: Side, path: string, text?: string, includeTables = false) {
  const omit = new Set<ts.Node>();
  let file: ts.SourceFile | undefined;
  for (const call of side.helpers.keys()) {
    file = call.getSourceFile();
    omit.add(ts.isExpressionStatement(call.parent) ? call.parent : call);
  }
  if (includeTables)
    for (const table of side.tables.values()) {
      file = table.getSourceFile();
      omit.add(table);
    }
  if (!file && text !== undefined) file = parseSource(path, text);
  return file && syntaxKey(file, omit);
}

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
  resolve: ReturnType<typeof importedValue<Target>>,
  phase: "prior" | "current",
  caller?: (path: string) => void,
) {
  const imports = new Map<ts.Node, Target>();
  for (const s of file.statements) {
    if (
      !ts.isImportDeclaration(s) ||
      !s.importClause ||
      s.importClause.isTypeOnly ||
      !ts.isStringLiteral(s.moduleSpecifier)
    )
      continue;
    const clause = s.importClause;
    const primary = clause.name && resolve(file.fileName, s.moduleSpecifier.text, "default");
    if (clause.name && primary) imports.set(clause, primary);
    const named = clause.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const spec of named.elements) {
      const target =
        !spec.isTypeOnly &&
        resolve(file.fileName, s.moduleSpecifier.text, (spec.propertyName ?? spec.name).text);
      if (target && !spec.isTypeOnly) imports.set(spec, target);
    }
  }
  if (!imports.size) return;
  function use(expr: ts.Expression, owner: ts.Node, table: boolean) {
    const id = tableExpression(expr);
    if (!ts.isIdentifier(id)) return;
    const binding = lexicalBinding(id);
    const target = binding && imports.get(binding);
    if (!binding || !target) return;
    if (table) {
      if (!(target.before?.table || target.after?.table) || !stableTable(binding)) return;
    } else if (!(target.before?.checks || target.after?.checks)) return;
    caller?.(file.fileName);
    const name = (n: ts.Node) => file.fileName + " > " + testScope(n);
    const registration = ts.isCallExpression(owner) ? testName(owner) : undefined;
    // A suite or a loop can hold several tests.
    const tests = new Set<string>();
    if (registration?.group === false) tests.add(name(owner));
    else
      visit(owner, (n) => {
        if (ts.isCallExpression(n) && testName(n)?.group === false) tests.add(name(n));
      });
    for (const scope of registration ? [name(owner)] : tests) target[phase].add(scope);
    if (phase === "current") for (const scope of tests) target.affected.add(scope);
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
  const sources = [...files, ...(extra?.tests ?? []).filter((f) => !paths.has(f.path))];
  function bindings(side: "before" | "after") {
    const present = new Set(available);
    for (const f of sources) if (f[side] === undefined) present.delete(f.path);
    return importedValue(targets, present, sources, side, extra?.uncertain);
  }
  const priorBindings = bindings("before"),
    currentBindings = bindings("after");
  function inspect(change: Source) {
    if (!isTest(change.path)) return;
    const parse = (text?: string, cached?: ts.SourceFile) =>
      text && /\bimport\b/.test(text) ? (cached ?? parseSource(change.path, text)) : undefined;
    const old = parse(change.before, change.old);
    const next = change.before === change.after ? old : parse(change.after, change.next);
    if (old) consumers(old, priorBindings, "prior", extra?.caller);
    if (next) consumers(next, currentBindings, "current", extra?.caller);
  }
  for (const change of sources) inspect(change);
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
