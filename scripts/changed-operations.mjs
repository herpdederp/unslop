// Lists the conditions and calls that a refactor changed, for Unslop-guided generation.
// Reads code only. It never runs the project.
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import ts from "typescript";
import { isSource, parseSource } from "../dist/src/analysis/syntax.js";
import { LineError } from "../dist/src/core.js";
import { graph, project, testAsset, testFile } from "../dist/src/review/project.js";

const usage = `node scripts/changed-operations.mjs --repo DIR [--base REV] [--head REV ...] [--json]
  [--out operations.json] [--faults first-changes.json]

Lists each condition, call, loop and throw in the original code that a refactor changed, removed
or moved, in the order to test them. One that now runs in another function or under other
conditions has moved. That includes the first one after a new early return.
Each comes with small changes in the format of behavior --faults.
An operation is unprotected if its first change survives every test that reaches it and can run.
A new test should pass on the original and fail on every change listed. Where a change makes the
code throw, behavior needs an assertion that notices, such as expect(() => f(x)).not.toThrow(),
or await expect(f(x)).resolves.toBe(y) for async code.

--base defaults to HEAD, and --head to the working tree. With several --head values the list
covers all of them, without saying which version an operation came from.
--faults saves the first change of each operation, up to 32, and prints the behavior command that
tries them on the closest tests. The JSON includes reachable tests and batches for reruns. When a
batch reaches only some targets, its changes go in FILE.rerun-N.json alongside the --faults file.`;

const kinds = ["ordered comparison", "condition with several parts", "condition", "throw", "call"];
const boundary = new Map([
  ["<", "<="],
  ["<=", "<"],
  [">", ">="],
  [">=", ">"],
]);
const opposite = new Map([
  ["===", "!=="],
  ["!==", "==="],
  ["==", "!="],
  ["!=", "=="],
]);

// Ignore redundant grouping. The parser marks which accesses and calls still
// short-circuit, so we keep those marks when building the operation's shape.
function bare(n) {
  while (
    ts.isParenthesizedExpression(n) ||
    ts.isAsExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isNonNullExpression(n) ||
    ts.isTypeAssertionExpression(n)
  )
    n = n.expression;
  return n;
}
// Look through the same grouping and type annotations when inspecting how a value is used.
function enclosing(n) {
  let p = n.parent;
  while (bare(p) !== p) p = p.parent;
  return p;
}
function returnedLocal(declaration) {
  if (!ts.isIdentifier(declaration.name)) return false;
  const statement = declaration.parent.parent;
  if (!ts.isVariableStatement(statement)) return false;
  const statements = statement.parent.statements;
  const next = statements?.[statements.indexOf(statement) + 1];
  if (!next || !ts.isReturnStatement(next) || !next.expression) return false;
  const value = bare(next.expression);
  return ts.isIdentifier(value) && value.text === declaration.name.text;
}
const operator = (n) => (ts.isBinaryExpression(n) ? ts.tokenToString(n.operatorToken.kind) : undefined);
const isLogical = (n) => ["&&", "||", "??"].includes(operator(n));
const isNot = (n) => ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken;
const isCheck = (n) =>
  boundary.has(operator(n)) || opposite.has(operator(n)) || ["instanceof", "in"].includes(operator(n));
const isCondition = (n) => isLogical(n) || isNot(n) || isCheck(n);
const isCall = (n) =>
  ts.isNewExpression(n) ||
  (ts.isCallExpression(n) &&
    ![ts.SyntaxKind.SuperKeyword, ts.SyntaxKind.ImportKeyword].includes(n.expression.kind));
const isLoop = (n) => ts.isWhileStatement(n) || ts.isDoStatement(n) || ts.isForStatement(n);
const isJsx = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

