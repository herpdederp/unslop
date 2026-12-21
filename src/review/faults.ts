import ts from "typescript";
import { assertion } from "../analysis/assertions.js";
import { z } from "zod";
import { digest, filePath, hash, requireThat, sha256, unique, type Tree } from "../core.js";
import { isSource, isTest, parseSource, testName, testScope, visit } from "../analysis/syntax.js";
import type { Change } from "../analysis/evidence.js";
import type { Graph } from "./project.js";

export const faultInput = z
  .strictObject({
    path: filePath,
    from: z.string().min(1).max(2048),
    to: z.string().max(2048),
    line: z.int().positive().optional(),
  })
  .refine((f) => f.from !== f.to);
export const faultSpec = z.strictObject({
  id: hash,
  source: hash,
  path: filePath,
  line: z.int().positive(),
  column: z.int().positive(),
  offset: z.int().nonnegative(),
  operator: z.string(),
  owner: z.string(),
  from: z.string().min(1),
  to: z.string(),
});
export type Fault = z.infer<typeof faultSpec>;

function ownerOf(node: ts.Node) {
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isVariableDeclaration(n)) {
      if (n.name) return n.name.getText().slice(0, 120);
    }
  }
  return "<module>";
}
function make(
  file: ts.SourceFile,
  source: string,
  start: number,
  end: number,
  to: string,
  operator: string,
  owner: string,
): Fault {
  const { line, character } = file.getLineAndCharacterOfPosition(start);
  const from = file.text.slice(start, end);
  const change = { source, path: file.fileName, offset: start, from, to };
  return { id: digest(change), ...change, operator, owner, line: line + 1, column: character + 1 };
}

export function applyFault(g: Graph, fault: Fault): Graph {
  const { path, offset, from, to, source } = fault;
  const input = g.files[path];
  requireThat(
    input !== undefined &&
      sha256(input) === source &&
      input.slice(offset, offset + from.length) === from &&
      digest({ source, path, offset, from, to }) === fault.id,
    "fault-preimage-mismatch",
  );
  return {
    ...g,
    files: { ...g.files, [path]: input.slice(0, offset) + to + input.slice(offset + from.length) },
  };
}

// Titles and identifiers from changed test bodies focus the search, without
// assuming the name of a file tells us which export the assertion protects.
export function focusOf(changes: Change[]) {
  const names = new Set<string>(),
    literals = new Set<string>(),
    changedValues = new Set<string>(),
    tests = new Set<string>();
  for (const { path, before, after } of changes.filter((c) => isTest(c.path))) {
    for (const [source, other] of [
      [before, after],
      [after, before],
    ] as const) {
      if (!source) continue;
      const file = parseSource(path, source);
      visit(file, (node) => {
        if (!ts.isCallExpression(node)) return;
        const test = testName(node);
        if (!test || test.group || other?.includes(node.getText(file))) return;
        tests.add(path + " > " + testScope(node));
        visit(node, (part) => {
          if (ts.isCallExpression(part) && assertion(part) && !other?.includes(part.getText(file))) {
            visit(part, (literal) => {
              if (!ts.isStringLiteralLike(literal)) return;
              const stem = literal.text.split("?")[0]!;
              if (stem.length >= 4 && stem.length <= 200) changedValues.add(stem);
            });
          }
          if (ts.isIdentifier(part)) names.add(part.text);
          if (ts.isStringLiteralLike(part) && part.text.length >= 3 && part.text.length <= 200)
            literals.add(part.text);
        });
      });
    }
  }
  return { names, literals, changedValues, tests: [...tests].sort() };
}

const operators = new Map([
  [">=", ">"],
  ["<=", "<"],
  [">", ">="],
  ["<", "<="],
  ["===", "!=="],
  ["!==", "==="],
  ["==", "!="],
  ["!=", "=="],
  ["&&", "||"],
  ["||", "&&"],
  ["+", "-"],
  ["-", "+"],
  ["*", "/"],
  ["/", "*"],
]);

