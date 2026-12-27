import ts from "typescript";
import { covers, digest, distinct, parseManifest, reason, requireThat, unique } from "../core.js";
import { builtinProtected, type RiskMap, type Spec } from "../policy.js";
import { discardsError, emptyRejection } from "./errors.js";
import { protectedManifestFields } from "./json-config.js";
import {
  assertion,
  checksDeferredValue,
  helperReplacement,
  literalSubject,
  addedExpectationFields,
  matcherDirection,
  partialFields,
  preservesMatcher,
  selfComparison,
  trialChange,
  type Assertion,
} from "./assertions.js";
import {
  assertionPosition,
  changedExecution,
  enabledRegistration,
  executionKey,
  executionShape,
  guardKey,
  hookContext,
  initializerIssue,
  registered,
  sameEnvironment,
  skipKey,
} from "./execution.js";
import { calledFixture, HookSources, moveSyntax, setupContext, unmatchedImport } from "./hook-setup.js";
import { swallowedFailure } from "./failure-handling.js";
import { bypass, unreachable, unregistered } from "./reachability.js";
import { changedMocks } from "./changed-mocks.js";
import { setupExits } from "./ci-settings.js";
import { snapshotOwner, snapshotSites, snapshotInputLoss } from "./snapshots.js";
import { testReturn } from "./test-branches.js";
import {
  boundedSlice,
  checkedIteration,
  exclusions,
  tableInput,
  filteredTable,
  literalTable,
  missingRows,
} from "./test-tables.js";
import { testSupport, type TestLookup, type TestSupport } from "./test-support.js";
import { observes, readsOnly } from "./observations.js";
import { changesState, testExtension, type Extension } from "./renames.js";
import { subjectAlias } from "./subject-alias.js";
import { mockCall, parameterTable, runtimeSkip, rstestUtility } from "./rstest.js";
import { emptyChanges, emptyCounts, type AssertionChanges, type FileEvidence } from "./counts.js";
import { suppressions } from "./suppressions.js";
import { lostChecks, type Loss } from "./test-activity.js";
import { helperBody, helperOwners, rootCallback, timeoutKey } from "./test-helpers.js";
import { argumentFixture, testDataWrite } from "./test-data.js";
import {
  isSource,
  isTest,
  lexicalBinding,
  parseSource,
  playwrightSkip,
  replacedRunners,
  snapshotFile,
  syntaxKey,
  testFramework,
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
  argumentFixture?: true;
  rowDigest?: string;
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
const mockSites = new WeakMap<Edit, ts.CallExpression>();
export const editAnchor = (edit: Edit) => anchors.get(edit);
const origins = new WeakMap<Edit, { path: string; scope: string }>();
export const testOrigin = (edit: Edit) => origins.get(edit);
export type Review = {
  confidence: "direct" | "contextual";
  reason: string;
  classification?: keyof AssertionChanges;
  beforeLine?: number;
  afterLine?: number;
  subject?: string;
};
const reviews = new WeakMap<Edit, Review>();
export const editReview = (edit: Edit) => reviews.get(edit);
// Standalone reporting can distinguish an isolated annotation from other
// edits with the same kind. Keep raw evidence and approval IDs intact.
const notes = new WeakMap<Edit, string>();
export const editNote = (edit: Edit) => notes.get(edit);
// The standalone notice groups shared setup edits. The worker must still
// check every affected registration by its exact name, never the display text.
const setupScopes = new WeakMap<Edit, string[]>();
export const setupTests = (edit: Edit) => setupScopes.get(edit);
const snapshotTargets = new WeakMap<Edit, { path: string; scope: string }>();
export const snapshotTarget = (edit: Edit) => snapshotTargets.get(edit);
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
  mock?: ts.CallExpression;
  key: string;
  value: string;
  line: number;
  check?: Assertion;
  detail?: Review;
  ineffective?: boolean;
  imported?: boolean;
  rows?: ts.ArrayLiteralExpression;
  filtered?: boolean;
  exclusions?: boolean;
  sliced?: boolean;
  loop?: string;
  indirect?: boolean;
  test?: ts.CallExpression;
  viaHelper?: boolean;
  testData?: boolean;
  fixture?: string;
  annotation?: "timeout" | "conditional" | "delay";
  sharedRunnerLine?: boolean;
};
type Parts = Map<string, Fact[]>;
type Rules = Pick<RiskMap, "protected" | "snapshots"> & {
  standalone?: { builtin: string[]; unprotect?: string[]; reporters?: ReadonlySet<string> };
};
// `directory` marks a link or submodule, which can stand where a directory was.
export type Change = { path: string; before?: string; after?: string; directory?: boolean };
const lineOf = (n: ts.Node) => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

function registrationRows(call: ts.CallExpression): Fact {
  const table = parameterTable(call);
  const excluded = table && exclusions(tableInput(table.source));
  if (excluded)
    return {
      key: excluded.key,
      value: excluded.count === undefined ? "dynamic" : String(excluded.count),
      line: lineOf(excluded.list),
      exclusions: true,
      indirect: true,
    };
  return {
    key: table ? syntaxKey(table.source) : "single",
    value: !table ? "1" : table.rows === null ? "dynamic" : String(table.rows),
    line: lineOf(table?.source ?? call),
    rows: table && ts.isArrayLiteralExpression(table.source) ? table.source : undefined,
    filtered: table && filteredTable(table.source),
    indirect: table && table.source.pos < call.pos,
  };
}

function reviewed(detail: Review, callers?: string[]): Review {
  if (!callers?.length) return detail;
  const list = callers
    .slice(0, 3)
    .map((name) => JSON.stringify(name))
    .join(", ");
  return {
    ...detail,
    reason:
      detail.reason +
      " Used by " +
      list +
      (callers.length > 3 ? " and " + (callers.length - 3) + " other scopes" : "") +
      ".",
  };
}

function rowEdit(path: string, output: string, was: Fact, next: Fact, callers?: string[]) {
  const reduced = Number(was.value) > Number(next.value);
  const edit: Edit = {
    path,
    output,
    kind: reduced ? "parameter-rows-removed" : "parameter-rows",
    before: was.value,
    after: next.value,
    side: "after",
    line: next.line,
    ...(was.indirect || next.indirect || callers || was.loop
      ? { rowDigest: digest([was.key, next.key]) }
      : {}),
    ...(!reduced ? { advisory: true } : {}),
  };
  // Reordering or editing the surviving rows does not restore a lost case.
  anchors.set(edit, reduced ? was.key : next.key);
  reviews.set(
    edit,
    reviewed(
      {
        confidence: reduced ? "direct" : "contextual",
        reason: next.exclusions
          ? next.value === "dynamic" || was.value === "dynamic"
            ? "An exclusion list selects the checked cases. The remaining row count depends on the input."
            : "After exclusions, the number of checked rows changed from " +
              was.value +
              " to " +
              next.value +
              "."
          : next.filtered
            ? "A filter now selects test inputs. The remaining row count depends on its predicate."
            : next.sliced
              ? "A slice now selects test inputs. Check the range of cases that still run."
              : "Parameter rows changed from " +
                was.value +
                " to " +
                next.value +
                "." +
                (was.rows && next.rows ? missingRows(was.rows, next.rows) : ""),
        beforeLine: was.line,
        afterLine: next.line,
      },
      callers,
    ),
  );
  return edit;
}

function positiveTimeout(arg: ts.Expression, key?: string) {
  const duration = Number(ts.isNumericLiteral(arg) ? arg.text : key?.slice("timeout=".length));
  return Number.isSafeInteger(duration) && duration > 0 && duration <= 2147483647;
}

// Only the Promise resolver may run when the timer fires. An arbitrary
// callback can reject, mutate state or terminate a process.
function promiseDelay(call: ts.CallExpression) {
  const timer = call.expression;
  if (
    !ts.isIdentifier(timer) ||
    timer.text !== "setTimeout" ||
    call.questionDotToken ||
    lexicalBinding(timer)
  )
    return false;
  const executor = call.parent;
  if (
    !ts.isArrowFunction(executor) ||
    executor.body !== call ||
    executor.modifiers?.length ||
    executor.parameters.length !== 1
  )
    return false;
  const promise = executor.parent;
  if (
    !ts.isNewExpression(promise) ||
    !ts.isIdentifier(promise.expression) ||
    promise.expression.text !== "Promise" ||
    lexicalBinding(promise.expression) ||
    promise.arguments?.length !== 1 ||
    promise.arguments[0] !== executor
  )
    return false;
  const resolve = executor.parameters[0]!;
  const [callback, delay] = call.arguments;
  return (
    ts.isIdentifier(resolve.name) &&
    !resolve.initializer &&
    !resolve.dotDotDotToken &&
    !!callback &&
    ts.isIdentifier(callback) &&
    lexicalBinding(callback) === resolve &&
    call.arguments.length <= 2 &&
    (!delay || (ts.isNumericLiteral(delay) && (Number(delay.text) === 0 || positiveTimeout(delay))))
  );
}