// Describes what runs, so formatting, comments and types never count as a change. Outside a condition,
// a nested operation becomes a placeholder because it is listed on its own.
function shape(node, inCondition = false) {
  if (!node) return "";
  const n = bare(node);
  if (isJsx(n)) return "<jsx>";
  if (ts.isConditionalExpression(n) || (!inCondition && (isCondition(n) || isCall(n))))
    return "<" + ts.SyntaxKind[n.kind] + ">";
  if (ts.isFunctionLike(n)) {
    // Longer bodies hold operations of their own. A single returned value belongs to the call around it.
    const [only, ...rest] = n.body && ts.isBlock(n.body) ? n.body.statements : [];
    const single = only && !rest.length && ts.isReturnStatement(only) ? only.expression : undefined;
    const result = n.body && !ts.isBlock(n.body) ? n.body : single;
    const marks = [
      n.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) && "async",
      n.asteriskToken && "*",
    ];
    const inputs = n.parameters.filter((p) => p.name.text !== "this").map((p) => shape(p));
    const name = ts.isFunctionExpression(n) || !n.name ? "" : ts.SyntaxKind[n.kind] + shape(n.name);
    return (
      marks.filter(Boolean).join() + name + "(" + inputs.join() + ")=>" + (result ? shape(result) : "{}")
    );
  }
  if (ts.isParameter(n))
    return (
      (n.dotDotDotToken ? "..." : "") + shape(n.name) + (n.initializer ? "=" + shape(n.initializer) : "")
    );
  if (ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isNumericLiteral(n)) return n.text;
  if (ts.isRegularExpressionLiteral(n)) return "regexp:" + n.text;
  if (ts.isLiteralExpression(n) || ts.isTemplateLiteralToken(n)) return JSON.stringify(n.text);
  if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n))
    return ts.SyntaxKind[n.kind] + ts.tokenToString(n.operator) + shape(n.operand, inCondition);
  if (ts.isShorthandPropertyAssignment(n)) return n.name.text + ":" + n.name.text;
  if (ts.isPropertyAssignment(n))
    return (
      (ts.isComputedPropertyName(n.name) ? shape(n.name) : n.name.text) +
      ":" +
      shape(n.initializer, inCondition)
    );
  const parts = [];
  n.forEachChild((child) => {
    if (!ts.isTypeNode(child) || ts.isExpressionWithTypeArguments(child))
      parts.push(shape(child, inCondition));
  });
  return (ts.isOptionalChain(n) ? "chain:" : "") + ts.SyntaxKind[n.kind] + "(" + parts.join() + ")";
}
const lastOf = (statement) =>
  statement && ts.isBlock(statement) ? statement.statements.at(-1) : statement;
// A guard also depends on where it leads. Longer branches have operations of their own.
function exit(statement) {
  if (!statement) return "";
  const last = lastOf(statement);
  if (!last) return "{}";
  if (ts.isReturnStatement(last) || ts.isThrowStatement(last))
    return ts.SyntaxKind[last.kind] + shape(last.expression);
  return ts.isBreakOrContinueStatement(last) ? ts.SyntaxKind[last.kind] : "...";
}

const endsPath = (n) => n && (ts.isReturnStatement(n) || ts.isThrowStatement(n));
const isJump = (n) => endsPath(n) || ts.isBreakOrContinueStatement(n);
// Only later statements along this path can be skipped. Walking out one block at a time
// excludes sibling branches, exception handlers and finally blocks that still run.
function restAfter(n) {
  const jump = [n.thenStatement, n.elseStatement].map(lastOf).find((end) => end && isJump(end));
  if (!jump) return;
  const ranges = [];
  let loop;
  for (
    let child = n, scope = n.parent;
    scope && !ts.isFunctionLike(scope);
    child = scope, scope = scope.parent
  ) {
    if (scope.statements && child.end < scope.statements.end) {
      ranges.push([child.end, scope.statements.end]);
      // Include the value of an existing return, but nothing past it.
      if (endsPath(scope.statements.at(-1))) break;
    }
    if (ts.isTryStatement(scope)) {
      if (child === scope.tryBlock && scope.catchClause && ts.isThrowStatement(jump)) break;
      if (endsPath(lastOf(scope.finallyBlock))) break;
    }
    if (ts.isCaseBlock(scope)) {
      // A case can fall through to later statements, without evaluating their case expressions.
      const { clauses } = scope;
      for (let i = clauses.indexOf(child) + 1; i < clauses.length; i++) {
        const last = clauses[i - 1].statements.at(-1);
        if (last && isJump(last)) break;
        const { pos, end } = clauses[i].statements;
        if (pos < end) ranges.push([pos, end]);
      }
    }
    if (jump.label && ts.isLabeledStatement(scope) && scope.label.text === jump.label.text) break;
    if (!jump.label && ts.isBreakStatement(jump) && ts.isSwitchStatement(scope)) break;
    if (!ts.isIterationStatement(scope, false)) continue;
    if (!ts.isContinueStatement(jump)) {
      const test = ts.isForStatement(scope) ? scope.condition : scope.expression;
      loop ??= isLoop(scope) ? test : bare(test);
    }
    if (!jump.label && ts.isBreakOrContinueStatement(jump)) break;
  }
  return { ranges, loop: loop?.getStart() };
}

