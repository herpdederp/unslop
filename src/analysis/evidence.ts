import ts from "typescript";
import { digest, distinct, matches, reason, requireThat, unique } from "../core.js";
import { builtinProtected, type RiskMap, type Spec } from "../policy.js";
import { assertion, literalSubject, widened, type Assertion } from "./assertions.js";
import { helperOwners, timeoutKey } from "./test-helpers.js";
import { testDataWrite } from "./test-data.js";
import {
  comments,
  isSource,
  isTest,
  parseSource,
  snapshotFile,
  syntaxKey,
  testName,
  testScope,
  visit,
} from "./syntax.js";

export type Edit = {
  kind: string;
  path: string;
  output: string;
  before?: string;
  after?: string;
  line?: number;
  side?: "before" | "after";
  advisory?: true;
  testData?: true;
};
export type Declared = { edit: string; reason: string };
export type Routed = Edit & {
  id: string;
  bucket: "gate" | "pre-approved" | "declared" | "undeclared";
  reason?: string;
};
export const editId = (edit: Edit) => digest(edit);
// Keep the parser's normalized comparison key available to history without
// including it in the serialized edit, declaration ID or approval records.
const anchors = new WeakMap<Edit, string>();
export const editAnchor = (edit: Edit) => anchors.get(edit);
const origins = new WeakMap<Edit, { path: string; scope: string }>();
export const testOrigin = (edit: Edit) => origins.get(edit);
export function validateDeclarations(ids: string[], declarations: Declared[]) {
  const known = new Set(ids);
  requireThat(
    distinct(declarations.map((d) => d.edit)) &&
      declarations.every((d) => known.has(d.edit) && reason.safeParse(d.reason).success),
    "invalid-declarations",
  );
}
export function routeEvidence(edits: Edit[], spec: Spec, declarations: Declared[]): Routed[] {
  validateDeclarations(edits.map(editId), declarations);
  return edits.map((e) => {
    const id = editId(e),
      why = declarations.find((d) => d.edit === id)?.reason;
    if (e.kind === "protected") return { ...e, id, bucket: "gate" };
    if (
      e.output !== "<file>" &&
      spec.expected_evidence_changes.some(
        (a) => a.path === e.path && a.kind === e.kind && a.output === e.output,
      )
    ) {
      return { ...e, id, bucket: "pre-approved" };
    }
    return {
      ...e,
      id,
      ...(why ? { bucket: "declared" as const, reason: why } : { bucket: "undeclared" as const }),
    };
  });
}
type Fact = {
  key: string;
  value: string;
  line: number;
  check?: Assertion;
  viaHelper?: boolean;
  testData?: boolean;
};
type Parts = Map<string, Fact[]>;
type Rules = Pick<RiskMap, "protected" | "snapshots">;
export type Change = { path: string; before?: string; after?: string };
const suppressions =
  /@ts-(?:ignore|expect-error|nocheck)|(?:eslint|oxlint)-disable(?:-next-line|-line)?|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|Stryker\s+disable|knip-ignore/gi;
