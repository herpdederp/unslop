import { posix } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { canonical, digest, distinct, filePath, id, reason, requireThat, type Tree } from "../core.js";
import { isSource, isTest, parseSource, visit } from "../analysis/syntax.js";

const key = z
  .string()
  .min(1)
  .max(120)
  .refine((s) => !Object.hasOwn(Object.prototype, s) && s !== "prototype");
const subject = z.strictObject({
  path: filePath.refine((p) => isSource(p) && !isTest(p) && !p.includes("#")),
  export: key,
  select: z
    .array(z.union([key, z.int().nonnegative()]))
    .max(12)
    .optional(),
});
const common = { id, requirement: reason, subject };
const args = z.array(z.json()).max(32);
const result = z.union([z.strictObject({ returns: z.json() }), z.strictObject({ throws: reason })]);
const example = z.strictObject({ args, expect: result });
const rows = z.array(example).min(1).max(48);
const index = z.int().nonnegative();
export const contracts = z.strictObject({
  rules: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({
          ...common,
          kind: z.literal("boundary"),
          args,
          index,
          at: z.number(),
          step: z.number().positive().default(1),
          expected: z.tuple([result, result, result]),
        }),
        z.strictObject({
          ...common,
          kind: z.literal("null-empty"),
          args,
          index,
          empty: z.union([z.literal(""), z.tuple([]), z.strictObject({})]),
          expected: z.tuple([result, result]),
        }),
        z.strictObject({ ...common, kind: z.literal("state"), steps: rows.min(2) }),
        z.strictObject({ ...common, kind: z.enum(["order", "accounts", "records"]), rows, index }),
        z.strictObject({ ...common, kind: z.enum(["partial-failure", "examples"]), rows }),
        z.strictObject({
          ...common,
          kind: z.literal("agreement"),
          peer: subject,
          inputs: z.array(args).min(1).max(48),
        }),
      ]),
    )
    .min(1)
    .max(64)
    .refine((rules) => distinct(rules.map((rule) => rule.id))),
});
export type Contracts = z.infer<typeof contracts>;
type Subject = z.infer<typeof subject>;
type Example = z.infer<typeof example>;
type Rule = Contracts["rules"][number];
type Probe = {
  id: string;
  rule: string;
  kind: Rule["kind"];
  requirement: string;
  subject: Subject;
  steps: Example[];
  peer?: Subject;
  input?: Example["args"];
};

function permutations(values: unknown[]) {
  requireThat(values.length >= 2 && values.length <= 200, "expected-two-to-200-records");
  const alternatives = [values, values.toReversed(), [...values.slice(1), values[0]]];
  if (values.length <= 4) {
    const generate = (prefix: unknown[], rest: unknown[]) => {
      if (!rest.length) alternatives.push(prefix);
      else rest.forEach((v, i) => generate([...prefix, v], rest.toSpliced(i, 1)));
    };
    generate([], values);
  }
  const outputs = [...new Map(alternatives.map((a) => [canonical(a), a])).values()];
  requireThat(outputs.length >= 2, "need-distinct-records");
  return outputs;
}
export function expand(input: Contracts) {
  const probes: Probe[] = [];
  for (const rule of input.rules) {
    let sequence = 0;
    const append = (steps: Example[], peer?: Subject, input?: Example["args"]) => {
      requireThat(probes.length < 256, "too-many-probes");
      probes.push({
        id: rule.id + "." + ++sequence,
        rule: rule.id,
        kind: rule.kind,
        subject: rule.subject,
        requirement: rule.requirement,
        steps,
        peer,
        input,
      });
    };
    if (rule.kind === "boundary" || rule.kind === "null-empty") {
      requireThat(rule.index < rule.args.length, "argument-index-out-of-range");
      const values =
        rule.kind === "boundary" ? [rule.at - rule.step, rule.at, rule.at + rule.step] : [null, rule.empty];
      requireThat(
        distinct<unknown>(values) && values.every((v) => typeof v !== "number" || Number.isFinite(v)),
        "invalid-boundary",
      );
      values.forEach((value, i) =>
        append([{ args: rule.args.with(rule.index, value), expect: rule.expected[i]! }]),
      );
    } else if (rule.kind === "state") append(rule.steps);
    else if (rule.kind === "agreement") {
      requireThat(canonical(rule.subject) !== canonical(rule.peer), "agreement-requires-distinct-subjects");
      for (const input of rule.inputs) append([], rule.peer, input);
    } else {
      for (const item of rule.rows) {
        if (!("index" in rule)) {
          append([item]);
          continue;
        }
        const records = item.args[rule.index];
        requireThat(Array.isArray(records), "order-requires-array-argument");
        for (const variant of permutations(records))
          append([{ args: item.args.with(rule.index, variant as typeof records), expect: item.expect }]);
      }
    }
  }
  return probes;
}