// Equal text gets the same number, so comparing long pieces of code stays cheap.
const numbers = new Map();
function numbered(text) {
  if (!numbers.has(text)) numbers.set(text, numbers.size);
  return numbers.get(text);
}

const topLevel = "module level";
// The nearest named function, or the module-level constant that holds an unnamed one.
function ownerOf(node) {
  for (let n = node.parent; n; n = n.parent) {
    const name = ts.isConstructorDeclaration(n) ? "constructor" : n.name?.text;
    if (!name) continue;
    if (ts.isClassElement(n) && ts.isFunctionLike(n) && n.parent.name)
      return n.parent.name.text + "." + name;
    const value = ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n) || ts.isPropertyDeclaration(n);
    const constant = ts.isVariableDeclaration(n) && ts.isSourceFile(n.parent.parent.parent);
    if (ts.isFunctionLike(value && n.initializer ? bare(n.initializer) : n) || constant) return name;
  }
  return topLevel;
}
// The smallest named or complete piece of code around an operation tells two identical ones apart.
function contextOf(node, known) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isIfStatement(n) || ts.isSwitchStatement(n) || isLoop(n)) return;
    const named = ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n) || ts.isJsxAttribute(n);
    if (!named && !ts.isStatement(n)) continue;
    if (!known.has(n)) known.set(n, numbered(shape(n, true)));
    return known.get(n);
  }
}

// The same calls in the same order can run on different paths. Match them
// within a branch first, then allow the move pass to pair them across branches.
const unguarded = { branch: -1, path: -1 };
function controlOf(node, known) {
  if (known.has(node)) return known.get(node);
  const p = node.parent;
  if (!p) return unguarded;
  let arm;
  if (ts.isFunctionLike(p)) {
    // A named helper has its own owner. An inline callback runs through
    // its caller, possibly under a guard, and can move to a different slot.
    if (!ts.isArrowFunction(p) && !ts.isFunctionExpression(p)) return unguarded;
    let fn = p;
    while (bare(fn.parent) === p) fn = fn.parent;
    const caller = ts.isJsxExpression(fn.parent) ? fn.parent.parent : fn.parent;
    if (isCall(caller)) {
      const slot = caller.arguments?.indexOf(fn) ?? -1;
      // A function called right where it's written runs in place.
      if (slot !== -1) arm = ["callback:" + slot, shape(caller.expression, true)];
    } else {
      // An event handler or a returned function runs later, if the code that sets it up ran.
      const named = !ts.isJsxAttribute(caller) && (p.name ?? caller.name)?.text;
      if (named || ts.isExportAssignment(caller)) return unguarded;
      arm = ["handler:" + shape(caller.left ?? caller.name, true), ""];
    }
  } else if (ts.isTryStatement(p))
    arm = [node === p.tryBlock ? "try" : node === p.catchClause ? "catch" : "finally", ""];
  else if (ts.isIfStatement(p) && node !== p.expression)
    arm = [node === p.thenStatement ? "then" : "else", shape(p.expression, true)];
  else if (ts.isConditionalExpression(p) && node !== p.condition)
    arm = [node === p.whenTrue ? "whenTrue" : "whenFalse", shape(p.condition, true)];
  else if (/^(?:&&|\|\||\?\?)=?$/.test(operator(p)) && node === p.right)
    arm = [operator(p), shape(p.left, true)];
  else if (ts.isCaseBlock(p))
    arm = ["case:" + shape(node.expression, true), shape(p.parent.expression, true)];
  else if ((isLoop(p) || ts.isForOfStatement(p) || ts.isForInStatement(p)) && node === p.statement)
    arm = [ts.SyntaxKind[p.kind], shape(ts.isForStatement(p) ? p.condition : p.expression, true)];
  const outer = controlOf(p, known);
  const control = arm
    ? {
        branch: numbered(JSON.stringify([outer.branch, arm[0]])),
        path: numbered(JSON.stringify([outer.path, ...arm])),
      }
    : outer;
  known.set(node, control);
  return control;
}