function autoFaults(path: string, text: string, focus: ReturnType<typeof focusOf>, direct: boolean) {
  const file = parseSource(path, text),
    source = sha256(text);
  const stems = unique(
    [...focus.literals].map((value) => value.split("?")[0]!).filter((value) => value.length >= 4),
  ).slice(0, 512);
  const changed = [...focus.changedValues].slice(0, 512);
  const variants: { fault: Fault; score: number }[] = [];
  let capped = false;
  function offer(node: ts.Node, to: string, operator: string, priority: number) {
    const start = node.getStart(file);
    if (node.end - start > 600 || !to || to === node.getText(file)) return;
    if (variants.length >= 2000) {
      capped = true;
      return;
    }
    const owner = ownerOf(node);
    const context = file.text.slice(Math.max(0, start - 100), node.end + 100);
    const relevance = Number(stems.some((stem) => context.includes(stem)));
    const expression = node.getText(file);
    const inChangedCheck = changed.some((value) => expression.includes(value));
    const score =
      priority +
      (focus.names.has(owner) ? 40 : 0) +
      (direct ? 25 : 0) +
      relevance * 35 +
      (inChangedCheck ? 50 : 0);
    variants.push({ fault: make(file, source, start, node.end, to, operator, owner), score });
  }
  function walk(n: ts.Node) {
    if (ts.isTypeNode(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText(file),
        other = operators.get(op);
      if (other)
        offer(
          n.operatorToken,
          other,
          /^[<>]/.test(op) ? "boundary" : "operator",
          /^[<>]/.test(op) ? 20 : 12,
        );
      if (op === "??" || op === "||") offer(n, "(" + n.right.getText(file) + ")", "always-fallback", 13);
    } else if (ts.isConditionalExpression(n) || ts.isIfStatement(n)) {
      const condition = ts.isIfStatement(n) ? n.expression : n.condition;
      offer(condition, "!(" + condition.getText(file) + ")", "invert-condition", 9);
    } else if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
      offer(n, "(" + n.operand.getText(file) + ")", "drop-negation", 10);
    } else if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) {
      offer(n, n.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true", "boolean", 11);
    } else if (ts.isCallExpression(n)) {
      const arg = n.arguments[0];
      if (
        arg &&
        ts.isStringLiteralLike(arg) &&
        n.arguments.length > 1 &&
        !ts.isExpressionStatement(n.parent)
      ) {
        offer(n, arg.getText(file), "drop-transformation", 18);
      }
      if (ts.isPropertyAccessExpression(n.expression)) {
        const method = n.expression.name.text;
        const receiver = n.expression.expression.getText(file);
        if (/^(?:sort|toSorted|filter|reverse|toReversed)$/.test(method))
          offer(n, "(" + receiver + ")", "skip-" + method, 15);
        if (method === "find") offer(n, "(" + receiver + ")[0]", "first-record", 17);
        if (method === "some" || method === "every")
          offer(n.expression.name, method === "some" ? "every" : "some", "quantifier", 15);
      }
    } else if (ts.isPropertyAssignment(n) && focus.names.has(n.name.getText(file))) {
      offer(n.initializer, "undefined", "missing-field", 14);
    } else if (ts.isTemplateExpression(n) && n.templateSpans.length === 1) {
      const first = n.templateSpans[0]!;
      offer(n, JSON.stringify(n.head.text + first.literal.text), "drop-substitution", 16);
    }
    // Mutating a loop's progress/exit expression can hang a worker.
    if (
      ts.isForStatement(n) ||
      ts.isForInStatement(n) ||
      ts.isForOfStatement(n) ||
      ts.isWhileStatement(n) ||
      ts.isDoStatement(n)
    )
      walk(n.statement);
    else n.forEachChild(walk);
  }
  walk(file);
  return { variants, capped };
}