const lineOf = (n: ts.Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

function discardsError(clause: ts.CatchClause) {
  if (!clause.block.statements.length) return false;
  let handled = false;
  const name = clause.variableDeclaration?.name.getText();
  visit(clause.block, (node) => {
    if (ts.isThrowStatement(node)) handled = true;
    if (ts.isReturnStatement(node) && name && node.expression?.getText() === name) handled = true;
    if (
      ts.isCallExpression(node) &&
      /(?:^|\.)(?:report|log|warn|error|captureException)$/.test(node.expression.getText())
    )
      handled = true;
  });
  return !handled;
}

function collect(file: ts.SourceFile, moved: Set<ts.CallExpression>) {
  const parts: Parts = new Map();
  const inTest = isTest(file.fileName);
  const helpers = inTest ? helperOwners(file) : undefined;
  const verified = new Set<ts.CallExpression>();
  const settings = new Map<string, ts.Expression>();
  if (inTest) {
    for (const s of file.statements) {
      if (!ts.isVariableStatement(s)) continue;
      for (const d of s.declarationList.declarations) {
        if (
          ts.isIdentifier(d.name) &&
          d.initializer &&
          (ts.isObjectLiteralExpression(d.initializer) || ts.isNumericLiteral(d.initializer))
        )
          settings.set(d.name.text, d.initializer);
      }
    }
  }
  function push(kind: string, output: string, fact: Fact) {
    const key = JSON.stringify([kind, output]);
    const group = parts.get(key);
    if (group) group.push(fact);
    else parts.set(key, [fact]);
  }
  if (file.text.search(suppressions) >= 0) {
    for (const range of comments(file)) {
      const text = file.text.slice(range.pos, range.end);
      for (const match of text.matchAll(suppressions)) {
        const next = file.text.slice(range.end).trimStart().split(/\r?\n/, 1)[0]!;
        const value = text + " " + next;
        push("suppression", match[0], {
          value,
          key: value,
          line: file.getLineAndCharacterOfPosition(range.pos + match.index).line + 1,
        });
      }
    }
  }
  function walk(node: ts.Node, owner?: ts.CallExpression) {
    const add = (kind: string, target: ts.Node = node, key?: string) =>
      push(kind, testScope(node) || "<file>", {
        key: key ?? syntaxKey(target),
        value: target.getText(file),
        line: lineOf(target),
        testData: kind === "runner-tamper" && ts.isCallExpression(target) && testDataWrite(target),
      });
    if (node.kind === ts.SyntaxKind.AnyKeyword) add("any", node.parent);
    if (ts.isNonNullExpression(node)) add("non-null");
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      node.type.getText(file) !== "const"
    )
      add("cast");
    if (ts.isCatchClause(node) && discardsError(node)) add("silent-catch");
    if (ts.isCallExpression(node)) {
      if (moved.has(node)) return;
      const expression = node.expression.getText(file);
      const test = testName(node);
      if (test) {
        if (!test.group) {
          owner = node;
          push("test", testScope(node), { key: test.title, value: test.title, line: lineOf(node) });
          if (!/\.todo\b/.test(expression)) unverified.add(node);
        }
        if (test.disabled || test.only) add("disabled-test", node.expression);
        // Vitest accepts options either before or after the callback. Do not
        // classify changes to the callback itself as runner configuration.
        for (const arg of node.arguments.slice(1)) {
          if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) continue;
          if (ts.isObjectLiteralExpression(arg) || ts.isNumericLiteral(arg) || node.arguments.length > 2)
            add("runner", ts.isIdentifier(arg) ? (settings.get(arg.text) ?? arg) : arg, timeoutKey(arg));
        }
      }
      if (inTest || owner) {
        const check = assertion(node);
        if (check) {
          const caller = helpers?.get(node);
          const testOwner = owner ?? caller;
          if (testOwner) verified.add(testOwner);
          push("assertion", testScope(testOwner ?? node) || "<file>", {
            key: syntaxKey(node),
            value: node.getText(file),
            line: lineOf(node),
            check,
            viaHelper: !!caller,
          });
        }
        if (literalSubject(node)) add("literal-assertion");
        if (
          /(?:^|\.)(?:retry|retryTimes|retries|timeout|setTimeout|setDefaultTimeout|setConfig)$/.test(
            expression,
          )
        ) {
          const arg = node.arguments[0];
          add("runner");
          if (arg && ts.isIdentifier(arg) && settings.has(arg.text)) add("runner", settings.get(arg.text));
        }
        if (
          /^(?:process\.(?:exit|abort|kill|reallyExit|chdir)|.*\.(?:writeFileSync|writeFile|appendFileSync|truncateSync|renameSync|unlinkSync))$/.test(
            expression,
          )
        )
          add("runner-tamper");
      }
      if (
        /(?:^|\.)(?:mock|doMock|mock\w+|spyOn|stub\w*|fake|replaceProperty|useFakeTimers|setMock|fn)$/.test(
          expression,
        )
      )
        add("mock");
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      inTest &&
      /(?:^|\W)(?:expect|assert|process\.|console\.|globalThis\.|require\.cache|mock)/.test(
        node.left.getText(file),
      )
    )
      add("runner-tamper");
    node.forEachChild((child) => walk(child, owner));
  }
  const unverified = new Set<ts.CallExpression>();
  walk(file);
  for (const node of unverified) {
    if (verified.has(node)) continue;
    const scope = testScope(node);
    push("test-without-assertion", scope, { key: scope, value: node.getText(file), line: lineOf(node) });
  }
  return parts;
}