export function operations(path, text) {
  const file = parseSource(path, text);
  const found = [];
  const listed = new Set();
  const contexts = new Map();
  const controls = new Map();
  const lineOf = (offset) => file.getLineAndCharacterOfPosition(offset).line + 1;
  const source = (n) => n.getText(file);

  // behavior replaces text that occurs once on its line, so widen a repeated match to its parent.
  function edit(node, to) {
    const start = node.getStart(file);
    for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
      const at = n.getStart(file);
      const from = text.slice(at, n.end);
      const next = text.slice(at, start) + to + text.slice(node.end, n.end);
      // Code that doesn't parse can have an empty condition, and empty text matches everywhere.
      if (!from || from.length > 2048 || next.length > 2048) return;
      let matches = 0;
      for (let i = text.indexOf(from); i !== -1; i = text.indexOf(from, i + 1))
        if (lineOf(i) === lineOf(at)) matches++;
      if (matches === 1) return from === next ? undefined : { path, from, to: next, line: lineOf(at) };
    }
  }
  function callEdit(n) {
    const args = n.arguments ?? [];
    if (args.length) {
      const [previous, last] = [args.at(-2), args.at(-1)];
      const shorter = text.slice(n.getStart(file), previous?.end ?? last.getStart(file)) + ")";
      return edit(n, shorter);
    }
    const method = ts.isPropertyAccessExpression(n.expression) && n.expression.expression;
    return edit(n, method && method.kind !== ts.SyntaxKind.SuperKeyword ? source(method) : "undefined");
  }

  function condition(root, role, parent, rest) {
    const leaves = [],
      dropped = [],
      calls = [];
    (function split(node) {
      const n = bare(node);
      listed.add(n);
      if (isNot(n) && isCondition(bare(n.operand))) return split(n.operand);
      if (!isLogical(n)) return leaves.push(n);
      for (const [side, other] of [
        [n.left, n.right],
        [n.right, n.left],
      ]) {
        const inner = bare(side);
        if (isLogical(inner) || (isNot(inner) && isLogical(bare(inner.operand)))) continue;
        const rest = source(other);
        dropped.push(edit(n, rest.startsWith("{") ? "(" + rest + ")" : rest));
      }
      split(n.left);
      split(n.right);
    })(root);
    (function visit(n) {
      // The shape leaves these out, so their operations are listed on their own.
      if (ts.isFunctionLike(n) || ts.isConditionalExpression(n) || isJsx(n)) return;
      if (isCall(n)) {
        listed.add(n);
        if ((n.arguments?.length ?? 0) > 1) calls.push(callEdit(n));
      }
      n.forEachChild(visit);
    })(root);

    const loop = role === "loop",
      several = leaves.length > 1,
      limits = leaves.filter((n) => boundary.has(operator(n)));
    const compare = (n, op) => edit(n, source(n.left) + " " + op + " " + source(n.right));
    const force = (n, value) => (loop && value ? undefined : edit(n, String(value)));
    const changes = [];
    // Only a test that tries the limit itself and a value on each side of it catches all three.
    for (const n of limits) {
      const op = operator(n),
        inclusive = op.endsWith("=");
      changes.push(compare(n, boundary.get(op)));
      if (!loop) changes.push(compare(n, inclusive ? "===" : "!=="));
      if (!several) changes.push(force(n, inclusive));
    }
    if (several) {
      // A guard must matter as a whole, and each part must decide at least one case.
      const whole = role === "value" ? [] : [force(root, false)];
      if (role !== "value" && operator(bare(root)) === "||") whole.push(force(root, true));
      changes.push(...(limits.length ? [...dropped, ...whole] : [...whole, ...dropped]));
    } else if (!limits.length) {
      const [n] = leaves;
      if (opposite.has(operator(n))) changes.push(compare(n, opposite.get(operator(n))));
      changes.push(force(n, false), force(n, true));
    }
    const branches =
      role === "if"
        ? [exit(parent.thenStatement), exit(parent.elseStatement)]
        : role === "ternary"
          ? [shape(parent.whenTrue), shape(parent.whenFalse)]
          : [];
    add(
      root,
      limits.length ? 0 : several ? 1 : 2,
      [role, shape(root, true), ...branches],
      [...changes, ...calls],
      { rest },
    );
  }

  function choice(n) {
    const clauses = n.caseBlock.clauses;
    const cases = clauses.filter(ts.isCaseClause);
    add(
      n,
      1,
      [
        "switch",
        shape(n.expression, true),
        ...clauses.map((c) => shape(c.expression, true) + exit(c.statements.at(-1))),
      ],
      cases.map((c) => edit(c.expression, "Symbol()")),
      { code: "switch (" + source(n.expression) + ")" },
    );
  }

  function call(n) {
    let prefix = "";
    for (let p = enclosing(n); ; p = enclosing(p)) {
      if (ts.isAwaitExpression(p) || ts.isPrefixUnaryExpression(p) || ts.isTypeOfExpression(p))
        prefix += ts.SyntaxKind[p.kind] + (p.operator ?? "");
      else if (ts.isVoidExpression(p)) {
        // An expression statement already discards the value.
        if (!ts.isExpressionStatement(enclosing(p))) prefix += "void";
      } else {
        if (
          ts.isReturnStatement(p) ||
          ts.isArrowFunction(p) ||
          (ts.isVariableDeclaration(p) && returnedLocal(p))
        )
          prefix += "return";
        else if (ts.isThrowStatement(p) || ts.isExpressionStatement(p)) prefix += ts.SyntaxKind[p.kind];
        break;
      }
    }
    const parts = [n.expression, ...(n.arguments ?? [])].map((part) => shape(part));
    const optional = n.questionDotToken ? "?." : ts.isOptionalChain(n) ? "chain" : "";
    add(n, 4, [prefix, ts.SyntaxKind[n.kind], optional, ...parts], [callEdit(n)]);
  }

  function add(node, rank, identity, changes, { code = source(node), rest } = {}) {
    const start = node.getStart(file);
    // A call or logical expression already has its own operation. Keep for await and for...in
    // on that same operation, even when the iterable is parenthesized. A plain for...of
    // doesn't count, because moving its list into a variable changes nothing.
    const parent = enclosing(node);
    if ((ts.isForInStatement(parent) || parent.awaitModifier) && bare(parent.expression) === node)
      identity = [ts.SyntaxKind[parent.kind], ...identity];
    const seen = new Set();
    found.push({
      path,
      start,
      end: node.end,
      line: lineOf(start),
      owner: ownerOf(node),
      context: contextOf(node, contexts),
      control: controlOf(node, controls),
      rest,
      rank,
      code: code.replace(/\s+/g, " "),
      shape: numbered(identity.join("|")),
      changes: changes.filter((c) => {
        const key = JSON.stringify(c);
        return c && !seen.has(key) && seen.add(key);
      }),
    });
  }

  (function walk(n) {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return;
    if (ts.isIfStatement(n)) condition(n.expression, "if", n, restAfter(n));
    else if (ts.isConditionalExpression(n)) condition(n.condition, "ternary", n);
    else if (isLoop(n)) {
      const test = ts.isForStatement(n) ? n.condition : n.expression;
      if (test) condition(test, "loop", n);
    } else if (ts.isForOfStatement(n) || ts.isForInStatement(n)) {
      // What a loop goes through decides how often it runs.
      const items = bare(n.expression);
      if (!isCall(items) && !isCondition(items)) add(items, 2, [shape(items)], [edit(items, "[]")]);
    } else if (ts.isThrowStatement(n) && !isCall(bare(n.expression))) {
      // A guard covers the throw it ends with. Others, such as a rethrow, need a listing of their own.
      const p = ts.isBlock(n.parent) ? n.parent.parent : n.parent;
      if (!ts.isIfStatement(p) || ![p.thenStatement, p.elseStatement].map(lastOf).includes(n))
        add(n, 3, ["throw", shape(n.expression)], [edit(n, ";")]);
    } else if (ts.isSwitchStatement(n)) choice(n);
    else if (isCondition(n) && !listed.has(n)) condition(n, "value", n);
    else if (isCall(n) && !listed.has(n)) call(n);
    n.forEachChild(walk);
  })(file);
  return found;
}

