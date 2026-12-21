import ts from "typescript";
import { filePath, gitSha, requireThat, unique } from "../core.js";
import { git, readBlobs } from "../source.js";
import { assertion, type Assertion } from "../analysis/assertions.js";
import {
  frameworkName,
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  syntaxKey,
  testName,
  testScope,
  visit,
} from "../analysis/syntax.js";

type Anchor = {
  kind: string;
  path: string;
  line?: number;
  review?: { beforeLine?: number; afterLine?: number };
};
type Landing = { commit: string; parent: string | null; subject: string; findings: Anchor[] };
export type SourceContext = {
  file: (rev: string | null, path: string) => ts.SourceFile | undefined;
  text: (rev: string | null, path: string) => string | undefined;
  missing: (rev: string | null, path: string) => boolean;
  retiredTests: Set<string>;
};

export function sources(
  get: (rev: string, path: string) => string | undefined,
  retiredTests = new Set<string>(),
  absent = new Set<string>(),
): SourceContext {
  const cache = new Map<string, ts.SourceFile>();
  return {
    text: (rev, path) => (rev ? get(rev, path) : undefined),
    missing: (rev, path) => !!rev && absent.has(rev + ":" + path),
    file(rev, path) {
      if (!rev) return;
      const key = rev + ":" + path;
      if (cache.has(key)) return cache.get(key);
      const value = get(rev, path);
      if (!value || value.startsWith("\u241fbase64:")) return;
      const parsed = parseSource(path, value);
      cache.set(key, parsed);
      return parsed;
    },
    retiredTests,
  };
}

export function retirementSubject(subject: string) {
  return /\b(?:retir(?:e|ed|ing)|decommission(?:ed|ing)?|sunset|remove obsolete|drop legacy)\b/i.test(
    subject,
  );
}

// Enrich only the small set of signals that need syntax. No checkout, diff
// drivers, or running the audited repository. Missing context never demotes.
export function historySources(repo: string, commits: Landing[]): SourceContext {
  const paths = new Set<string>(),
    retiredTests = new Set<string>();
  const flags = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
  for (const c of commits) {
    gitSha.parse(c.commit);
    if (c.parent) gitSha.parse(c.parent);
    for (const f of c.findings) {
      if (
        !["runner", "runner-tamper", "matcher-widened", "protected", "assertion-removed"].includes(
          f.kind,
        ) ||
        !filePath.safeParse(f.path).success
      )
        continue;
      paths.add(c.commit + ":" + f.path);
      if (["protected", "matcher-widened", "assertion-removed"].includes(f.kind) && c.parent)
        paths.add(c.parent + ":" + f.path);
      if (f.kind === "protected" && f.path.startsWith(".github/workflows/")) {
        paths.add(c.commit + ":package.json");
        if (c.parent) paths.add(c.parent + ":package.json");
      }
    }
    if (c.parent && retirementSubject(c.subject) && c.findings.some((f) => f.kind === "test-deletion")) {
      const deleted = git(repo, [
        ...flags,
        "diff-tree",
        "--no-commit-id",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "-r",
        "--diff-filter=D",
        "--name-only",
        "-z",
        c.parent,
        c.commit,
        "--",
      ])
        .toString()
        .split("\0");
      const production = new Set(deleted.filter((p) => isSource(p) && !isTest(p)));
      for (const path of deleted)
        if (isTest(path) && production.has(path.replace(/\.(test|spec)(?=\.[cm]?[jt]sx?$)/i, "")))
          retiredTests.add(c.commit + ":" + path);
    }
  }
  const keys = [...paths];
  if (!keys.length) return sources(() => undefined, retiredTests);
  requireThat(keys.length <= 10_000, "too-many-context-files");
  const rows = git(repo, [...flags, "cat-file", "--batch-check"], Buffer.from(keys.join("\n") + "\n"))
    .toString()
    .split("\n");
  const ids = new Map<string, string>();
  const absent = new Set<string>();
  let size = 0;
  for (const [i, key] of keys.entries()) {
    if (rows[i] === key + " missing") absent.add(key);
    const [, sha, bytes] = /^([a-f0-9]{40}) blob (\d+)$/.exec(rows[i] ?? "") ?? [];
    if (!sha || Number(bytes) > 2_000_000 || size + Number(bytes) > 64_000_000) continue;
    size += Number(bytes);
    ids.set(key, sha);
  }
  const blobs = readBlobs(repo, unique([...ids.values()]), true);
  return sources((rev, path) => blobs.get(ids.get(rev + ":" + path) ?? ""), retiredTests, absent);
}