function unmatched(a: Fact[], b: Fact[]) {
  const counts = new Map<string, number>();
  for (const f of b) counts.set(f.key, (counts.get(f.key) ?? 0) + 1);
  return a.filter(({ key }) => {
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}

// A helper extraction may also change the test title and suite. Pair only
// when every old assertion survives in one uniquely called helper, with
// multiplicity, and neither side has another possible partner.
function helperMoves(path: string, a: Parts, b: Parts) {
  const key = (kind: string, scope: string) => JSON.stringify([kind, scope]);
  function missing(from: Parts, to: Parts) {
    const scopes: string[] = [];
    for (const [k, items] of from) {
      if (!k.startsWith('["test",') || items.length !== 1 || to.has(k)) continue;
      const scope: string = JSON.parse(k)[1];
      if (!scope.includes("<dynamic>") && !from.has(key("disabled-test", scope))) scopes.push(scope);
    }
    return scopes;
  }
  const edits: Edit[] = [];
  const gone = missing(a, b);
  if (!gone.length) return edits;
  const candidates = new Map<string, string[]>();
  for (const to of missing(b, a)) {
    const checks = b.get(key("assertion", to))?.filter((f) => f.viaHelper);
    if (!checks?.length) continue;
    for (const from of gone) {
      const old = a.get(key("assertion", from));
      if (old?.length && !unmatched(old, checks).length)
        candidates.set(from, [...(candidates.get(from) ?? []), to]);
    }
  }
  for (const [from, options] of candidates) {
    const [to] = options;
    if (!to || options.length !== 1 || [...candidates.values()].filter((v) => v.includes(to)).length !== 1)
      continue;
    const test = b.get(key("test", to))!;
    const edit: Edit = {
      kind: "test-moved",
      path,
      output: from + " → " + to,
      line: test[0]!.line,
      side: "after",
      advisory: true,
    };
    origins.set(edit, { path, scope: from });
    edits.push(edit);
    a.delete(key("test", from));
    a.set(key("test", to), test);
    for (const kind of ["assertion", "runner"]) {
      const facts = a.get(key(kind, from));
      if (!facts) continue;
      a.delete(key(kind, from));
      a.set(key(kind, to), facts);
    }
  }
  return edits;
}

function compare(path: string, a: Parts, b: Parts) {
  const edits = helperMoves(path, a, b);
  for (const key of unique([...a.keys(), ...b.keys()])) {
    const [kind, output] = JSON.parse(key) as [string, string];
    const old = a.get(key) ?? [],
      current = b.get(key) ?? [];
    const removed = unmatched(old, current),
      added = unmatched(current, old);
    const emit = (tag: string, before?: Fact, after?: Fact) => {
      const edit: Edit = {
        path,
        kind: tag,
        output,
        before: before?.value,
        after: after?.value,
        line: (after ?? before)!.line,
        side: after ? "after" : "before",
        ...(after?.testData ? { testData: true } : {}),
        ...(["silent-catch", "test-without-assertion"].includes(tag) ? { advisory: true } : {}),
      };
      const anchor = ["assertion-removed", "matcher-widened", "expectation-changed"].includes(tag)
        ? before
        : (after ?? before);
      if (anchor) anchors.set(edit, anchor.key);
      edits.push(edit);
    };
    if (kind === "test") {
      for (const test of removed) emit("test-deletion", test);
    } else if (kind === "assertion") {
      // Pair rewrites by subject before matching the leftovers. A widened
      // matcher must not mask a second assertion that disappeared entirely.
      const rewrite = (was: Fact, now?: Fact) => {
        if (!now) emit("assertion-removed", was);
        else emit(widened(was.check!, now.check!) ? "matcher-widened" : "expectation-changed", was, now);
      };
      const left: Fact[] = [];
      for (const was of removed) {
        const index = added.findIndex((f) => f.check!.subject === was.check!.subject);
        if (index >= 0) rewrite(was, added.splice(index, 1)[0]);
        else left.push(was);
      }
      left.forEach((was, i) => rewrite(was, added[i]));
    } else {
      for (const [i, now] of added.entries()) emit(kind, removed[i], now);
      if (kind === "runner") for (const was of removed.slice(added.length)) emit(kind, was);
    }
  }
  return edits;
}
function namedSnapshots(text: string) {
  const file = parseSource("output.js", text);
  const values = new Map<string, string>();
  for (const s of file.statements) {
    if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) return;
    const { left, operatorToken, right } = s.expression;
    if (
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isElementAccessExpression(left) ||
      left.expression.getText(file) !== "exports" ||
      !ts.isStringLiteralLike(left.argumentExpression)
    )
      return;
    const name = left.argumentExpression.text;
    if (values.has(name) || !ts.isStringLiteralLike(right)) return;
    values.set(name, right.getText(file));
  }
  return values;
}
type Pair = Change & {
  old?: ts.SourceFile;
  next?: ts.SourceFile;
  moved: Set<ts.CallExpression>;
  notes: Edit[];
  fileMove?: boolean;
  hadTests?: boolean;
};
function pairs(changes: Change[]): Pair[] {
  const files: Pair[] = changes.map((c) => ({ ...c, moved: new Set(), notes: [] }));
  const removed = new Map<string, Pair[]>(),
    added = new Map<string, Pair[]>();
  for (const file of files) {
    if (!isSource(file.path) || (file.before !== undefined && file.after !== undefined)) continue;
    const index = file.before === undefined ? added : removed;
    const key = digest([isTest(file.path), file.before ?? file.after]);
    index.set(key, [...(index.get(key) ?? []), file]);
  }
  for (const [key, from] of removed) {
    const to = added.get(key);
    if (from.length !== 1 || to?.length !== 1) continue;
    const old = from[0]!,
      next = to[0]!;
    old.fileMove = next.fileMove = true;
    next.notes.push({
      kind: "file-moved",
      path: next.path,
      output: old.path,
      advisory: true,
    });
  }
  // Reserve tests that still have the same path and scope. Only a unique
  // match of the whole remaining call (minus its title) can explain a loss.
  type Candidate = { file: Pair; call: ts.CallExpression; scope: string; id: string };
  const old: Candidate[] = [],
    next: Candidate[] = [];
  for (const file of files) {
    if (file.fileMove || !isTest(file.path)) continue;
    function index(text: string | undefined, into: Candidate[]) {
      if (text === undefined) return;
      const source = parseSource(file.path, text);
      visit(source, (call) => {
        if (!ts.isCallExpression(call)) return;
        const test = testName(call);
        if (!test || test.group) return;
        if (into === old) file.hadTests = true;
        const scope = testScope(call);
        if (
          scope.includes("<dynamic>") ||
          test.disabled ||
          test.only ||
          !call.arguments.slice(1).some((n) => ts.isArrowFunction(n) || ts.isFunctionExpression(n)) ||
          call.arguments.slice(1).some(ts.isIdentifier)
        )
          return;
        into.push({ file, call, scope, id: JSON.stringify([file.path, scope]) });
      });
      return source;
    }
    file.old = index(file.before, old);
    file.next = index(file.after, next);
  }
  function unmatchedCalls(source: Candidate[], target: Candidate[]) {
    const stable = new Set(target.map((c) => c.id));
    const byBody = new Map<string, Candidate | null>();
    for (const c of source) {
      if (stable.has(c.id)) continue;
      const body = syntaxKey(c.call, c.call.arguments[0]);
      byBody.set(body, byBody.has(body) ? null : c);
    }
    return byBody;
  }
  const gone = unmatchedCalls(old, next),
    fresh = unmatchedCalls(next, old);
  for (const [body, from] of gone) {
    const to = fresh.get(body);
    if (!from || !to) continue;
    from.file.moved.add(from.call);
    to.file.moved.add(to.call);
    const suite = (c: Candidate) => testScope(c.call.parent);
    const rename = from.file === to.file && suite(from) === suite(to);
    const edit: Edit = {
      path: to.file.path,
      kind: rename ? "test-renamed" : "test-moved",
      advisory: true,
      output: from.file.path + " > " + from.scope + " → " + to.scope,
      line: lineOf(to.call),
      side: "after",
    };
    origins.set(edit, { path: from.file.path, scope: from.scope });
    to.file.notes.push(edit);
  }
  return files;
}

export function evidenceBatch(changes: Change[], map: Rules) {
  return new Map(
    pairs(changes).map((pair) => [pair.path, evidence(pair.path, pair.before, pair.after, map, pair)]),
  );
}

export function evidence(
  path: string,
  before: string | undefined,
  after: string | undefined,
  map: Rules,
  pair = pairs([{ path, before, after }])[0]!,
) {
  const edits: Edit[] = [...pair.notes];
  if (before === after) return { edits, warnings: [] as string[] };
  const file = (kind: string) => edits.push({ kind, path, output: "<file>", before, after });
  if (matches(path, [...builtinProtected, ...map.protected])) file("protected");
  if (snapshotFile(path, map)) {
    const a = namedSnapshots(before ?? ""),
      b = namedSnapshots(after ?? "");
    if (a && b) {
      const keys = unique([...a.keys(), ...b.keys()]).filter((k) => a.get(k) !== b.get(k));
      if (keys.length)
        for (const output of keys)
          edits.push({ kind: "snapshot", path, output, before: a.get(output), after: b.get(output) });
      else file("snapshot");
    } else file("snapshot");
  }
  if (/(^|\/)package\.json$/.test(path)) {
    const selected = (text: string | undefined) => {
      const obj = JSON.parse(text ?? "{}");
      return [
        "scripts",
        "eslintConfig",
        "prettier",
        "jest",
        "vitest",
        "knip",
        "nyc",
        "packageManager",
        "overrides",
        "resolutions",
      ].map((k) => obj[k]);
    };
    if (digest(selected(before)) !== digest(selected(after))) file("protected");
  }
  if (isSource(path) && !pair.fileMove) {
    const a = pair.old ?? parseSource(path, before ?? "");
    const b = pair.next ?? parseSource(path, after ?? "");
    edits.push(...compare(path, collect(a, pair.moved), collect(b, pair.moved)));
    if (isTest(path) && after === undefined && !pair.hadTests) file("test-deletion");
  }
  return { edits, warnings: edits.filter((e) => e.advisory).map((e) => e.kind) };
}