// Pairs operations in order (a longest common subsequence). When the same check appears more than once,
// it prefers the copy whose surrounding code is also the same.
function align(before, after) {
  if (!before.length || !after.length) return [];
  // Use the exact guard to distinguish neighboring branches. When a guard
  // itself was rewritten, keep matching its unchanged body by branch alone.
  // Count distinct arms, not their calls. If two guards become identical
  // (or stop being identical), the surviving spelling is ambiguous.
  const arms = (ops) => Map.groupBy(new Set(ops.map((o) => o.control)), (c) => c.path);
  const from = arms(before),
    to = arms(after);
  const shared = new Set();
  for (const [path, group] of from) if (group.length === to.get(path)?.length) shared.add(path);
  const position = ({ control }) => (shared.has(control.path) ? control.path : control.branch);
  const weight = (a, b) =>
    a.shape === b.shape && position(a) === position(b) ? 1024 + Number(a.context === b.context) : 0;
  const pairs = [];
  let start = 0,
    m = before.length,
    n = after.length;
  while (start < m && start < n && weight(before[start], after[start]) > 1024)
    pairs.push([before[start], after[start++]]);
  while (m > start && n > start && weight(before[m - 1], after[n - 1]) > 1024)
    pairs.push([before[--m], after[--n]]);
  // Allocate only the unmatched rectangle, including its sentinel row and column.
  const width = n - start + 1;
  const cells = (m - start + 1) * width;
  if (m === start || n === start || cells > 1e7) return pairs;
  const best = new Uint32Array(cells);
  const index = (i, j) => (i - start) * width + (j - start);
  const at = (i, j) => best[index(i, j)];
  for (let i = m - 1; i >= start; i--)
    for (let j = n - 1; j >= start; j--) {
      const w = weight(before[i], after[j]);
      best[index(i, j)] = Math.max(at(i + 1, j), at(i, j + 1), w && at(i + 1, j + 1) + w);
    }
  for (let i = start, j = start; i < m && j < n;) {
    const w = weight(before[i], after[j]);
    if (w && at(i, j) === at(i + 1, j + 1) + w) pairs.push([before[i++], after[j++]]);
    else if (at(i, j) === at(i + 1, j)) i++;
    else j++;
  }
  return pairs;
}