export function planFaults(
  files: Tree,
  targets: string[],
  direct: string[],
  focus: ReturnType<typeof focusOf>,
  custom: z.infer<typeof faultInput>[],
  limit: number,
  only?: string,
) {
  requireThat(
    Number.isSafeInteger(limit) && limit >= 0 && limit <= 32 && (only || limit >= custom.length),
    "invalid-fault-limit",
  );
  const requested = custom.map((item) => {
    const f = faultInput.parse(item),
      text = files[f.path];
    requireThat(
      targets.includes(f.path) && text && isSource(f.path) && !isTest(f.path),
      "fault-outside-targets",
    );
    const file = parseSource(f.path, text);
    const matches: number[] = [];
    for (let i = text.indexOf(f.from); i !== -1; i = text.indexOf(f.from, i + 1)) {
      if (!f.line || file.getLineAndCharacterOfPosition(i).line + 1 === f.line) matches.push(i);
      if (matches.length > 1) break;
    }
    requireThat(matches.length === 1, "fault-must-match-once");
    const start = matches[0]!;
    let owner = "<module>";
    visit(file, (n) => {
      if (n.getStart(file) <= start && start < n.end) owner = ownerOf(n);
    });
    return make(file, sha256(text), start, start + f.from.length, f.to, "specified", owner);
  });
  requireThat(unique(requested.map((f) => f.id)).length === requested.length, "duplicate-fault");
  let selected = requested.find((f) => f.id === only);
  let eligible = requested.length,
    capped = false;
  // Keep a bounded shortlist across the import graph. Otherwise a small
  // --limit could still retain thousands of variants per imported module.
  let shortlist: ReturnType<typeof autoFaults>["variants"] = [];
  for (const path of unique(targets)) {
    const batch = autoFaults(path, files[path]!, focus, direct.includes(path));
    capped ||= batch.capped;
    // Fault IDs include the path. Deduplicate within each module, keeping
    // only the best candidates across modules even for a controls-only run.
    const seen = new Set(requested.map((f) => f.id));
    const candidates = batch.variants
      .sort((a, b) => b.score - a.score)
      .filter(({ fault }) => {
        if (seen.has(fault.id)) return false;
        seen.add(fault.id);
        return true;
      });
    eligible += candidates.length;
    if (only) {
      selected ??= candidates.find((entry) => entry.fault.id === only)?.fault;
      continue;
    }
    if (limit === requested.length) continue;
    shortlist = [...shortlist, ...candidates]
      .sort(
        (a, b) =>
          b.score - a.score || a.fault.path.localeCompare(b.fault.path) || a.fault.offset - b.fault.offset,
      )
      .slice(0, limit - requested.length);
  }
  requireThat(!only || selected, "unknown-fault-id");
  const faults = selected ? [selected] : [...requested, ...shortlist.map((entry) => entry.fault)];
  return { faults, eligible, capped, single: !!only };
}
export function chooseFaults(...args: Parameters<typeof planFaults>) {
  return planFaults(...args).faults;
}

const count = z.int().nonnegative();
export const completionSchema = z.strictObject({
  status: z.enum(["plan", "partial", "complete"]),
  eligible: count,
  selected: count,
  omitted: count,
  attempted: count,
  conclusive: count,
  pending: count,
  reasons: z.array(z.string().min(1)),
});
type Trial = {
  outcome: string;
  old?: { reason?: string };
  next?: { reason?: string };
  mutated?: { reason?: string };
  challenged?: { reason?: string };
};
function progress(trials: Trial[], reasons: Set<string>) {
  let attempted = 0,
    conclusive = 0;
  for (const t of trials) {
    const first = t.old ?? t.mutated,
      second = t.next ?? t.challenged;
    if (
      !["time-budget", "failed-or-missing-controls", "existing-suite-unavailable"].includes(
        first?.reason ?? "",
      )
    )
      attempted++;
    if (t.outcome !== "inconclusive") conclusive++;
    else reasons.add(first?.reason ?? second?.reason ?? "incomparable-tests");
  }
  return { attempted, conclusive };
}
export function completion(plan: ReturnType<typeof planFaults>, incomplete: boolean, trials?: Trial[]) {
  const reasons = new Set<string>();
  const { eligible, capped, faults, single } = plan,
    selected = faults.length;
  if (capped) reasons.add("candidate-cap");
  if (incomplete) reasons.add("incomplete-scope");
  if (!eligible) reasons.add("no-candidates");
  if (eligible > selected) reasons.add(single ? "single-fault" : "fault-limit");
  const { attempted, conclusive } = progress(trials ?? [], reasons);
  return completionSchema.parse({
    status: !trials ? "plan" : reasons.size ? "partial" : "complete",
    eligible,
    selected,
    omitted: eligible - selected,
    attempted,
    conclusive,
    pending: eligible - attempted,
    reasons: [...reasons],
  });
}
// Older reports do not say how many faults were excluded. Preserve that
// distinction when reading a saved receipt.
export function validateCompletion(c: z.infer<typeof completionSchema> | undefined, trials: Trial[]) {
  if (!c) return;
  const reasons = new Set<string>();
  const { attempted, conclusive } = progress(trials, reasons);
  requireThat(
    c.status !== "plan" &&
      c.selected === trials.length &&
      c.eligible === c.selected + c.omitted &&
      c.attempted === attempted &&
      c.conclusive === conclusive &&
      c.pending === c.eligible - attempted &&
      [...reasons].every((r) => c.reasons.includes(r)) &&
      (c.status === "complete"
        ? !c.reasons.length && !!c.eligible && conclusive === c.eligible
        : c.reasons.length > 0),
    "invalid-mutation-completion",
  );
}
