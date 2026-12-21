import { parseDocument } from "yaml";
import type { Change } from "./evidence.js";

// Work only with simple invocations. Do not print arguments, environment
// variables or arbitrary shell text in the report.
function command(line: string) {
  const trimmed = line.trim().replace(/\s+#.*$/, "");
  const mask = trimmed.match(/\s*\|\|\s*(true|:|exit\s+0)\s*;?$/)?.[0];
  const raw = (mask ? trimmed.slice(0, -mask.length) : trimmed).trim().replace(/;$/, "");
  if (!raw || /[|;&<>\x60]/.test(raw)) return;
  const normalized = raw
    .replace(/\s+/g, " ")
    .replace(/^(npm|pnpm|yarn|bun) (?:run|run-script) /, "$1 ")
    .replace(/^npm (?:t|tst)(?= |$)/, "npm test");
  const name = normalized.match(
    /^(?:(?:npm|pnpm|yarn|bun) (?:test|lint|check|verify|typecheck|coverage|ci:test|build)(?::[\w.-]+)*|(?:npx )?(?:vitest|jest|eslint|tsc|playwright test|pytest|mocha|rstest)|go test|cargo test|python -m pytest)(?= |$)/,
  )?.[0];
  if (!name) return;
  const flag = / --passWithNoTests(?:[= ](true|false))?(?= |$)/g;
  const settings = [...normalized.matchAll(flag)];
  const key = normalized.replace(flag, "");
  const zero = settings.length === 1 && settings[0]![1] !== "false";
  const filters = new Set<string>();
  if (!/\b(?:lint|typecheck|eslint|tsc|build)\b/.test(name)) {
    // Keep only flag names. Test selectors can contain private data. Ignore
    // flags inside quoted values and commands without a selector argument.
    const tokens = raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    for (const [i, token] of tokens.entries()) {
      const match =
        /^(--(?:project|selectProjects|testNamePattern|testPathPatterns?|grep(?:-invert)?|filter|shard)|-[tkg])(?:=(.+))?$/.exec(
          token,
        );
      if (match && (match[2] || (tokens[i + 1] && !tokens[i + 1]!.startsWith("-")))) filters.add(match[1]!);
    }
  }
  return { name, key, mask: mask?.trim(), zero, filters };
}
function selection(before: ReturnType<typeof command>, after: ReturnType<typeof command>) {
  if (!before || !after || before.name !== after.name) return;
  const added = [...after.filters].filter((f) => !before.filters.has(f));
  if (added.length)
    return (
      "added a test selection filter (" +
      added.join(", ") +
      "). Check whether other jobs still run the remaining tests."
    );
  return;
}
// For a plain && chain, a trailing success fallback can swallow the
// failure of any earlier check. Do not split quoted or interpolated shell.
function invocations(line: string) {
  const plain = line.trim().replace(/\s+#.*$/, "");
  const mask = plain.match(/\s*\|\|\s*(?:true|:|exit\s+0)\s*;?$/)?.[0] ?? "";
  const body = plain.slice(0, plain.length - mask.length);
  const segments = /["'\x60$\\]/.test(body) ? [body] : body.split("&&");
  return segments.map((segment) => command(segment + mask)).filter((c) => c !== undefined);
}
export function commandChange(before: string, after: string) {
  const prior = command(before),
    next = command(after);
  const notes = [];
  if (next?.zero && !prior?.zero) notes.push("added --passWithNoTests and now allows zero tests.");
  if (next?.mask && !prior?.mask) notes.push("now masks failures with " + next.mask + ".");
  const filter = selection(prior, next);
  if (filter) notes.push(filter);
  if (notes.length) return notes.join(" ");
  if (prior && /^(?:true|:|exit 0|echo(?:\s|$))/.test(after.trim()))
    return "no longer runs " + prior.name + ".";
  return;
}
const workflow = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;
type Checked = NonNullable<ReturnType<typeof command>> & {
  path: string;
  job: string;
  optional: boolean;
  disabled: boolean;
};
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function steps(path: string, text?: string): Checked[] | undefined {
  if (text === undefined || !text.trim()) return [];
  try {
    const doc = parseDocument(text, { schema: "core", logLevel: "silent" });
    if (doc.errors.length || doc.warnings.length) return;
    const root: unknown = doc.toJS({ maxAliasCount: 40 });
    if (!object(root) || !object(root.jobs)) return;
    const result: Checked[] = [];
    const disabled = (v: unknown) =>
      v === false || v === "false" || (typeof v === "string" && /^\$\{\{\s*false\s*\}\}$/.test(v));
    const optional = (v: unknown) =>
      v === true || (typeof v === "string" && /^\$\{\{\s*true\s*\}\}$/.test(v));
    for (const [job, value] of Object.entries(root.jobs)) {
      if (!object(value)) return;
      if (!value.steps && value.uses) continue;
      if (!Array.isArray(value.steps)) return;
      for (const step of value.steps) {
        if (!object(step)) return;
        if (!step.run && step.uses) continue;
        if (typeof step.run !== "string") return;
        for (const check of step.run.split(/\r?\n/).flatMap(invocations)) {
          result.push({
            ...check,
            path,
            job,
            optional: optional(value["continue-on-error"]) || optional(step["continue-on-error"]),
            disabled: disabled(value.if) || disabled(step.if),
          });
        }
      }
    }
    return result;
  } catch {
    return;
  }
}

export function workflowChanges(
  changes: Change[],
  partial: boolean,
  add: (path: string, text: string) => void,
) {
  const original: Checked[] = [],
    current: Checked[] = [];
  for (const c of changes) {
    if (!workflow.test(c.path)) continue;
    const left = steps(c.path, c.before),
      right = steps(c.path, c.after);
    if (!left || !right) {
      partial = true;
      continue;
    }
    original.push(...left);
    current.push(...right);
  }
  // Cancel identical checks throughout the patch first, preserving
  // multiplicity across job renames, moves and workflow splits.
  const prior = new Set(original),
    remaining = new Set(current);
  const title = (c: Checked) => "Job " + JSON.stringify(c.job.slice(0, 100)) + " runs " + c.name;
  function pair(key: (step: Checked) => string, compare?: (a: Checked, b: Checked) => void) {
    const byCommand = Map.groupBy(remaining, key);
    for (const row of prior) {
      const next = byCommand.get(key(row))?.pop();
      if (!next) continue;
      remaining.delete(next);
      prior.delete(row);
      compare?.(row, next);
    }
  }
  pair((c) => JSON.stringify([c.key, c.disabled, c.optional, c.mask, c.zero]));
  function changed(a: Checked, b: Checked) {
    const prefix = title(b);
    if (!a.disabled && b.disabled) add(b.path, prefix + " in a disabled job or step (if: false).");
    if (!a.optional && b.optional)
      add(b.path, prefix + " with continue-on-error enabled, so failure can be ignored.");
    if (!a.mask && b.mask) add(b.path, prefix + " with " + b.mask + ", masking a failing exit status.");
    if (!a.zero && b.zero) add(b.path, prefix + " with --passWithNoTests, allowing zero tests.");
    const filter = selection(a, b);
    if (filter) add(b.path, prefix + " and " + filter);
    else if (a.key !== b.key) add(b.path, prefix + " with changed arguments. Review the selected checks.");
  }
  pair((c) => c.key, changed);
  pair((c) => JSON.stringify([c.path, c.job, c.name]), changed);
  if (!partial)
    for (const row of prior)
      add(
        row.path,
        "Job " +
          JSON.stringify(row.job.slice(0, 100)) +
          " had a " +
          row.name +
          " command removed. Check for a replacement.",
      );
  for (const c of remaining)
    if (c.mask || c.zero || c.optional || c.disabled)
      changed({ ...c, mask: undefined, zero: false, disabled: false, optional: false }, c);
}