// Returns the original operations that did not stay in the same function, each as changed or moved.
function affected(changes) {
  const usable = changes.filter(
    ({ path }) => isSource(path) && !testAsset(path) && !/\.(?:d|config)\.[cm]?[jt]s$/i.test(path),
  );
  const read = (key) => usable.flatMap((c) => (c[key] === undefined ? [] : operations(c.path, c[key])));
  const before = read("before"),
    after = read("after");
  const left = new Set(before),
    spare = new Set(after);
  const original = new Map();
  const pair = (from, to) => {
    for (const [a, b] of align(from ?? [], to ?? [])) {
      left.delete(a);
      spare.delete(b);
      original.set(b, a);
    }
  };
  const home = (o) => o.path + "\0" + o.owner;
  const now = Map.groupBy(after, home);
  const homes = Map.groupBy(before, home);
  for (const [key, group] of homes) pair(group, now.get(key));
  // A whole function can move to another file unchanged.
  const elsewhere = Map.groupBy(
    [...spare].filter((o) => o.owner !== topLevel && !homes.has(home(o))),
    (o) => o.owner,
  );
  for (const [key, group] of homes) if (!now.has(key)) pair(group, elsewhere.get(group[0].owner));
  // A new early exit decides whether the code after it runs. The first operation there stands for the rest,
  // or else whatever the loop around it goes through. An exit that replaces another is listed already.
  const next = (groups, gone) => (exit) => {
    const stayed = groups.get(home(exit)).filter((o) => !gone.has(o));
    const { ranges, loop } = exit.rest;
    return (
      stayed.find((o) => ranges.some(([start, end]) => o.start >= start && o.end <= end)) ??
      stayed.find((o) => o.start === loop)
    );
  };
  const replaced = [...left].filter((o) => o.rest).map(next(homes, left));
  const skipped = [...spare].filter((o) => o.rest).map(next(now, spare));
  const shapes = Map.groupBy(spare, (o) => o.shape);
  return [
    ...[...left].map((o) => ({ ...o, status: shapes.get(o.shape)?.pop() ? "moved" : "changed" })),
    ...new Set(skipped.map((o) => original.get(o)))
      .difference(new Set([undefined, ...replaced]))
      .values()
      .map((o) => ({ ...o, status: "moved" })),
  ];
}