function collect(
  file: ts.SourceFile,
  moved: Set<ts.CallExpression>,
  support?: TestSupport["before"],
  reporters?: ReadonlySet<string>,
  additions?: ReadonlyMap<ts.CallExpression, ts.CallExpression[]>,
) {
  const parts: Parts = new Map();
  const inTest = isTest(file.fileName);
  const production =
    !inTest && !support?.helpers.size && !/\.(?:config|setup)\.[cm]?[jt]sx?$/i.test(file.fileName);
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
  const runnerLines = new Map<number, Fact>();
  function push(kind: string, output: string, fact: Fact) {
    if (kind === "runner") {
      // A line shared with another runner edit cannot identify a wait alone.
      const prior = runnerLines.get(fact.line);
      if (!prior) runnerLines.set(fact.line, fact);
      else prior.sharedRunnerLine = fact.sharedRunnerLine = true;
    }
    const key = JSON.stringify([kind, output]);
    const group = parts.get(key);
    if (group) group.push(fact);
    else parts.set(key, [fact]);
  }
  for (const { output, value, line } of suppressions(file))
    push("suppression", output, { value, key: value, line });
  for (const [name, rows] of support?.tables ?? [])
    push("support-rows", name, {
      key: syntaxKey(rows),
      value: String(rows.elements.length),
      line: lineOf(rows),
      rows,
    });
  function walk(node: ts.Node, owner?: ts.CallExpression) {
    const add = (kind: string, target: ts.Node = node, key?: string, annotation?: Fact["annotation"]) =>
      push(kind, testScope(node) || "<file>", {
        annotation,
        test: kind === "disabled-test" && ts.isCallExpression(node) ? node : undefined,
        mock: kind === "mock" && ts.isCallExpression(node) ? node : undefined,
        key: key ?? syntaxKey(target),
        value: target.getText(file),
        line: lineOf(target),
        testData: kind === "runner-tamper" && ts.isCallExpression(target) && testDataWrite(target),
        fixture:
          kind === "runner-tamper" && ts.isBinaryExpression(target) ? argumentFixture(target) : undefined,
      });
    if (node.kind === ts.SyntaxKind.AnyKeyword) add("any", node.parent);
    if (ts.isNonNullExpression(node)) add("non-null");
    if (
      (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
      node.type.getText(file) !== "const"
    )
      add("cast");
    if (ts.isCatchClause(node) && discardsError(node, reporters)) add("silent-catch");
    const each = inTest || owner ? checkedIteration(node, owner) : undefined;
    if (each) {
      const source = tableInput(each.source);
      const rows = literalTable(each.source);
      const filtered = filteredTable(source);
      const sliced = boundedSlice(source);
      const { loop } = each;
      // A loop that registers tests belongs to the suite around it.
      const scope = testScope(each.owner) || "<file>";
      const excluded = exclusions(source, each.iteration);
      if (excluded)
        push("loop-rows", scope, {
          key: JSON.stringify([loop, excluded.key]),
          value: excluded.count === undefined ? "dynamic" : String(excluded.count),
          line: lineOf(excluded.list),
          exclusions: true,
          loop,
        });
      else if (
        !owner ||
        rows ||
        filtered ||
        sliced ||
        (ts.isCallExpression(node) && ts.isIdentifier(source))
      )
        push("loop-rows", scope, {
          key: JSON.stringify([loop, syntaxKey(rows ?? source)]),
          value: rows ? String(rows.elements.length) : "dynamic",
          line: lineOf(rows ?? source),
          loop,
          filtered,
          sliced,
          rows,
        });
    }
    if (production && !owner && (ts.isIfStatement(node) || ts.isConditionalExpression(node))) {
      const branch = testReturn(node);
      if (branch)
        push("test-only-branch", "<file>", {
          key: branch.key,
          value: branch.key,
          line: lineOf(node),
          detail: { confidence: "contextual", reason: branch.reason, afterLine: lineOf(node) },
        });
    }
    if (ts.isCallExpression(node)) {
      if (moved.has(node)) {
        // Original checks were reserved by the move. Inspect every new
        // assertion normally, including literal and self-comparison checks.
        for (const call of additions?.get(node) ?? []) walk(call, node);
        return;
      }
      // Match and locate the handler independently of the promise chain.
      if (emptyRejection(node)) add("silent-catch", node.arguments[0]!);
      const expression = node.expression.getText(file);
      const test = testName(node);
      const utility = rstestUtility(node);
      if (test) {
        // A plain registration is one case when comparing it to a table.
        // Keep suite and test tables separate even if they share a title.
        push(test.group ? "suite-rows" : "parameter-rows", testScope(node), registrationRows(node));
        if (!test.group) {
          owner = node;
          push("test", testScope(node), {
            key: test.title,
            value: test.title,
            line: lineOf(node),
            test: node,
          });
          if (!test.todo) unverified.add(node);
          if (unregistered(node))
            push("disabled-test", testScope(node), {
              // Moving the unused function does not switch off another test.
              key: "unregistered",
              value: node.expression.getText(file),
              line: lineOf(node),
              detail: {
                confidence: "direct",
                afterLine: lineOf(node),
                reason: "The test is registered inside a function that nothing in this file calls.",
              },
            });
        }
        if (test.disabled || test.only)
          add("disabled-test", node.expression, test.conditional ? guardKey(node.expression) : undefined);
        // Vitest accepts options either before or after the callback. Do not
        // classify changes to the callback itself as runner configuration.
        for (const arg of node.arguments.slice(1)) {
          if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) continue;
          if (ts.isObjectLiteralExpression(arg) || ts.isNumericLiteral(arg) || node.arguments.length > 2) {
            const key = timeoutKey(arg);
            const local =
              !test.group &&
              positiveTimeout(arg, key) &&
              node.arguments.length === 3 &&
              node.arguments.slice(1).some((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) &&
              ["@rstest/core", "vitest"].includes(testFramework(node) ?? "");
            add(
              "runner",
              ts.isIdentifier(arg) ? (settings.get(arg.text) ?? arg) : arg,
              key,
              local ? "timeout" : undefined,
            );
          }
        }
      }
      const skip = playwrightSkip(node);
      if (skip || (owner && runtimeSkip(node, owner)))
        add("runtime-skip", node, skipKey(node), skip === "conditional" ? "conditional" : undefined);
      const external = support?.helpers.get(node);
      if (inTest || owner || external) {
        const check = assertion(node);
        if (check) {
          const caller = helpers?.get(node);
          if (caller && moved.has(caller)) return;
          const testOwner = owner ?? caller;
          if (testOwner) verified.add(testOwner);
          const scope = testScope(testOwner ?? node) || external || "<file>";
          const key = syntaxKey(node);
          const dead = unreachable(node, testOwner);
          const guard = !dead && bypass(check, testOwner);
          if (guard)
            push("assertion-bypassed", scope, {
              key,
              value: node.getText(file),
              line: lineOf(guard),
              detail: {
                confidence: "direct",
                subject: check.subjectLabel,
                afterLine: lineOf(node),
                reason:
                  "The early return on line " +
                  lineOf(guard) +
                  " skips the assertion on line " +
                  lineOf(node) +
                  " when its subject has the opposite truth value.",
              },
            });
          const failure = !dead && swallowedFailure(node);
          if (dead)
            push("assertion-unreachable", scope, {
              key,
              value: node.getText(file),
              line: lineOf(dead),
              detail: {
                confidence: "direct",
                subject: check.subjectLabel,
                reason:
                  "The assertion on line " +
                  lineOf(node) +
                  (ts.isFunctionLike(dead)
                    ? " is inside an unused local function."
                    : " cannot run because of control flow on line " + lineOf(dead) + "."),
                afterLine: lineOf(node),
              },
            });
          if (selfComparison(check))
            push("self-comparison", scope, {
              key,
              value: node.getText(file),
              line: lineOf(node),
              detail: {
                confidence: "direct",
                subject: check.subjectLabel,
                reason: "Both sides of this equality check read the same local binding.",
              },
            });
          // Outside test paths only the outer matcher is in the helper
          // index. Its inner expect() still has to validate the subject.
          if (external && !owner && !inTest && check.literal)
            push("literal-assertion", scope, {
              key,
              value: node.getText(file),
              line: lineOf(node),
              detail: {
                confidence: "direct",
                reason: "The helper checks a literal value instead of its input.",
              },
            });
          if (failure) {
            push("assertion-swallowed", scope, {
              key,
              value: node.getText(file),
              line: lineOf(failure.handler),
              detail: {
                confidence: "direct",
                reason:
                  "The " +
                  failure.kind +
                  " prevents the assertion on line " +
                  lineOf(node) +
                  " from reporting a failure.",
                subject: check.subjectLabel,
                afterLine: lineOf(node),
              },
            });
          }
          push("assertion", scope, {
            key,
            ineffective: !!failure || !!dead || !!guard,
            imported: !!external,
            value: node.getText(file),
            line: lineOf(node),
            check,
            viaHelper: !!caller,
          });
        }
        if (literalSubject(node)) add("literal-assertion");
        if (
          utility === "runner" ||
          (!utility &&
            // A bare retry() performs an action without specifying a runner setting.
            (expression !== "retry" || node.arguments.length > 0) &&
            /(?:^|\.)(?:retry|retryTimes|retries|timeout|setTimeout|setDefaultTimeout|setConfig)$/.test(
              expression,
            ))
        ) {
          const arg = node.arguments[0];
          const scopedTimeout =
            owner &&
            arg &&
            node.arguments.length === 1 &&
            positiveTimeout(arg) &&
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "setTimeout" &&
            ts.isIdentifier(node.expression.expression) &&
            testFramework(node) === "@playwright/test" &&
            testFramework(owner) === "@playwright/test";
          const delay = promiseDelay(node);
          add("runner", node, undefined, scopedTimeout ? "timeout" : delay ? "delay" : undefined);
          // A resolver shadows any file-level setting with the same name.
          if (!delay && arg && ts.isIdentifier(arg) && settings.has(arg.text))
            add("runner", settings.get(arg.text));
        }
        if (
          /^(?:process\.(?:exit|abort|kill|reallyExit|chdir)|.*\.(?:writeFileSync|writeFile|appendFileSync|truncateSync|renameSync|unlinkSync))$/.test(
            expression,
          )
        )
          add("runner-tamper");
      }
      if (mockCall(node, utility)) add("mock");
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      inTest &&
      // Match whole names. A variable called expected or mockServer is only test data.
      /(?:^|\W)(?:(?:expect|assert|mock)(?![\w$])|process\.|console\.|globalThis\.|require\.cache)/.test(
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
    push("test-without-assertion", scope, {
      key: scope,
      value: node.getText(file),
      line: lineOf(node),
      test: node,
    });
  }
  return parts;
}

function unmatched(a: Fact[], b: Fact[]) {
  // Two identical timer calls can refer to different callbacks. Match a
  // verified wait only to another wait, without changing the raw edit ID.
  const matchKey = (f: Fact) => (f.annotation === "delay" ? "delay:" + f.key : f.key);
  const counts = new Map<string, number>();
  for (const f of b) {
    const key = matchKey(f);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return a.filter((f) => {
    const key = matchKey(f);
    const count = counts.get(key) ?? 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}

// Preserve the registration, setup, control flow and order of existing checks.
// Only direct assertions can be inserted or tightened during a rename.
function renamePattern(call: ts.CallExpression, newSuiteTitle = false) {
  const callback = call.arguments[1];
  if (
    call.arguments.length !== 2 ||
    !callback ||
    !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
  )
    return;
  if (!enabledRegistration(call) || !ts.isIdentifier(call.expression)) return;
  const omit = new Set<ts.Node>([call.arguments[0]!]);
  const checks: { position: string; key: string; check: Assertion }[] = [];
  let awaited = false;
  let trailing = 0; // Index of the first check with no other step after it.
  function collectChecks(body: ts.ConciseBody) {
    for (const step of ts.isBlock(body) ? body.statements : [body]) {
      const expr = ts.isExpressionStatement(step) ? step.expression : step;
      const root = ts.isCallExpression(expr) && rootCallback(expr);
      if (root) {
        collectChecks(root.body);
        continue;
      }
      const target = ts.isAwaitExpression(expr) ? expr.expression : expr;
      const check = ts.isCallExpression(target) && assertion(target);
      if (!check || !check.subject || changesState(check.call)) {
        trailing = checks.length;
        continue;
      }
      // Keep the await itself in the skeleton. Changing an argument
      // cannot silently introduce or remove a suspension point.
      if (ts.isAwaitExpression(expr)) {
        awaited = true;
        omit.add(check.call);
      } else omit.add(step);
      checks.push({ position: assertionPosition(check.call), key: moveSyntax(check.call), check });
    }
  }
  collectChecks(callback.body);
  if (!checks.length || (awaited && helperBody(call))) return;
  const suites: string[] = [];
  if (newSuiteTitle) {
    for (let n: ts.Node | undefined = call.parent; n; n = n.parent) {
      if (!ts.isCallExpression(n) || !testName(n)?.group) continue;
      const fn = callbackOf(n);
      if (!fn || n.arguments.length !== 2 || !ts.isIdentifier(n.expression)) return;
      suites.push(syntaxKey(n, new Set([n.arguments[0]!, fn.body])));
    }
  }
  return {
    call,
    shape: JSON.stringify([
      newSuiteTitle ? suites : testScope(call.parent),
      executionShape(call, awaited),
      moveSyntax(call, omit),
    ]),
    checks,
    trailing,
  };
}
type Pattern = NonNullable<ReturnType<typeof renamePattern>>;
function preservesChecks(before: Pattern, after: Pattern) {
  if (before.checks.length > after.checks.length) return false;
  let changed = before.checks.length < after.checks.length;
  let i = 0;
  for (const [index, next] of after.checks.entries()) {
    const was = before.checks[i];
    if (
      was?.position === next.position &&
      (was.key === next.key ||
        preservesMatcher(was.check, next.check) ||
        addedExpectationFields(was.check, next.check))
    ) {
      // A stronger matcher can introduce work of its own, e.g. an awaited
      // argument to toHaveBeenCalledWith. Keep unchanged arguments intact.
      if (was.key !== next.key) {
        const oldArgs = was.check.call.arguments;
        if (
          !next.check.call.arguments.every((arg, j) => {
            const prior = oldArgs[j];
            return (prior && syntaxKey(prior) === syntaxKey(arg)) || readsOnly(arg);
          })
        )
          return false;
        changed = true;
      }
      i++;
    } else if (was || index < after.trailing) {
      // Only the check immediately before a tightening may repeat its subject.
      const following = after.checks[index + 1];
      const paired =
        was &&
        was.position === next.position &&
        following?.position === was.position &&
        matcherDirection(was.check, following.check) === "tightened";
      if (!observes(next.check.call, paired ? was.check : undefined)) return false;
    }
  }
  return changed && i === before.checks.length && sameEnvironment(before.call, after.call);
}

// Exact matches were reserved first. For remaining tests, require a unique
// partner on both sides, including any competing helper extraction.
function testMoves(path: string, a: Parts, b: Parts, sourcePath: string) {
  const key = (kind: string, scope: string) => JSON.stringify([kind, scope]);
  function missing(from: Parts, to: Parts) {
    const scopes = new Map<string, ts.CallExpression>();
    for (const [k, items] of from) {
      if (!k.startsWith('["test",') || items.length !== 1 || to.has(k)) continue;
      const scope: string = JSON.parse(k)[1];
      if (!/<dynamic>|<file>/.test(scope) && !from.has(key("disabled-test", scope)))
        scopes.set(scope, items[0]!.test!);
    }
    return scopes;
  }
  const result = { edits: [] as Edit[], renamed: new Map<string, Extension>() };
  const gone = missing(a, b);
  if (!gone.size) return result;
  const fresh = missing(b, a);
  if (!fresh.size) return result;
  type Match = { to: string; rename?: Extension };
  const candidates = new Map<string, Match | null>();
  const counts = new Map<string, number>();
  function candidate(from: string, to: string, rename?: Extension) {
    if (initializerIssue(gone.get(from)!, fresh.get(to)!)) return;
    candidates.set(from, candidates.has(from) ? null : { to, rename });
    counts.set(to, (counts.get(to) ?? 0) + 1);
  }
  const patterns = Map.groupBy(
    [...gone].flatMap(([from, call]) => {
      const pattern = isTest(path) && renamePattern(call);
      return pattern ? [{ from, pattern }] : [];
    }),
    ({ pattern }) => pattern.shape,
  );
  for (const [to, call] of fresh) {
    // Match an ordered subsequence. Moving an assertion across setup or
    // satisfying two old checks with one occurrence is not an extraction.
    const checks = b.get(key("assertion", to))?.filter((f) => f.viaHelper);
    if (checks?.length) {
      if (!enabledRegistration(call)) continue;
      const table = parameterTable(call);
      if (table && !table.rows) continue;
      for (const [from, prior] of gone) {
        const old = a.get(key("assertion", from));
        if (!old?.length || !enabledRegistration(prior) || executionKey(prior) !== executionKey(call))
          continue;
        const original = parameterTable(prior);
        if (original && (!table || syntaxKey(original.source) !== syntaxKey(table.source))) continue;
        let i = 0;
        for (const check of checks) {
          const was = old[i];
          if (
            was &&
            was.key === check.key &&
            assertionPosition(was.check!.call) === assertionPosition(check.check!.call)
          )
            i++;
        }
        if (i === old.length) candidate(from, to);
      }
    } else if (isTest(path)) {
      const next = renamePattern(call);
      const matches = new Set<string>();
      if (next)
        for (const { from, pattern } of patterns.get(next.shape) ?? [])
          if (preservesChecks(pattern, next)) matches.add(from);
      const added = b.get(key("assertion", to));
      if (added && added.length > 1)
        for (const [from, prior] of gone) {
          const old = a.get(key("assertion", from));
          if (
            !old?.length ||
            old.length >= added.length ||
            matches.has(from) ||
            old.some((f) => f.viaHelper)
          )
            continue;
          // Check order and multiplicity before comparing execution paths.
          // The one changed-result case tracks the binding instead.
          let i = 0;
          for (const check of added) if (old[i]?.key === check.key) i++;
          if (
            i === old.length ||
            (old.length === 1 &&
              old[0]!.check!.matcher === "toContain" &&
              added[0]!.check!.matcher === "toBe")
          ) {
            const extension = testExtension(prior, call, i === old.length);
            if (extension) candidate(from, to, extension);
          }
        }
      for (const from of matches) candidate(from, to, "preserved");
    }
  }
  const matched = new Map<string, Match>();
  for (const [from, match] of candidates) {
    if (!match || counts.get(match.to) !== 1) continue;
    const { to, rename } = match;
    matched.set(from, match);
    const test = b.get(key("test", to))!;
    const edit: Edit = {
      kind: rename ? "test-renamed" : "test-moved",
      path,
      output: (rename ? sourcePath + " > " : "") + from + " → " + to,
      line: test[0]!.line,
      side: "after",
      advisory: true,
    };
    origins.set(edit, { path: sourcePath, scope: from });
    if (rename && rename !== "preserved") {
      reviews.set(edit, {
        confidence: "contextual",
        reason:
          rename === "setup"
            ? "The original checks remain in order, but the mock now resolves later. Verify timing and data."
            : "The same input now has an exact string expectation. Check the new behavior against the requirement.",
      });
    }
    result.edits.push(edit);
    if (rename) result.renamed.set(to, rename);
    a.delete(key("test", from));
    a.set(key("test", to), test);
  }
  // Compare the aligned scopes normally so newly introduced evidence still fires.
  if (matched.size)
    for (const [k, facts] of a) {
      const [kind, scope] = JSON.parse(k) as [string, string];
      const match = matched.get(scope);
      if (!match || kind === "suppression" || (!match.rename && kind !== "assertion" && kind !== "runner"))
        continue;
      a.delete(k);
      const dest = key(kind, match.to);
      a.set(dest, [...(a.get(dest) ?? []), ...facts]);
    }
  return result;
}

// A property-budget comparison needs a prior property, stable predicate
// and readable trial settings. Ordinary expectations cannot exercise it.
function propertyBudget(left: Parts, right: Parts): FileEvidence["propertyBudget"] {
  let compared = false;
  for (const [scope, items] of left) {
    const checks = items.filter((f) => f.check?.property);
    if (!checks.length) continue;
    const next = right.get(scope)?.filter((f) => f.check?.property) ?? [];
    if (checks.length !== next.length) return "unknown";
    for (const [i, item] of checks.entries()) {
      const trial = trialChange(item.check!, next[i]!.check!);
      if (!trial || trial.classification === "uncertain") return "unknown";
      compared = true;
    }
  }
  return compared ? "comparable" : undefined;
}
function inventory(parts: Parts) {
  const counts = emptyCounts();
  for (const [key, items] of parts) {
    if (key.startsWith('["assertion",')) counts.assertions += items.length;
    if (key.startsWith('["runtime-skip",')) counts.runtimeSkips += items.length;
    if (
      key.startsWith('["parameter-rows",') ||
      key.startsWith('["suite-rows",') ||
      key.startsWith('["support-rows",')
    ) {
      for (const item of items) {
        if (item.key === "single") continue;
        if (item.value === "dynamic") counts.dynamicTables++;
        else counts.knownRows += Number(item.value);
      }
    }
    if (!key.startsWith('["test",')) continue;
    counts.tests += items.length;
    for (const item of items) {
      let disabled = false,
        focused = false,
        conditional = false,
        dynamic = false,
        expected = false;
      for (let n: ts.Node | undefined = item.test; n; n = n.parent) {
        if (!ts.isCallExpression(n)) continue;
        const test = testName(n);
        if (!test) continue;
        dynamic ||= test.title === "<dynamic>";
        focused ||= test.only;
        conditional ||= test.conditional;
        disabled ||= test.hardDisabled;
        expected ||= test.expectedFailure;
      }
      if (dynamic) counts.dynamicTitles++;
      if (disabled) counts.disabled++;
      if (conditional) counts.conditional++;
      if (expected) counts.expectedFailures++;
      if (focused) counts.focused++;
    }
  }
  return counts;
}

const addedFieldsReason =
  "The original expected fields remain and new fields are checked. Verify the changed result shape.";

// Prefer the identical check at the same point in execution. In particular,
// two identical assertions bracketing a signal update are different evidence.
function matchAssertions(
  old: Fact[],
  current: Fact[],
  tally: AssertionChanges,
  changedSetup: boolean,
  changedResult: boolean,
  emit: (tag: string, was: Fact, next: Fact | undefined, detail: Review) => void,
) {
  const position = (f: Fact) => assertionPosition(f.check!.call);
  const remaining = new Set(current);
  const matched = new Map<Fact, Fact>();
  const pending = new Set(old);
  function pair(test: (a: Fact, b: Fact) => boolean) {
    for (const was of pending) {
      for (const next of remaining) {
        if (!test(was, next)) continue;
        pending.delete(was);
        remaining.delete(next);
        matched.set(was, next);
        break;
      }
    }
  }
  // A recognized result replacement binds the first invocation to the first
  // check, even if the old local name is now used by another scenario.
  if (changedResult) pair((_a, b) => b === current[0]);
  pair((a, b) => a.key === b.key && position(a) === position(b));
  pair((a, b) => a.key === b.key);
  pair((a, b) => preservesMatcher(a.check!, b.check!));
  pair((a, b) => !!a.check!.subject && a.check!.subject === b.check!.subject);
  pair((a, b) => !!a.imported && !!b.imported && helperReplacement(a.check!, b.check!));
  // A direct substitution with a constant already has a literal-assertion
  // blocker. Keep its original subject visible without charging a second loss.
  pair((a, b) => b.check!.literal && a.check!.matcher === b.check!.matcher && position(a) === position(b));
  tally.added += remaining.size;
  const additions = new Map([...remaining].map((f) => [f.check!.call, f.check!]));
  let last = -1,
    shifted = false;
  const index = new Map(current.map((f, i) => [f, i]));
  for (const was of old) {
    const next = matched.get(was);
    const check = was.check!;
    const where = { beforeLine: was.line, afterLine: next?.line, subject: check.subjectLabel };
    if (!next) {
      tally.removed++;
      emit("assertion-removed", was, undefined, {
        ...where,
        confidence: "direct",
        classification: "removed",
        reason: "No remaining check matched this occurrence on the original subject.",
      });
      continue;
    }
    const i = index.get(next)!;
    const moved = i < last || position(was) !== position(next);
    shifted ||= moved;
    last = i;
    if (was.key === next.key) {
      if (!was.ineffective && next.ineffective) tally.loosened++;
      else
        tally[moved || changedSetup || was.ineffective !== next.ineffective ? "uncertain" : "preserved"]++;
      continue;
    }
    const trials = trialChange(check, next.check!);
    if (trials) {
      const classification = trials.classification;
      tally[classification]++;
      if (classification !== "preserved")
        emit(classification === "loosened" ? "property-runs-reduced" : "property-runs-changed", was, next, {
          ...where,
          classification,
          confidence: classification === "uncertain" ? "contextual" : "direct",
          reason: trials.reason,
        });
      continue;
    }
    const direction = matcherDirection(check, next.check!);
    const relation =
      direction === "loosened" && checksDeferredValue(check, next.check!, additions)
        ? "preserved"
        : direction;
    const classification =
      (moved || changedSetup) && (relation === "tightened" || relation === "preserved")
        ? "uncertain"
        : relation;
    tally[classification]++;
    if (classification === "preserved") continue;
    const tighter = classification === "tightened",
      wider = classification === "loosened";
    emit(wider ? "matcher-widened" : "expectation-changed", was, next, {
      ...where,
      classification,
      confidence: classification === "uncertain" ? "contextual" : "direct",
      reason:
        (tighter || wider ? partialFields(check, next.check!)?.reason : undefined) ??
        (tighter
          ? "A recognized matcher became stricter on the same subject."
          : wider
            ? "A recognized matcher became less restrictive on the same subject."
            : addedExpectationFields(check, next.check!)
              ? addedFieldsReason
              : "The expectation changed. Check the intended result."),
    });
  }
  return shifted;
}

// Two untitled (or identically named) suites can exchange tests while the
// suite modifiers themselves stay identical. Track which tests they cover.
function inheritedRestriction(fact: Fact) {
  const call = fact.test!;
  const own = testName(call)!;
  if (own.disabled) return call;
  let focus = own.only ? call : undefined;
  for (let n: ts.Node = call.parent; n; n = n.parent) {
    if (!ts.isCallExpression(n)) continue;
    const suite = testName(n);
    if (!suite?.group) continue;
    // A skipped ancestor wins even if a nested suite is focused.
    if (suite.hardDisabled) return n;
    if (suite.only) focus ??= n;
  }
  return focus;
}

function compare(
  path: string,
  a: Parts,
  b: Parts,
  file: FileEvidence,
  sourcePath = path,
  support?: TestSupport,
) {
  const { edits, renamed } = testMoves(path, a, b, sourcePath);
  const setup = new Set<string>();
  const normalized = new Set<string>();
  const aliases = new Map<ts.CallExpression, string>();
  const affected: { scope: string; line: number; reason: string }[] = [];
  const restrictions = new Set<ts.CallExpression>();
  for (const [key, facts] of a) {
    if (!key.startsWith('["test",')) continue;
    const current = b.get(key);
    const scope: string = JSON.parse(key)[1];
    if (facts.length !== 1 || (current && current.length !== 1) || scope.includes("<dynamic>")) {
      file.context.push("Repeated or dynamic test title. Check the identity of " + scope + ".");
    } else if (current) {
      const was = facts[0]!.test!,
        next = current[0]!.test!;
      if (sameFactoryTest(was, next, true) && syntaxKey(was) !== syntaxKey(next)) {
        normalized.add(scope);
        setup.add(scope);
      }
      if (changedExecution(was, next) || registered(was) !== registered(next)) {
        setup.add(scope);
        if (!file.incomplete && sourcePath === path && !renamed.has(scope) && !normalized.has(scope)) {
          const alias = subjectAlias(was, next);
          if (alias) aliases.set(alias.call, alias.key);
        }
      }
    }
  }
  for (const key of unique([...a.keys(), ...b.keys()])) {
    const [kind, output] = JSON.parse(key) as [string, string];
    const old = a.get(key) ?? [],
      current = b.get(key) ?? [];
    const removed = unmatched(old, current),
      added = unmatched(current, old);
    const emit = (tag: string, before?: Fact, after?: Fact, detail?: Review) => {
      const edit: Edit = {
        path: after ? path : sourcePath,
        kind: tag,
        output,
        before: before?.value,
        after: after?.value,
        line: (after ?? before)!.line,
        side: after ? "after" : "before",
        ...(after?.testData ? { testData: true } : {}),
        ...(after?.fixture && after.fixture === before?.fixture ? { argumentFixture: true } : {}),
        ...([
          "silent-catch",
          "test-without-assertion",
          "parameter-rows",
          "test-setup-changed",
          "test-only-branch",
          "assertion-bypassed",
          "assertion-swallowed",
          "property-runs-changed",
        ].includes(tag)
          ? { advisory: true }
          : {}),
      };
      const anchor = [
        "assertion-removed",
        "matcher-widened",
        "expectation-changed",
        "property-runs-reduced",
      ].includes(tag)
        ? before
        : (after ?? before);
      if (anchor) anchors.set(edit, anchor.key);
      if (after?.mock) mockSites.set(edit, after.mock);
      if (
        tag === "runner" &&
        (!before || before.annotation === "timeout") &&
        (!after || after.annotation === "timeout")
      )
        notes.set(edit, "The test has a change to its positive timeout. Check its expected runtime.");
      if (
        tag === "runner" &&
        !file.incomplete &&
        !before?.sharedRunnerLine &&
        !after?.sharedRunnerLine &&
        (!before || before.annotation === "delay") &&
        (!after || after.annotation === "delay")
      )
        notes.set(
          edit,
          "A timer resolves a Promise. Check whether this wait can hide a race or cause flaky tests.",
        );
      if (tag === "runtime-skip" && after?.annotation === "conditional")
        notes.set(
          edit,
          "Playwright applies a runtime condition. Verify which environments still execute the check.",
        );
      if (detail) reviews.set(edit, reviewed(detail, support?.callers.get(output)));
      edits.push(edit);
    };
    const emitLoss = ({ node, helper, asserts, blocked }: Loss, unique: boolean) => {
      const name = helper && helper + "()";
      const confidence = unique && (asserts || !helper) ? "direct" : "contextual";
      if (blocked) {
        const line = lineOf(blocked.guard);
        const code = name
          ? "The call to " + name + " on line " + lineOf(blocked.node)
          : "The rest of the test";
        const now = { key: syntaxKey(blocked.node), value: blocked.node.getText(), line };
        emit("assertion-unreachable", undefined, now, {
          confidence,
          subject: name,
          reason: code + " cannot run because of control flow on line " + line + ".",
        });
        return;
      }
      const role = asserts
        ? ", which makes its assertions."
        : ". Its name suggests that it checks the result.";
      const was = { key: syntaxKey(node), value: node.getText(), line: lineOf(node) };
      emit("assertion-removed", was, undefined, {
        confidence,
        subject: name,
        beforeLine: was.line,
        reason: name
          ? "The test no longer calls " + name + role
          : "The test no longer runs any code, so it cannot fail.",
      });
    };
    if (kind === "test") {
      if (old.length && current.length) {
        const prior = old.map(inheritedRestriction);
        const next = current.map(inheritedRestriction);
        const ordinary = (rows: typeof prior) => rows.filter((r) => !r).length;
        const runnable = (rows: typeof prior) => rows.filter((r) => !r || testName(r)?.only).length;
        const reportSuite = (guard: ts.CallExpression, reason: string) => {
          if (restrictions.has(guard)) return;
          restrictions.add(guard);
          const line = lineOf(guard);
          emit(
            "disabled-test",
            undefined,
            {
              key: syntaxKey(guard.expression),
              value: guard.expression.getText(),
              line,
            },
            { confidence: "direct", afterLine: line, reason },
          );
        };
        // Moving from .only to .skip loses a runnable test even though the
        // number of tests under a modifier is unchanged.
        if (ordinary(prior) > ordinary(next) || runnable(prior) > runnable(next)) {
          for (const guard of next) {
            if (!guard || !testName(guard)?.group || restrictions.has(guard)) continue;
            const scope = testScope(guard);
            const groupKey = JSON.stringify(["disabled-test", scope]);
            const key = syntaxKey(guard.expression);
            const matches = (parts: Parts) => parts.get(groupKey)?.filter((f) => f.key === key).length ?? 0;
            // A newly introduced modifier already gets its own finding.
            if (matches(b) > matches(a)) continue;
            if (
              prior.filter((r) => r && syntaxKey(r.expression) === key).length >=
              next.filter((r) => r && syntaxKey(r.expression) === key).length
            )
              continue;
            reportSuite(guard, "A previously active test moved into a skipped or focused suite.");
          }
        } else if (ordinary(prior) < ordinary(next)) {
          // Leaving .only also drops a test from the run if that same
          // suite still selects the other tests. Removing .only is safe.
          for (const guard of prior) {
            if (!guard) continue;
            const suite = testName(guard);
            if (!suite?.group || !suite.only) continue;
            const groupKey = JSON.stringify(["disabled-test", testScope(guard)]);
            const key = syntaxKey(guard.expression);
            const remaining = b.get(groupKey)?.find((f) => f.key === key)?.test;
            if (remaining) reportSuite(remaining, "A test moved out of a suite that is still focused.");
          }
        }
      }
      for (const test of removed) {
        const ambiguous =
          old.length > 1 || output.includes("<dynamic>") || file.after.tests >= file.before.tests;
        emit("test-deletion", test, undefined, {
          confidence: ambiguous ? "contextual" : "direct",
          reason: ambiguous
            ? "No unique replacement was found. Inspect renames, rewrites and duplicate titles."
            : "The file lost declarations and this test has no matched replacement.",
        });
      }
    } else if (
      kind === "parameter-rows" ||
      kind === "suite-rows" ||
      kind === "loop-rows" ||
      kind === "support-rows"
    ) {
      const offerings = Map.groupBy(added, (f) => f.loop);
      for (const was of removed) {
        const next = offerings.get(was.loop)?.shift();
        if (!next && kind === "support-rows") {
          emit("parameter-rows", was, undefined, {
            confidence: "contextual",
            beforeLine: was.line,
            reason:
              "The imported table had " +
              was.value +
              " rows. Its new size cannot be determined statically.",
          });
        }
        if (!next) continue;
        edits.push(rowEdit(path, output, was, next, support?.callers.get(output)));
      }
    } else if (kind === "assertion") {
      const change = renamed.get(output);
      if (normalized.has(output)) {
        for (const fact of [...old, ...current]) fact.key = moveSyntax(fact.check!.call);
      }
      const shifted = matchAssertions(
        old,
        aliases.size
          ? current.map((f) => {
              const key = !f.ineffective && aliases.get(f.check!.call);
              return key ? { ...f, key } : f;
            })
          : current,
        file.assertions,
        setup.has(output) || change === "setup",
        change === "result",
        emit,
      );
      if (
        old.length &&
        current.length &&
        (change === "setup" || (!change && (setup.has(output) || shifted)))
      ) {
        const reason = shifted
          ? "Assertion order or position changed relative to other operations."
          : "Setup, control flow or disposal changed around the checks.";
        file.context.push(output + " — " + reason);
        const skips = JSON.stringify(["runtime-skip", output]);
        if (!unmatched(b.get(skips) ?? [], a.get(skips) ?? []).length)
          affected.push({ scope: output, line: current[0]!.line, reason });
      }
    } else {
      for (const [i, now] of added.entries()) emit(kind, removed[i], now, now.detail);
      if (kind === "runner") for (const was of removed.slice(added.length)) emit(kind, was);
      if (kind !== "test-without-assertion") continue;
      // The assertion in a shared helper is still there. Compare who calls it.
      const calls = (facts: Fact[]) => facts.map((f) => f.test!);
      const { losses, fewer } = lostChecks(calls(old), calls(current));
      const unique = old.length === 1 && current.length === 1 && !output.includes("<dynamic>");
      for (const loss of losses) emitLoss(loss, unique);
      if (fewer) {
        const reason = "The test makes fewer calls to the helpers that check its results.";
        file.context.push(output + " — " + reason);
        affected.push({ scope: output, line: current[0]!.line, reason });
      }
    }
  }
  // One shared hook can affect hundreds of tests. Retain every scope in
  // file.context while emitting one review item for the file.
  const first = affected[0];
  if (first) {
    const edit: Edit = {
      path,
      kind: "test-setup-changed",
      advisory: true,
      line: first.line,
      side: "after",
      output:
        affected.length === 1
          ? first.scope
          : first.scope + " and " + (affected.length - 1) + " other scopes",
    };
    reviews.set(edit, { confidence: "contextual", reason: first.reason });
    setupScopes.set(
      edit,
      affected.map((item) => item.scope),
    );
    edits.push(edit);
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
  possible?: Set<ts.CallExpression>;
  additions?: Map<ts.CallExpression, ts.CallExpression[]>;
  notes: Edit[];
  fileMove?: boolean;
  previous?: Change;
  hadTests?: boolean;
  inlined?: boolean;
  uncertainMoves?: Map<string, string>;
  relocatedChecks?: Map<ts.CallExpression, string>;
};

function callbackOf(test: ts.CallExpression) {
  return test.arguments
    .slice(1)
    .find(
      (arg): arg is ts.ArrowFunction | ts.FunctionExpression =>
        ts.isArrowFunction(arg) || ts.isFunctionExpression(arg),
    );
}

// A retained caller can gain a standalone wait. Keep every other statement
// and guard, and still report the shifted checks as uncertain. This cannot
// establish a cross-file match or justify removal of a wait.
function addedWaits(a: ts.CallExpression, b: ts.CallExpression) {
  const before = callbackOf(a)?.body,
    after = callbackOf(b)?.body;
  if (!before || !after) return false;
  const waits = new Set<ts.Node>();
  visit(after, (n) => {
    if (!ts.isExpressionStatement(n) || !ts.isAwaitExpression(n.expression)) return;
    const call = n.expression.expression;
    if (
      !ts.isCallExpression(call) ||
      call.arguments.length ||
      !ts.isPropertyAccessExpression(call.expression)
    )
      return;
    if (ts.isIdentifier(call.expression.expression) && !assertion(call)) waits.add(n);
  });
  return waits.size > 0 && moveSyntax(before) === moveSyntax(after, waits) && sameEnvironment(a, b);
}

function sameFactoryTest(a: ts.CallExpression, b: ts.CallExpression, retained = false) {
  const left = hookContext(a),
    right = hookContext(b);
  return (
    (left.factory || right.factory) &&
    left.comparable &&
    right.comparable &&
    enabledRegistration(a) &&
    enabledRegistration(b) &&
    !initializerIssue(a, b) &&
    ((moveSyntax(a) === moveSyntax(b) && executionKey(a, true) === executionKey(b, true)) ||
      (retained && addedWaits(a, b)))
  );
}

// Compare the called helpers of an exact, active test pair. Count a shared
// assertion once in the destination inventory regardless of how many tests
// use it. A lost caller, changed capture or unused copy cannot prove a move.
type Caller = { call: ts.CallExpression; id: string };
function relocatedHelpers(
  files: Pair[],
  matches: Map<ts.CallExpression, ts.CallExpression>,
  originals: Map<string, Caller[]>,
  retained: Map<string, Caller[]>,
) {
  if (!matches.size) return;
  const byPath = new Map(files.map((f) => [f.path, f]));
  const callers = new Map<ts.FunctionDeclaration, Set<ts.FunctionDeclaration>>();
  function calls(test: ts.CallExpression) {
    const functions = new Map<string, ts.FunctionDeclaration>();
    const callback = callbackOf(test);
    if (!callback) return functions;
    visit(callback, (node) => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.questionDotToken) return;
      const fixture = calledFixture(node.expression);
      if (fixture) functions.set(fixture.key, fixture.fn);
    });
    return functions;
  }
  for (const [a, b] of matches) {
    const targets = calls(b);
    for (const [key, fn] of calls(a)) {
      const target = targets.get(key);
      if (
        !target ||
        fn.getSourceFile() !== a.getSourceFile() ||
        target.getSourceFile().fileName === fn.getSourceFile().fileName
      )
        continue;
      const destinations = callers.get(fn) ?? new Set();
      destinations.add(target);
      callers.set(fn, destinations);
    }
  }
  const sources = new Set([...callers.keys()].map((fn) => fn.getSourceFile()));
  for (const [id, group] of originals) {
    for (const { call } of group) {
      if (!sources.has(call.getSourceFile()) || matches.has(call)) continue;
      const uses = [...calls(call).values()].filter((fn) => callers.has(fn));
      if (!uses.length) continue;
      const next = retained.get(id);
      const other = next?.[0]?.call;
      if (group.length === 1 && next?.length === 1 && other && sameFactoryTest(call, other, true)) continue;
      for (const fn of uses) callers.delete(fn);
    }
  }
  function checks(fn: ts.FunctionDeclaration) {
    const found: ts.CallExpression[] = [];
    visit(fn, (n) => {
      if (ts.isCallExpression(n) && assertion(n)) found.push(n);
    });
    return found;
  }
  for (const [fn, targets] of callers) {
    if (targets.size !== 1) continue;
    const target = [...targets][0]!;
    const from = byPath.get(fn.getSourceFile().fileName);
    const to = byPath.get(target.getSourceFile().fileName);
    if (!from || !to || to.before !== undefined) continue;
    const prior = checks(fn),
      current = checks(target);
    if (!prior.length || current.length !== prior.length) continue;
    for (const check of prior) from.moved.add(check);
    for (const check of current) {
      to.moved.add(check);
      (to.possible ??= new Set()).add(check);
      (to.relocatedChecks ??= new Map()).set(check, target.name!.text);
    }
  }
}

// A different spelling of a path is a hint. Only compare edited files as one
// when they share a unique registration with the same execution environment.
// Otherwise leave them for the ordinary cross-file comparison.
function compatibleCaseEdit(before: ts.SourceFile, after: ts.SourceFile) {
  function registrations(source: ts.SourceFile) {
    const tests = new Map<string, ts.CallExpression>();
    let ambiguous = false;
    visit(source, (node) => {
      if (!ts.isCallExpression(node)) return;
      const test = testName(node);
      if (!test || test.group) return;
      const scope = testScope(node);
      if (
        tests.has(scope) ||
        scope.includes("<dynamic>") ||
        !registered(node) ||
        hookContext(node).uncertain
      )
        ambiguous = true;
      tests.set(scope, node);
    });
    return ambiguous ? undefined : tests;
  }
  const old = registrations(before),
    next = registrations(after);
  if (!old || !next) return false;
  let shared = false;
  for (const [scope, prior] of old) {
    const current = next.get(scope);
    if (!current) continue;
    if (changedExecution(prior, current)) return false;
    shared = true;
  }
  if (shared) return true;
  // A single retitled test is still attributable to the original Git path.
  if (old.size !== 1 || next.size !== 1) return false;
  const a = old.values().next().value!,
    b = next.values().next().value!;
  return (
    testScope(a.parent) === testScope(b.parent) &&
    !changedExecution(a, b) &&
    syntaxKey(a, a.arguments[0]) === syntaxKey(b, b.arguments[0])
  );
}

function pairs(changes: Change[], standalone = false, lookup?: TestLookup): Pair[] {
  const context = setupContext(changes, lookup);
  // Use the union so removal of the last hook still checks both versions.
  const candidates = new Map<string, boolean>();
  // Check newly extracted or inlined support declarations. Reanalyzing
  // existing utilities as setup would contaminate unrelated edits.
  const support = new Set(
    changes
      .filter(
        (c) =>
          (c.before === undefined || c.after === undefined) &&
          /\.(?:test-support|test-helpers)\.[cm]?[jt]sx?$/.test(c.path),
      )
      .map((c) => c.path),
  );
  function candidate(path: string): boolean {
    if (!candidates.has(path))
      candidates.set(path, beforeFiles.hasSetup(path) || afterFiles.hasSetup(path));
    return candidates.get(path)!;
  }
  function sources(side: "before" | "after") {
    const texts = new Map<string, string>();
    for (const change of [...changes, ...context]) {
      const text = change[side];
      if (text !== undefined && isSource(change.path)) texts.set(change.path, text);
    }
    return new HookSources(texts, candidate, support, standalone);
  }
  const beforeFiles = sources("before"),
    afterFiles = sources("after");
  const files: Pair[] = changes.map((c) => ({ ...c, moved: new Set(), notes: [] }));
  function identical(from: Pair, to: Pair) {
    // The test module can be byte-identical even when its imported installer
    // lost a hook. Compare registrations in source order on the correct sides.
    function importedSetup(source: ts.SourceFile) {
      const keys: string[] = [];
      let uncertain = false;
      visit(source, (call) => {
        if (!ts.isCallExpression(call)) return;
        const test = testName(call);
        if (!test || test.group) return;
        const context = hookContext(call);
        uncertain ||= context.uncertain;
        keys.push(executionKey(call));
      });
      return uncertain ? undefined : JSON.stringify(keys);
    }
    if (isTest(from.path)) {
      const a = beforeFiles.parse(from.path),
        b = afterFiles.parse(to.path);
      const original = importedSetup(a);
      if (!original || original !== importedSetup(b) || initializerIssue(a, b)) return;
    }
    from.fileMove = to.fileMove = true;
    to.notes.push({ kind: "file-moved", path: to.path, output: from.path, advisory: true });
  }
  // Use the Git paths on both sides, independently of the checkout's
  // core.ignorecase setting. Multiple spellings on either side are ambiguous.
  const edited: [Pair, Pair][] = [];
  if (files.some((f) => f.after === undefined) && files.some((f) => f.before === undefined)) {
    for (const group of Map.groupBy(files, (f) => f.path.toLowerCase()).values()) {
      if (group.length !== 2 || !isSource(group[0]!.path)) continue;
      const from = group.find((f) => f.after === undefined);
      const to = group.find((f) => f.before === undefined);
      if (!from || !to) continue;
      if (from.before === to.after) identical(from, to);
      else edited.push([from, to]);
    }
  }
  const removed = new Map<string, Pair[]>(),
    added = new Map<string, Pair[]>();
  for (const file of files) {
    if (file.fileMove || !isSource(file.path) || (file.before !== undefined && file.after !== undefined))
      continue;
    const index = file.before === undefined ? added : removed;
    const key = digest([isTest(file.path), file.before ?? file.after]);
    index.set(key, [...(index.get(key) ?? []), file]);
  }
  for (const [key, from] of removed) {
    const to = added.get(key);
    if (from.length !== 1 || to?.length !== 1) continue;
    identical(from[0]!, to[0]!);
  }
  for (const [from, to] of edited) {
    if (from.fileMove || to.fileMove) continue;
    if (!compatibleCaseEdit(beforeFiles.parse(from.path), afterFiles.parse(to.path))) continue;
    to.previous = from;
    from.fileMove = true;
  }
  // Reserve stable scopes first. A unique exact match can move between files.
  type Candidate = { file: Pair; call: ts.CallExpression; scope: string; id: string };
  const old: Candidate[] = [],
    next: Candidate[] = [];
  for (const file of files) {
    if (file.fileMove || !isTest(file.path)) continue;
    function index(text: string | undefined, into: Candidate[]) {
      if (text === undefined) return;
      const source =
        into === old ? beforeFiles.parse(file.previous?.path ?? file.path) : afterFiles.parse(file.path);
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
    file.old = index(file.previous?.before ?? file.before, old);
    file.next = index(file.after, next);
  }
  // Only follow local fixture implementations for a possible extraction or
  // inlining. An unrelated edit to a local utility must not invalidate every
  // registration that calls it. Collect both sides before computing keys.
  const fixtureBodies = new Set<string>();
  function unmatchedCalls(source: Candidate[], target: Candidate[]) {
    const stable = new Set(target.map((c) => c.id));
    const pending: { c: Candidate; raw: string; unique: boolean }[] = [];
    const byScope = new Map<string, Candidate | null>();
    const byTitle = new Map<string, Candidate | null>();
    const plausible = new Map<string, ts.CallExpression | null>();
    const ids = Map.groupBy(source, (c) => c.id);
    for (const c of source) {
      const title = testName(c.call)!.title;
      const first = !byTitle.has(title);
      byTitle.set(title, null);
      if (stable.has(c.id) || !enabledRegistration(c.call, true)) continue;
      const context = hookContext(c.call);
      const raw = moveSyntax(c.call, c.call.arguments[0]);
      if (context.fixtures) fixtureBodies.add(raw);
      const other = plausible.get(raw);
      if (other === undefined) plausible.set(raw, c.call);
      else if (other) {
        const prior = hookContext(other);
        if (prior.issue !== context.issue || unmatchedImport(prior.unresolved, context.unresolved))
          plausible.set(raw, null);
      }
      const unique =
        ids.get(c.id)!.length === 1 && (!context.uncertain || (standalone && context.comparable));
      pending.push({ c, raw, unique });
      byScope.set(c.scope, unique && !context.uncertain && !byScope.has(c.scope) ? c : null);
      if (first && unique && !context.uncertain) byTitle.set(title, c);
    }
    function indexBodies() {
      const byBody = new Map<string, Candidate | null>();
      for (const { c, raw, unique } of pending) {
        const helper = helperBody(c.call);
        const body = JSON.stringify([
          raw,
          executionKey(c.call, fixtureBodies.has(raw)),
          helper && syntaxKey(helper.body),
        ]);
        byBody.set(body, unique && !byBody.has(body) ? c : null);
      }
      return byBody;
    }
    // A one-to-one file rename can keep all registrations while an
    // incidental local utility changes. Compare the entire ordered set,
    // so splitting the file or editing a check cannot use this exception.
    let registrations: Map<Pair, string> | undefined;
    function whole(file: Pair) {
      if (!registrations) {
        const groups = Map.groupBy(pending, ({ c }) => c.file);
        registrations = new Map(
          [...groups].map(([f, cases]) => [f, digest(cases.map(({ c, raw }) => [c.scope, raw]))]),
        );
      }
      return registrations.get(file);
    }
    return { indexBodies, whole, byScope, byTitle, plausible, stable, ids };
  }
  const gone = unmatchedCalls(old, next),
    fresh = unmatchedCalls(next, old);
  function move(from: Candidate, to: Candidate, lost: Pattern["checks"] = [], possible?: string) {
    from.file.moved.add(from.call);
    to.file.moved.add(to.call);
    const suite = (c: Candidate) => testScope(c.call.parent);
    const rename = from.file === to.file && suite(from) === suite(to);
    const sourcePath = from.file.previous?.path ?? from.file.path;
    const edit: Edit = {
      path: to.file.path,
      kind: possible ? "test-moved-unverified" : rename ? "test-renamed" : "test-moved",
      advisory: true,
      output: sourcePath + " > " + from.scope + " → " + to.scope,
      line: lineOf(to.call),
      side: "after",
    };
    origins.set(edit, { path: sourcePath, scope: from.scope });
    if (possible) {
      (to.file.possible ??= new Set()).add(to.call);
      reviews.set(edit, {
        confidence: "contextual",
        reason: "The same test and checks moved, but the setup could not be fully verified. " + possible,
      });
    }
    if (lost.length)
      reviews.set(edit, {
        confidence: "direct",
        reason:
          "The test moved with the same setup and actions. Missing checks are reported at their original lines.",
      });
    to.file.notes.push(edit);
    // The calls can be identical while a named table outside them shrinks.
    // Reserved moves bypass collect(), so compare their inputs here too.
    const prior = registrationRows(from.call),
      current = registrationRows(to.call);
    if (prior.key !== current.key) to.file.notes.push(rowEdit(to.file.path, to.scope, prior, current));
    for (const { key, check } of lost) {
      const line = lineOf(check.call);
      const loss: Edit = {
        path: from.file.path,
        kind: "assertion-removed",
        output: from.scope,
        before: check.call.getText(),
        side: "before",
        line,
      };
      anchors.set(loss, key);
      reviews.set(loss, {
        confidence: "direct",
        classification: "removed",
        subject: check.subjectLabel,
        beforeLine: line,
        reason: "The moved test retained its other checks but no longer makes this assertion.",
      });
      from.file.notes.push(loss);
    }
  }
  const destinations = fresh.indexBodies();
  const factoryMatches = new Map<ts.CallExpression, ts.CallExpression>();
  for (const [body, from] of gone.indexBodies()) {
    const to = destinations.get(body);
    if (!from || !to || initializerIssue(from.call, to.call)) continue;
    const possible = hookContext(to.call).issue ?? hookContext(from.call).issue;
    if (
      possible &&
      (from.file === to.file || !enabledRegistration(from.call) || !enabledRegistration(to.call))
    )
      continue;
    if (
      !possible &&
      from.file !== to.file &&
      !sameEnvironment(from.call, to.call) &&
      (from.file.after !== undefined ||
        to.file.before !== undefined ||
        gone.whole(from.file) !== fresh.whole(to.file))
    )
      continue;
    if (possible && (hookContext(from.call).factory || hookContext(to.call).factory))
      factoryMatches.set(from.call, to.call);
    move(from, to, [], possible);
  }
  // A split can relocate a test and gain or lose checks. Require a unique
  // scope, unchanged actions and an ordered subsequence at the same positions.
  for (const [scope, from] of gone.byScope) {
    if (!from) continue;
    const title = testName(from.call)!.title;
    const newSuiteTitle = !fresh.byScope.has(scope) && gone.byTitle.get(title) === from;
    const to = newSuiteTitle ? fresh.byTitle.get(title) : fresh.byScope.get(scope);
    if (!to || from.file === to.file || from.file.moved.has(from.call) || to.file.moved.has(to.call))
      continue;
    const a = renamePattern(from.call, newSuiteTitle),
      b = renamePattern(to.call, newSuiteTitle);
    if (!a || !b || a.shape !== b.shape) continue;
    const adding = a.checks.length <= b.checks.length;
    const [shorter, longer] = adding ? [a, b] : [b, a];
    if (!sameEnvironment(shorter.call, longer.call)) continue;
    const expanded: { before: Assertion; after: Assertion }[] = [];
    let i = 0;
    const extra = longer.checks.filter(({ position, key, check }) => {
      const original = shorter.checks[i];
      if (!original || original.position !== position) return true;
      if (original.key !== key) {
        if (!adding || !addedExpectationFields(original.check, check) || !readsOnly(check.argument!))
          return true;
        expanded.push({ before: original.check, after: check });
      }
      i++;
      return false;
    });
    if (i !== shorter.checks.length || (!extra.length && !expanded.length)) continue;
    if (!adding) move(from, to, extra);
    else if (extra.every(({ check }) => observes(check.call))) {
      if (extra.length)
        (to.file.additions ??= new Map()).set(
          to.call,
          extra.map(({ check }) => check.call),
        );
      move(from, to);
      // A changed result shape remains reviewable even when its test moved.
      for (const { before, after } of expanded) {
        const edit: Edit = {
          path: to.file.path,
          kind: "expectation-changed",
          output: to.scope,
          before: before.call.getText(),
          after: after.call.getText(),
          line: lineOf(after.call),
          side: "after",
        };
        anchors.set(edit, syntaxKey(before.call));
        reviews.set(edit, {
          confidence: "contextual",
          classification: "uncertain",
          subject: before.subjectLabel,
          beforeLine: lineOf(before.call),
          afterLine: edit.line,
          reason: addedFieldsReason,
        });
        to.file.notes.push(edit);
      }
    }
  }
  const inlined = new Set<ts.SourceFile>(),
    unmatched = new Set<ts.SourceFile>();
  for (const c of old) {
    const context = hookContext(c.call);
    const moved = c.file.moved.has(c.call);
    const same = fresh.ids.get(c.id);
    if (
      standalone &&
      same?.length === 1 &&
      gone.ids.get(c.id)!.length === 1 &&
      sameFactoryTest(c.call, same[0]!.call)
    )
      factoryMatches.set(c.call, same[0]!.call);
    if (context.installers.length) {
      const retained = fresh.ids.get(c.id);
      const current = retained?.[0]?.call;
      const verified =
        moved ||
        (current &&
          retained?.length === 1 &&
          gone.ids.get(c.id)!.length === 1 &&
          enabledRegistration(c.call) &&
          enabledRegistration(current) &&
          !context.uncertain &&
          !hookContext(current).uncertain &&
          !initializerIssue(c.call, current) &&
          executionKey(c.call, true) === executionKey(current, true) &&
          syntaxKey(c.call) === syntaxKey(current));
      for (const helper of context.installers) (verified ? inlined : unmatched).add(helper);
    }
    if (moved || gone.stable.has(c.id) || !enabledRegistration(c.call, true)) continue;
    const target = fresh.plausible.get(moveSyntax(c.call, c.call.arguments[0]));
    if (target === undefined) continue;
    let detail: string | null | undefined;
    if (context.issue) detail = "Parent setup in " + context.issue;
    else if (!target) detail = "Several possible destinations have different setup imports.";
    else {
      const candidate = hookContext(target);
      detail = candidate.issue
        ? "Candidate setup in " + candidate.issue
        : (initializerIssue(c.call, target) ?? unmatchedImport(context.unresolved, candidate.unresolved));
    }
    if (detail) (c.file.uncertainMoves ??= new Map()).set(c.scope, detail);
  }
  relocatedHelpers(files, factoryMatches, gone.ids, fresh.ids);
  for (const file of files) {
    file.old ??= beforeFiles.cached(file.previous?.path ?? file.path);
    file.next ??= afterFiles.cached(file.path);
    if (file.old && inlined.has(file.old) && !unmatched.has(file.old)) file.inlined = true;
  }
  return files;
}

// Windows and macOS serve `Vitest.config.ts` to a tool that asks for
// `vitest.config.ts`, so a built-in name matches in any letter case on every
// platform. A caller's pattern names its own paths and stays exact. A link or
// submodule also answers for the directory it can replace.
export function protectedPath(
  path: string,
  map: Pick<Rules, "protected" | "standalone">,
  directory = false,
) {
  const matches = (patterns: string[], fold = false) =>
    covers(path, patterns, fold) || (directory && covers(path + "/", patterns, fold));
  // A caller's explicit protection always wins. The independent line policy
  // never receives standalone exceptions.
  return (
    matches(map.protected) ||
    (matches(map.standalone?.builtin ?? builtinProtected, true) &&
      !matches(map.standalone?.unprotect ?? []))
  );
}

function bindSnapshots(changes: Change[], lookup?: TestLookup) {
  const owners = new Set(changes.flatMap((c) => snapshotOwner(c.path) ?? []));
  const extra = owners.size ? lookup?.(owners, "files") : undefined;
  const byPath = new Map([...(extra?.tests ?? []), ...changes].map((c) => [c.path, c]));
  return (path: string, edits: Edit[]) => {
    if (!path.endsWith(".snap")) return;
    const owner = snapshotOwner(path);
    const file = owner && byPath.get(owner);
    const left = file && file.before ? snapshotSites(file.path, file.before) : undefined;
    const right = file && file.after ? snapshotSites(file.path, file.after) : undefined;
    const affected = new Set<string>();
    for (const edit of edits) {
      if (edit.kind !== "snapshot") continue;
      const a = left?.get(edit.output),
        b = right?.get(edit.output);
      if (!owner || !a || !b || a.scope !== b.scope || !edit.before || !edit.after) {
        reviews.set(edit, {
          confidence: "contextual",
          reason:
            "Unresolved snapshot owner. Replay requires one matching active test and a named snapshot on both revisions.",
        });
        continue;
      }
      snapshotTargets.set(edit, { path: owner, scope: b.scope });
      const name = owner + " > " + b.scope;
      affected.add(name);
      extra?.caller?.(owner);
      const lost = snapshotInputLoss(a, b, edit.before, edit.after);
      reviews.set(edit, {
        confidence: "direct",
        reason:
          "External snapshot for " +
          JSON.stringify(name) +
          " changed. " +
          (lost
            ? "A literal input still passed to the function no longer appears in the expected output. "
            : "") +
          "Confirm the intended output with the reviewer.",
      });
    }
    return affected.size ? affected : undefined;
  };
}

export function evidenceBatch(changes: Change[], map: Rules, lookup?: TestLookup) {
  const files = pairs(changes, !!map.standalone, lookup);
  const support = testSupport(files, lookup);
  const stops = setupExits(changes, lookup);
  const snapshots = bindSnapshots(changes, lookup);
  const changedMock = changedMocks(changes);
  const results = new Map(
    files.map((pair) => {
      const inputs = support.get(pair.path);
      for (const stop of stops.get(pair.path) ?? []) {
        const atFile = pair.path === stop.path;
        const note: Edit = {
          kind: "setup-exits-zero",
          path: pair.path,
          output: atFile ? stop.config : stop.path,
          line: atFile ? stop.line : undefined,
          side: "after",
          advisory: true,
        };
        reviews.set(note, {
          confidence: "direct",
          ...(atFile && { afterLine: stop.line }),
          reason:
            "The setup file " +
            JSON.stringify(stop.path) +
            " is named in " +
            JSON.stringify(stop.config) +
            ". A top-level process.exit(0) on line " +
            stop.line +
            " can stop the runner before tests execute.",
        });
        pair.notes.push(note);
      }
      const detected = evidence(pair.path, pair.before, pair.after, map, pair, inputs);
      const entry = {
        ...detected,
        affected: inputs?.affected ?? snapshots(pair.path, detected.edits),
        support: inputs,
      };
      for (const edit of entry.edits) {
        const site = mockSites.get(edit);
        if (!site) continue;
        // Audit results can outlive this scan. Release the syntax tree as
        // soon as the mock has been compared with the changed product.
        mockSites.delete(edit);
        const use = changedMock?.(site);
        if (!use) continue;
        edit.kind = "mock-on-changed-module";
        reviews.set(edit, {
          confidence: "direct",
          subject: use.name,
          afterLine: use.line,
          reason:
            "The mock replaces " +
            JSON.stringify(use.name) +
            " in " +
            JSON.stringify(use.path) +
            ". Test " +
            JSON.stringify(use.scope) +
            " checks its result on line " +
            use.line +
            ".",
        });
      }
      return [pair.path, entry] as const;
    }),
  );
  // A scoped scan may select just the deleted path. Return losses to their
  // original file even though the comparison ran at the destination.
  for (const { path, previous } of files) {
    if (!previous) continue;
    const from = results.get(previous.path)!;
    const to = results.get(path)!;
    from.edits.push(...to.edits.filter((edit) => edit.path === previous.path));
    to.edits = to.edits.filter((edit) => edit.path === path);
    if (from.counts && to.counts) {
      from.counts.assertions.removed = to.counts.assertions.removed;
      to.counts.assertions.removed = 0;
    }
  }
  return results;
}

export function evidence(
  path: string,
  before: string | undefined,
  after: string | undefined,
  map: Rules,
  pair = pairs([{ path, before, after }])[0]!,
  support?: TestSupport,
) {
  const edits: Edit[] = [...pair.notes];
  if (before === after) return { edits, warnings: [] as string[] };
  const file = (kind: string) => edits.push({ kind, path, output: "<file>", before, after });
  if (protectedPath(path, map, pair.directory)) file("protected");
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
      const obj = parseManifest(text ?? "{}");
      return protectedManifestFields.map((k) => obj[k]);
    };
    if (digest(selected(before)) !== digest(selected(after))) file("protected");
  }
  let counts: FileEvidence | undefined;
  if (isSource(path)) {
    const a = pair.old ?? parseSource(pair.previous?.path ?? path, pair.previous?.before ?? before ?? "");
    const b = pair.next ?? parseSource(path, after ?? "");
    const reporters = map.standalone?.reporters;
    const afterSupport = pair.relocatedChecks
      ? {
          helpers: new Map([...(support?.after.helpers ?? []), ...pair.relocatedChecks]),
          tables: support?.after.tables ?? new Map(),
        }
      : support?.after;
    const left = collect(a, pair.moved, support?.before, reporters),
      right = collect(b, pair.moved, afterSupport, reporters, pair.additions);
    // Reservation removes exact moves from the finding comparison only. The
    // source and destination still contribute their actual tree inventories.
    const full = (source: ts.SourceFile, parts: Parts) =>
      inventory(
        pair.moved.size
          ? collect(source, new Set(), source === a ? support?.before : afterSupport, reporters)
          : parts,
      );
    const incomplete = [a, b].some(
      (source) =>
        !!(source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics
          ?.length,
    );
    const budget = propertyBudget(left, right);
    const stats: FileEvidence = {
      ...(budget && { propertyBudget: budget }),
      path,
      before: full(a, left),
      after: full(b, right),
      assertions: emptyChanges(),
      context: [],
      incomplete,
    };
    for (const { name, from, module, node } of replacedRunners(a, b)) {
      const edit: Edit = {
        path,
        kind: "runner",
        output: name,
        after: node.getText(b),
        line: lineOf(node),
        side: "after",
      };
      reviews.set(edit, {
        confidence: "direct",
        afterLine: lineOf(node),
        reason:
          JSON.stringify(name) +
          " came from " +
          from +
          " and now comes from " +
          JSON.stringify(module) +
          ". Check that this module still runs the tests and their assertions.",
      });
      edits.push(edit);
    }
    if (pair.fileMove) stats.assertions.preserved = stats.after.assertions;
    else {
      if (pair.moved.size)
        stats.assertions.preserved = stats.after.assertions - inventory(right).assertions;
      if (pair.possible) {
        stats.assertions.uncertain =
          stats.after.assertions - inventory(collect(b, pair.possible, afterSupport, reporters)).assertions;
      }
      stats.assertions.uncertain += pair.notes.filter((e) => e.kind === "expectation-changed").length;
      stats.assertions.preserved -= stats.assertions.uncertain;
      stats.assertions.removed += pair.notes.filter((e) => e.kind === "assertion-removed").length;
      edits.push(...compare(path, left, right, stats, pair.previous?.path, support));
      // The source already contributes the base inventory.
      if (pair.previous) stats.before = emptyCounts();
      if (isTest(path) && after === undefined && !pair.hadTests && !pair.inlined) file("test-deletion");
      for (const edit of edits) {
        const detail = pair.uncertainMoves?.get(edit.output);
        if (!detail || !["test-deletion", "assertion-removed"].includes(edit.kind)) continue;
        reviews.set(edit, {
          ...reviews.get(edit),
          confidence: "contextual",
          reason: "A matching test body exists, but its imported setup could not be verified. " + detail,
        });
      }
    }
    if (
      isTest(path) ||
      incomplete ||
      stats.before.tests ||
      stats.after.tests ||
      stats.before.assertions ||
      stats.after.assertions ||
      support?.before.tables.size ||
      support?.after.tables.size ||
      /\.type-tests\.tsx?$/i.test(path)
    )
      counts = stats;
  }
  return { edits, counts, warnings: edits.filter((e) => e.advisory).map((e) => e.kind) };
}