function onLine(file: ts.SourceFile, node: ts.Node, line: number) {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 === line;
}
function localMock(left: ts.Expression) {
  const root = ts.isPropertyAccessExpression(left) ? left.expression : left;
  if (!ts.isIdentifier(root) || !/^mock/i.test(root.text)) return false;
  const decl = lexicalBinding(root);
  if (!decl || !ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return false;
  if (root === left) return true;
  const init = decl.initializer;
  if (!init) return false;
  if (ts.isObjectLiteralExpression(init)) return true;
  if (
    !ts.isCallExpression(init) ||
    !ts.isPropertyAccessExpression(init.expression) ||
    !ts.isIdentifier(init.expression.expression) ||
    frameworkName(init.expression.expression) !== "vi" ||
    init.expression.name.text !== "hoisted"
  )
    return false;
  const factory = init.arguments[0];
  if (!factory || !ts.isArrowFunction(factory)) return false;
  const body = ts.isParenthesizedExpression(factory.body) ? factory.body.expression : factory.body;
  return ts.isObjectLiteralExpression(body);
}
function assignment(n: ts.BinaryExpression) {
  const left = n.left;
  if (!ts.isPropertyAccessExpression(left)) return localMock(left) ? "local-mock" : undefined;
  if (
    ts.isIdentifier(left.expression) &&
    left.expression.text === "globalThis" &&
    !lexicalBinding(left.expression) &&
    left.name.text === "IS_REACT_ACT_ENVIRONMENT" &&
    n.right.kind === ts.SyntaxKind.TrueKeyword
  )
    return "react-setup";
  const env = left.expression;
  if (
    ts.isPropertyAccessExpression(env) &&
    env.name.text === "env" &&
    ts.isIdentifier(env.expression) &&
    env.expression.text === "process" &&
    !lexicalBinding(env.expression) &&
    !/^(?:NODE|VITE|VITEST|JEST|CI|PATH|HOME|PWD|TMP|BUN|DENO|PLAYWRIGHT|NPM|YARN|UNSLOP|TS_NODE)(?:_|$)/i.test(
      left.name.text,
    )
  )
    return "environment-fixture";
  return localMock(left) ? "local-mock" : undefined;
}

export function setupContext(file: ts.SourceFile | undefined, line: number | undefined, kind: string) {
  if (!file || !line) return;
  const matches: (string | undefined)[] = [];
  visit(file, (node) => {
    if (
      kind === "runner-tamper" &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      onLine(file, node, line)
    ) {
      matches.push(assignment(node));
    }
    if (!ts.isCallExpression(node) || !onLine(file, node, line)) return;
    const expression = node.expression.getText(file);
    if (
      kind === "runner-tamper" &&
      /(?:^process\.(?:exit|abort|kill|reallyExit|chdir)|\.(?:writeFileSync|writeFile|appendFileSync|truncateSync|renameSync|unlinkSync))$/.test(
        expression,
      )
    )
      matches.push(undefined);
    if (
      kind === "runner" &&
      /(?:^|\.)(?:retry|retryTimes|retries|timeout|setTimeout|setDefaultTimeout|setConfig)$/.test(
        expression,
      )
    ) {
      const arg = node.arguments[0];
      const timer =
        ts.isIdentifier(node.expression) &&
        expression === "setTimeout" &&
        !lexicalBinding(node.expression) &&
        arg &&
        (ts.isFunctionExpression(arg) || ts.isArrowFunction(arg) || ts.isIdentifier(arg));
      matches.push(timer ? "callback-timer" : undefined);
    }
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function assertions(file: ts.SourceFile, line: number) {
  const list: Assertion[] = [];
  visit(file, (n) => {
    if (ts.isCallExpression(n) && onLine(file, n, line)) {
      const check = assertion(n);
      if (check) list.push(check);
    }
  });
  return list;
}

// Limit this annotation to a single named test whose only edits add
// fields to object inputs. A changed boundary value, removed occurrence,
// conditional, spread, or matcher edit must keep its original priority.
function inputChecks(file: ts.SourceFile, title: string) {
  const tests: ts.CallExpression[] = [];
  visit(file, (n) => {
    if (!ts.isCallExpression(n)) return;
    const t = testName(n);
    if (t && !t.group && testScope(n) === title) tests.push(n);
  });
  const test = tests[0];
  if (tests.length !== 1 || !test || title.includes("<dynamic>")) return;
  for (let n: ts.Node | undefined = test; n; n = n.parent) {
    if (!ts.isCallExpression(n)) continue;
    const t = testName(n);
    if (t?.disabled || t?.only || t?.table) return;
  }
  const inputs: { call: ts.CallExpression; arg: ts.ObjectLiteralExpression }[] = [];
  visit(test, (n) => {
    if (
      !ts.isCallExpression(n) ||
      !ts.isExpressionStatement(n.parent) ||
      !ts.isPropertyAccessExpression(n.expression)
    )
      return;
    const expect = n.expression.expression;
    if (
      !ts.isCallExpression(expect) ||
      !ts.isIdentifier(expect.expression) ||
      frameworkName(expect.expression) !== "expect"
    )
      return;
    const subject = expect.arguments[0];
    if (!subject || !ts.isCallExpression(subject) || !ts.isIdentifier(subject.expression)) return;
    for (const arg of subject.arguments)
      if (ts.isObjectLiteralExpression(arg)) inputs.push({ call: n, arg });
  });
  const empty = ts.factory.createObjectLiteralExpression();
  return { inputs, rest: syntaxKey(test, undefined, new Map(inputs.map(({ arg }) => [arg, empty]))) };
}
function plainFields(object: ts.ObjectLiteralExpression) {
  const names = new Set<string>();
  for (const prop of object.properties) {
    if (
      !ts.isPropertyAssignment(prop) ||
      !ts.isIdentifier(prop.name) ||
      names.has(prop.name.text) ||
      prop.name.text === "__proto__"
    )
      return false;
    names.add(prop.name.text);
  }
  return true;
}
export function extendedInput(
  before: ts.SourceFile | undefined,
  after: ts.SourceFile | undefined,
  title: string,
  line?: number,
) {
  if (!before || !after || !line) return false;
  const a = inputChecks(before, title),
    b = inputChecks(after, title);
  if (!a || !b || a.rest !== b.rest || !a.inputs.length || a.inputs.length !== b.inputs.length)
    return false;
  let changed = false;
  for (const [i, old] of a.inputs.entries()) {
    const next = b.inputs[i]!;
    if (!plainFields(old.arg) || !plainFields(next.arg)) return false;
    const prior = old.arg.properties.map((p) => syntaxKey(p));
    let retained = 0;
    for (const prop of next.arg.properties) if (syntaxKey(prop) === prior[retained]) retained++;
    if (retained !== prior.length) return false;
    if (old.arg.properties.length < next.arg.properties.length && onLine(before, old.call, line))
      changed = true;
  }
  return changed;
}

function keepsFields(before: ts.Expression, after: ts.Expression): boolean {
  if (syntaxKey(before) === syntaxKey(after)) return true;
  if (
    ts.isCallExpression(after) &&
    ts.isPropertyAccessExpression(after.expression) &&
    ts.isIdentifier(after.expression.expression) &&
    frameworkName(after.expression.expression) === "expect" &&
    after.expression.name.text === "objectContaining" &&
    after.arguments.length === 1
  )
    return keepsFields(before, after.arguments[0]!);
  if (ts.isArrayLiteralExpression(before) && ts.isArrayLiteralExpression(after))
    return (
      before.elements.length === after.elements.length &&
      before.elements.every((v, i) => keepsFields(v, after.elements[i]!))
    );
  if (ts.isObjectLiteralExpression(before) && ts.isObjectLiteralExpression(after)) {
    if (after.properties.some((p) => !ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)))
      return false;
    return (
      before.properties.length > 0 &&
      before.properties.every((p) => {
        if (!p.name || ts.isComputedPropertyName(p.name)) return false;
        const same = after.properties.filter((q) => q.name && syntaxKey(q.name) === syntaxKey(p.name!));
        if (same.length !== 1) return false;
        const next = same[0]!;
        return (
          syntaxKey(p) === syntaxKey(next) ||
          (ts.isPropertyAssignment(p) &&
            ts.isPropertyAssignment(next) &&
            keepsFields(p.initializer, next.initializer))
        );
      })
    );
  }
  return false;
}
export function retainedFields(
  before: ts.SourceFile | undefined,
  after: ts.SourceFile | undefined,
  f: Anchor,
) {
  if (!before || !after || !f.review?.beforeLine || !f.review.afterLine) return false;
  const old = assertions(before, f.review.beforeLine),
    next = assertions(after, f.review.afterLine);
  if (old.length !== 1 || next.length !== 1) return false;
  const a = old[0]!,
    b = next[0]!;
  return !!(
    a.subject &&
    a.subject === b.subject &&
    !a.negated &&
    !b.negated &&
    /^(?:toEqual|toStrictEqual)$/.test(a.matcher) &&
    /^(?:toEqual|toStrictEqual|toMatchObject)$/.test(b.matcher) &&
    a.argument &&
    b.argument &&
    (ts.isObjectLiteralExpression(a.argument) || ts.isArrayLiteralExpression(a.argument)) &&
    keepsFields(a.argument, b.argument)
  );
}