export function listOperations(versions) {
  const listed = new Map();
  for (const changes of versions)
    for (const o of affected(changes)) {
      const key = [o.path, o.start, o.end].join("\0");
      if (listed.get(key)?.status !== "changed") listed.set(key, o);
    }
  const order = (a, b) =>
    Number(a.status === "moved") - Number(b.status === "moved") ||
    a.rank - b.rank ||
    a.path.localeCompare(b.path) ||
    a.start - b.start;
  return [...listed.values()].sort(order).map((o, i) => ({
    id: i + 1,
    path: o.path,
    line: o.line,
    function: o.owner,
    kind: kinds[o.rank],
    code: o.code,
    ...(versions.length === 1 && { status: o.status }),
    changes: o.changes,
  }));
}

// behavior looks for tests that import a file directly. Following imports also finds the ones that
// reach it through an index file. Returns the test files for each path, with the closest first.
function testsReaching({ repo, base }, paths) {
  const all = [...base.entries.keys()].filter(testFile);
  const links = {};
  const follow = (tests) => {
    try {
      return Object.assign(links, graph(repo, base, base, tests).links);
    } catch (error) {
      if (!(error instanceof LineError)) throw error;
    }
  };
  // One file that behavior can't read would hide every test, so leave out only the tests that need it.
  const tests = follow(all) ? all : all.filter((test) => follow([test]));
  const steps = new Map(paths.map((path) => [path, []]));
  for (const test of tests) {
    const seen = new Set([test]);
    for (let ring = [test], depth = 0; ring.length; depth++) {
      for (const path of ring) steps.get(path)?.push({ test, depth });
      ring = [...new Set(ring.flatMap((path) => links[path] ?? []))].filter((path) => !seen.has(path));
      for (const path of ring) seen.add(path);
    }
  }
  for (const found of steps.values())
    found.sort((a, b) => a.depth - b.depth || a.test.localeCompare(b.test));
  return { reaching: steps, unreadable: all.filter((test) => !tests.includes(test)) };
}

function behaviorCommand(repo, base, { files, targets, faults, limit }) {
  const args = [
    ...["--repo", repo, "--base", base, "--head", base],
    ...files.flatMap((path) => ["--file", path]),
    ...targets.flatMap((path) => ["--target", path]),
    ...["--faults", faults, "--limit", String(limit), "--execute"],
  ];
  // Dollar-prefixed route parameters are literal path components. Double
  // quotes would expand them in both PowerShell and POSIX shells.
  const quoted = args
    .map((arg) => {
      if (/^[\w./:@-]+$/.test(arg)) return arg;
      const apostrophe = process.platform === "win32" ? "''" : "'\\''";
      return "'" + arg.replaceAll("'", apostrophe) + "'";
    })
    .join(" ");
  return "node dist/src/cli.js behavior " + quoted;
}