function literal(value: unknown) {
  const json = JSON.stringify(value);
  return json.includes('"__proto__"') ? "JSON.parse(" + JSON.stringify(json) + ")" : json;
}
function call(name: string, subject: Subject, args: Example["args"]) {
  let expr = "(await " + name + "(..." + literal(args) + "))";
  for (const k of subject.select ?? []) expr += "?.[" + literal(k) + "]";
  return expr;
}
function definition(name: string, subject: Subject) {
  return (
    "  const " +
    name +
    " = (await import(" +
    literal("./" + subject.path) +
    "))[" +
    literal(subject.export) +
    "]\n  if (typeof " +
    name +
    ' !== "function") throw new Error("Missing callable export")'
  );
}

// Render portable, inspectable Vitest files. Only the rule writer supplies
// expected values. No outputs are copied from the implementation under test.
export function generatedTests(probes: Probe[]) {
  if (!probes.length) return {};
  const lines = [
    'import { expect, it, vi } from "vitest"',
    "",
    "async function outcome(call) {",
    "  try {",
    "    return { returns: await call() }",
    "  } catch (error) {",
    "    if (/^(?:ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|ERR_LOAD_URL)$/.test(error?.code)) throw error",
    "    return { throws: error instanceof Error ? error.message : String(error) }",
    "  }",
    "}",
    "",
  ];
  for (const p of probes) {
    lines.push(
      "it(" + literal(p.id) + ", async () => {",
      "  vi.resetModules()",
      definition("subject", p.subject),
    );
    if (p.peer) {
      lines.push(
        definition("peer", p.peer),
        "  const left = " + call("subject", p.subject, p.input!),
        "  const right = " + call("peer", p.peer, p.input!),
        '  if (left === undefined && right === undefined) throw new Error("Both values are missing")',
        "  expect(left).toStrictEqual(right)",
      );
    }
    for (const step of p.steps) {
      const value = call("subject", p.subject, step.args);
      lines.push(
        "  expect(await outcome(async () => " + value + ")).toStrictEqual(" + literal(step.expect) + ")",
      );
    }
    lines.push("})", "");
  }
  const output = lines.join("\n");
  requireThat(Buffer.byteLength(output) <= 2_000_000, "generated-suite-too-large");
  return { ["unslop-" + digest(output).slice(0, 12) + ".test.mjs"]: output };
}

// Open questions for the reviewer. A syntactic cue alone is never a detected
// fault or a reason to generate an assertion with a guessed expected value.
export function coverageHints(files: Tree, paths: string[]) {
  const hints: { path: string; line: number; kind: string; subject: string; question: string }[] = [];
  const seen = new Set<string>();
  const names = new Map<string, string>();
  for (const path of paths) {
    const file = parseSource(path, files[path]!);
    visit(file, (node) => {
      if (hints.length >= 100) return;
      const add = (kind: string, question: string) => {
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
        const key = [path, kind, line].join(":");
        if (seen.has(key)) return;
        seen.add(key);
        hints.push({
          path,
          line,
          kind,
          subject: node.getText(file).split(/\r?\n/)[0]!.slice(0, 160),
          question,
        });
      };
      if (ts.isBinaryExpression(node)) {
        const op = node.operatorToken.getText(file);
        if (/^[<>]=?$/.test(op))
          add(
            "boundary",
            "What should happen just below, at and just above " +
              node.right.getText(file).slice(0, 80) +
              "?",
          );
        if (op === "??" || op === "||" || node.right.kind === ts.SyntaxKind.NullKeyword)
          add("null-empty", "Should null and empty input behave differently?");
      }
      if (ts.isPropertyAccessExpression(node)) {
        const method = node.name.text;
        if (node.questionDotToken || method === "length")
          add("null-empty", "What if this input is missing or empty?");
        if (/^(?:sort|reverse|toSorted|find|findLast|at)$/.test(method))
          add("order", "Should repeating this request with a different order change the result?");
        if (/^(?:find|some|every|filter)$/.test(method))
          add("records", "What if the first record belongs to someone else?");
      }
      if (ts.isIdentifier(node) && /^(?:user|tenant|account|customer|deal)Id$/i.test(node.text))
        add("accounts", "Does changing the active account keep the records separate?");
      if (ts.isIdentifier(node) && /cache|previous|updatedAt|expires|stale|refresh/i.test(node.text))
        add("state", "Does reading again after a change return the current state?");
      if (
        ts.isCatchClause(node) ||
        (ts.isCallExpression(node) && /^Promise\.all/.test(node.expression.getText(file)))
      )
        add("partial-failure", "What should be returned if just one operation fails?");
      if (ts.isFunctionDeclaration(node) && node.name) {
        const name = node.name.text,
          other = names.get(name);
        if (other && other !== path)
          add("agreement", "Should this rule agree with " + posix.normalize(other) + "?");
        else names.set(name, path);
      }
    });
  }
  return hints;
}
