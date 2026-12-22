import type { Patch } from "../defect-model/diff.js";
import { operationTokens, section } from "../defect-model/operations.js";
import { sides } from "../defect-model/roles.js";

type Counts = Record<string, number>;

// Context controls are present in both the code model and its ablation.
const subject = {
  cond: /\b(?:when|only|after|before|while|during|without|unless|always|default|if|still|sometimes|instead|no longer|missing|wrong|incorrect|incorrectly|broken|breaks?|bug|regression|fails?|failure|error|invalid|avoid|prevent|handle|allow|previously|correctly|now)\b/i,
  infra:
    /\b(?:build|bundl(?:er?|ing)|ci|docker|run(?:ner)?|env|deploy|core|dist|binary|install|packag(?:e|ing)|config|flag|breaking|migrate|switch|import|module|generate)\b/i,
  deps: /\b(?:deps?|dependencies|dependency|upgrades?|bump|publish|release|release[- ]notes|version|packages?)\b/i,
  maintenance:
    /\b(?:docs?|documentation|readme|changelog|translate|translations?|i18n|format|cleanup|clean up|rename|remove unused|tests?|lint|prettier|refactor(?:ing)?|typo|styles?|perf)\b/i,
  bound:
    /\b(?:fix(?:ed|es)?|bug(?:fix)?|regression|resolve|prevent|avoid|incorrect|handle|ensure|revert|restore)\b/i,
  feature:
    /\b(?:feat(?:ure)?|add(?:ed)?|enable|support|allow|expose|new|implement|introduce|include|provide)\b/i,
  tooling: /^(?:chore|ci|build|docs|test|style|perf|refactor|fix|feat|revert)(?:\(.{1,100}\))?!?:/i,
  ticket: /\b[A-Z]{2,8}-\d+/,
  code: /\x60|[a-z][A-Z][a-z]|\w\(\)/,
  follow: /\b(?:follow.?up|correct|bugfix|previous|also|fix(?:es|ed)?|regression)\b/i,
  version: /\b[vV]?\d+\.\d+/,
  problem: /\b(?:root cause|repro|issue|regress|bug|broken|prevent|instead|avoid|problem|fail\w*)\b/i,
};
const details = {
  problem: subject.problem,
  issue:
    /\b(?:fix(?:ed|es)?|close[sd]?|resolves?|addresses?|refs?|references?|see|part of|related to|follow[- ]?up|after|based on|revert)\b.{0,30}(?:#\d+|\w+-\d+|github\.com)/i,
  code: subject.code,
  follow: subject.follow,
};
function prompts(c: Counts, title: string, body: string) {
  for (const [k, v] of Object.entries(subject)) c["subject." + k] = Number(v.test(title));
  for (const [k, v] of Object.entries(details)) c["details." + k] = Number(v.test(body));
  c["subject.num"] = title.match(/\b\d+\b/g)?.length ?? 0;
  c["details.num"] = body.match(/\b\d+\b/g)?.length ?? 0;
  c["details.cases"] = body.match(/\b[a-z]+[A-Z]\w*/g)?.length ?? 0;
}

function area(path: string) {
  if (
    /(?:^|\/)(?:docs?|documentation|www|site|examples?|website|storybook|demos?|samples?|playground)(?:\/|$)|\.(?:mdx?|txt|rst|stories\.\w+)$/i.test(
      path,
    )
  )
    return "docs";
  if (
    /(?:^|\/)(?:dist|vendor|generated|build|__generated__)(?:\/|$)|\.min\.|\.generated\.|\.g\.|\.snap$|(?:^|\/)(?:pnpm-|package-)?(?:lock|yarn.lock|bun.lock)|\.lock$/i.test(
      path,
    )
  )
    return "generated";
  if (
    /(?:^|\/)(?:\.github|scripts?|tools?|docker|ci|\.circleci|\.ci|configs?)(?:\/|$)|(?:^|\/)(?:tsconfig|package|composer)\.json$|\.config\.|dockerfile|\.y[a]?ml$/i.test(
      path,
    )
  )
    return "config";
  if (/\.(?:css|scss|html|less|svg|sass)$/i.test(path)) return "style";
  if (
    /\.(?:json|csv|xml|po|properties)$/i.test(path) &&
    !/(?:^|\/)(?:migrations?|data|schema)(?:\/|$)/i.test(path)
  )
    return "resource";
  if (/(?:^|\/)(?:lib|server|core|api|shared|runtime|packages?|sdk|client)(?:\/|$)/i.test(path))
    return "common";
  return null;
}

const stop = new Set(
  "true null undefined false return void import string number default export let const boolean var function from type this await new require if else as object any unknown then Promise async error value result data all it test describe expect def public class is of self super int fn for while set get throw extends break yield use and".split(
    " ",
  ),
);
const context = new Set(["id", "call", "key", "prop", "string", "number"]);
const guard = new Set(["branch", "exit", "check", "loop", "compare", "empty"]);
const effect = new Set(["async", "write", "call", "error"]);

function vocabulary() {
  return {
    names: new Set<string>(),
    sub: new Set<string>(),
    syntax: new Set<string>(),
    roles: new Set<string>(),
    shape: new Set<string>(),
    operators: new Set<string>(),
    guard: new Set<string>(),
    effect: new Set<string>(),
  };
}

const vocabularyLimit = 13_000;
type Vocabulary = ReturnType<typeof vocabulary>;

// Anonymous roles capture control structure. Syntax preserves the exact
// operator. A guard or effect also records its two literal neighbors so
// an argument substitution can affect the score without changing roles.
function scan(line: string, v: Vocabulary) {
  const { words, kinds } = operationTokens(line);
  const piece = (i: number) => (context.has(kinds[i] ?? "") ? kinds[i]! : (words[i] ?? "_"));
  let count = 0;
  for (const [i, k] of kinds.entries()) {
    if (k === "punct") continue;
    const word = words[i]!;
    const role = (kinds[i - 1] ?? "_") + " " + k + " " + (kinds[i + 1] ?? "_");
    const syntax = piece(i - 1) + " " + piece(i) + " " + piece(i + 1);
    if (v.roles.size < vocabularyLimit) v.roles.add(role);
    if (v.syntax.size < vocabularyLimit) v.syntax.add(syntax);
    if (
      (k === "call" || k === "id" || k === "prop" || k === "key") &&
      word.length >= 3 &&
      !stop.has(word)
    ) {
      if (v.names.size < vocabularyLimit) v.names.add(word);
      if (v.sub.size < 2800)
        for (const t of word
          .replace(/([a-z])([A-Z])/g, "$1 $2")
          .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
          .toLowerCase()
          .match(/[a-z]{2,26}/g) ?? [])
          v.sub.add(t);
    }
    if (!guard.has(k) && !effect.has(k)) continue;
    count++;
    const exact = guard.has(k) ? v.guard : v.effect;
    if (exact.size < vocabularyLimit)
      exact.add((words[i - 1] ?? "_") + " " + word + " " + (words[i + 1] ?? "_"));
    if (v.operators.size < vocabularyLimit) v.operators.add(word + " " + role);
    if (v.shape.size < vocabularyLimit) v.shape.add(syntax);
  }
  return { count, length: words.length };
}

const assertions = {
  expect: /\b(?:assert|expect|should|toBe|toEqual)\b/g,
  suite: /\b(?:test|it|describe)\s*\(/g,
  mocks: /\b(?:mock|spy|fake|stub)\w*/gi,
  edge: /\b(?:reject|throws?|false|null|true|undefined|error|empty|missing|fail|invalid|negative|edge|broken|regression|no|not|without|when)\b/gi,
};

export function structure(files: Patch[], counts: Counts, title: string, body: string, remaining: number) {
  prompts(counts, title, body);
  const old = vocabulary(),
    next = vocabulary(),
    roots = new Set(),
    ext = new Set(),
    dirs = new Set();
  const bump = (k: string, n = 1) => {
    if (n) counts[k] = (counts[k] ?? 0) + n;
  };
  let clipped = false;
  for (const file of files) {
    if (file.binary || file.nonRegular) continue;
    const parts = file.path.split("/");
    const kind = section(file);
    const name = kind === "tests" ? null : area(file.path);
    roots.add(parts[0]);
    dirs.add(parts.slice(0, -1).join("/"));
    ext.add(parts.at(-1)!.split(".").at(-1));
    bump("file.paths", file.path.length);
    bump("file.depth", parts.length);
    if (file.removed) bump(file.added ? "file.edited" : "file.removed");
    if (name) {
      bump("file." + name + ".n");
      bump("file." + name + ".add", file.added);
      bump("file." + name + ".rem", file.removed);
    }
    if (kind !== "existing" && kind !== "new" && kind !== "tests" && name !== "config") continue;
    if (!remaining) {
      clipped = true;
      continue;
    }
    let active = false,
      changed = false;
    for (const [left, right] of sides(file.diff)) {
      if (left.length + right.length > remaining) clipped = true;
      if (!remaining) break;
      const l = left.slice(0, remaining);
      remaining -= l.length;
      const r = right.slice(0, remaining);
      remaining -= r.length;
      if (kind === "tests") {
        for (const [key, rx] of Object.entries(assertions)) {
          bump("test." + key, r.match(rx)?.length ?? 0);
          bump("test.was" + key, l.match(rx)?.length ?? 0);
        }
        continue;
      }
      if (l && r) {
        changed = true;
        bump("edit.replaced");
        bump("edit.changed", Math.min(l.length, r.length));
      } else bump("edit.pure");
      if (l) scan(l, old);
      if (r) {
        const { length, count } = scan(r, next);
        if (length) bump("edit.source");
        if (count) {
          active = true;
          bump("edit.task");
        } else if (r.trim()) bump("edit.static");
        bump("edit.acted", count);
        bump("edit.words", length);
      }
    }
    if (active) bump("edit.active");
    if (changed) bump("edit.touched");
  }
  for (const key of Object.keys(next) as (keyof Vocabulary)[]) {
    for (const w of next[key]) if (!old[key].has(w)) bump("add." + key);
    if (old[key].size >= vocabularyLimit || next[key].size >= vocabularyLimit) clipped = true;
  }
  counts["file.dir"] = dirs.size;
  counts["file.root"] = roots.size;
  counts["file.ext"] = ext.size;
  return clipped || old.sub.size >= 2800 || next.sub.size >= 2800;
}