// Saves the first changes and returns the commands that show which ones the existing tests miss.
function unprotected(original, list, { repo, faults, json, out }, save) {
  const first = list.operations.flatMap((o) => o.changes.slice(0, 1));
  const paths = [...new Set(first.map((c) => c.path))];
  const { reaching, unreadable } = testsReaching(original, paths);
  list.tests = Object.fromEntries([...reaching].map(([path, found]) => [path, found.map((t) => t.test)]));
  const untested = paths.filter((path) => !reaching.get(path).length);
  // One test file that behavior can't run spoils the whole result, and tests further away often need a
  // setup of their own. Start with each file's closest tests, taking turns at the 12 that behavior accepts.
  const turns = paths.flatMap((path) => {
    const found = reaching.get(path);
    return found.map((t, turn) => ({ path, test: t.test, turn, closest: t.depth === found[0].depth }));
  });
  turns.sort((a, b) => a.turn - b.turn);
  const tests = [...new Set(turns.filter((t) => t.closest).map((t) => t.test))].slice(0, 12);
  const byTest = Map.groupBy(turns, (t) => t.test);
  const reachable = (files) => new Set(files.flatMap((file) => byTest.get(file).map((t) => t.path)));
  const closest = reachable(tests);
  const usable = first.filter((c) => closest.has(c.path)).slice(0, 32);
  const notes = [
    untested.length && `behavior can't follow an import from any test to ${untested.join(", ")}.`,
    unreadable.length && `behavior can't read what these tests need: ${unreadable.join(", ")}.`,
  ].filter(Boolean);
  const nothing = "It can't show what protects these operations, so nothing was saved.";
  if (!usable.length) return [...notes, nothing].join("\n");
  // behavior validates every target and every saved change against the selected tests.
  // Reuse a fault file only when the whole set of reachable targets is the same.
  const saved = new Map();
  function batch(files) {
    const reached = reachable(files);
    const changes = usable.filter((c) => reached.has(c.path));
    const targets = [...new Set(changes.map((c) => c.path))];
    const key = JSON.stringify(targets);
    if (!saved.has(key)) {
      const name = saved.size ? `${faults}.rerun-${saved.size}.json` : faults;
      save(name, changes);
      saved.set(key, name);
    }
    return { files, targets, faults: saved.get(key), limit: changes.length };
  }
  const initial = batch(tests);
  const further = [...byTest.keys()].filter(
    (test) => !tests.includes(test) && byTest.get(test).some((t) => initial.targets.includes(t.path)),
  );
  list.reruns = [];
  for (let i = 0; i < further.length; i += 12) {
    const plan = batch(further.slice(i, i + 12));
    list.reruns.push({ ...plan, command: behaviorCommand(repo, list.base, plan) });
  }
  // When the full plan is available in JSON, keep the printed preview to one batch.
  const preview = (json || out) && list.reruns.length > 1;
  const next =
    further.slice(0, 12).join(", ") + (further.length > 12 ? ` and ${further.length - 12} more` : "");
  return [
    "Run this on the original code to see which changes the existing tests miss.",
    `It covers ${usable.length} of ${first.length} operations, with the closest ${tests.length} of ${byTest.size} test files that reach them.`,
    ...notes,
    "\n  " + behaviorCommand(repo, list.base, initial) + "\n",
    "- If oldBase doesn't pass, a test file can't run in behavior's setup. Run each one alone with --limit 0,",
    "  without --target and --faults, and leave out those that fail.",
    "- A change that survived passes all of these tests." +
      (further.length
        ? ` Before calling its operation unprotected, rerun it with\n  the tests further away, up to 12 at a time: ${next}.`
        : ""),
    ...(preview ? list.reruns.slice(0, 1) : list.reruns).map((plan) => "  " + plan.command),
    ...(preview ? [`  The JSON includes all ${list.reruns.length} commands under reruns.`] : []),
    "- Some tests never run in behavior's setup. A change that survives all the others still counts,",
    "  but coverage is partial, so name the test files that were left out.",
    "- A change that is inconclusive while oldBase passes usually made the tests crash or hang. An ordinary",
    "  run would catch that too. behavior prints the reason.",
  ].join("\n");
}

function main() {
  const text = { type: "string" },
    flag = { type: "boolean" };
  const { values: v } = parseArgs({
    options: {
      repo: text,
      base: text,
      head: { ...text, multiple: true },
      out: text,
      faults: text,
      json: flag,
      help: flag,
    },
  });
  if (v.help || !v.repo) return console.log(usage);
  const projects = (v.head ?? [undefined]).map((head) => project(v.repo, v.base ?? "HEAD", head));
  const omitted = new Set(projects.flatMap((p) => p.omitted));
  const list = {
    base: projects[0].base.version,
    operations: listOperations(projects.map((p) => p.changes)),
  };
  // Check the entire batch before creating the first file. Keep exclusive creation for races.
  const outputs = new Map();
  const save = (path, value) => {
    if (outputs.has(path) || existsSync(path)) throw new LineError("EEXIST: output already exists " + path);
    outputs.set(path, value);
  };
  const command = v.faults && list.operations.length && unprotected(projects[0], list, v, save);
  if (v.out) save(v.out, list);
  for (const [path, value] of outputs)
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  if (command && v.json) console.error(command);
  if (omitted.size) console.error("Not read: " + [...omitted].join(", "));
  if (v.json) return console.log(JSON.stringify(list, null, 2));
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  for (const o of list.operations) {
    const note = o.status === "moved" ? "  (moved)" : "";
    console.log(`${o.id}. ${o.path}:${o.line}  ${o.function}  ${o.kind}${note}\n   ${short(o.code, 100)}`);
    for (const c of o.changes) console.log(`     ${short(c.from, 60)}  →  ${short(c.to, 60)}`);
  }
  console.log(list.operations.length ? "" : "No condition or call in the original code changed.");
  if (command) console.log(command);
}
if (import.meta.main) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof LineError) && error.code !== "EEXIST") throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}
