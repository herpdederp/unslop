import type { Landing, Patch } from "./patches.js";
import type { Terms } from "./repeats.js";
import { hunks, near, operations, roles, section, tokens, type Role } from "./tokens.js";

// Everything the ranking knows about one change, as counts. As with the
// patterns in tokens.ts, the weights in model.json depend on each detail here.
type Counts = Record<string, number>;
const codeLimit = 131_072;

const trailers =
  /^(?:co-?authored-by|signed-off-by|reviewed-by|acked-by|tested-by|change-id|reviewed-on|generated-by|authored-by|cc):.*$/gim;
const plain = (text: string) => text.replace(trailers, "").replace(/(?:https?:\/\/|@)\S+/g, " ");

// GitHub's merge commits carry the pull request's title in their second line.
function splitMessage(subject: string, message: string) {
  const lines = plain(message.slice(0, 32_000))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const merge = /^merge (?:pull|branch)/i.test(subject) && lines.length > 1;
  return {
    title: plain((merge ? lines[1]! : subject).slice(0, 2048)),
    body: lines
      .slice(merge ? 2 : 1)
      .join(" ")
      .slice(0, 8192),
  };
}

const split = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
function add(words: Set<string>, text: string) {
  for (const word of split(text).match(/[a-z]{2,22}/g) ?? []) words.add(word);
}
function overlap(a: Set<string>, b: Set<string>) {
  let count = 0;
  for (const word of a) if (b.has(word)) count++;
  return count;
}

const subjects = {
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
  problem: subjects.problem,
  issue:
    /\b(?:fix(?:ed|es)?|close[sd]?|resolves?|addresses?|refs?|references?|see|part of|related to|follow[- ]?up|after|based on|revert)\b.{0,30}(?:#\d+|\w+-\d+|github\.com)/i,
  code: subjects.code,
  follow: subjects.follow,
};
function messageCounts(title: string, body: string): Counts {
  const numbers = (text: string) => text.match(/\b\d+\b/g)?.length ?? 0;
  const counts: Counts = {
    "subject.num": numbers(title),
    "details.num": numbers(body),
    "details.cases": body.match(/\b[a-z]+[A-Z]\w*/g)?.length ?? 0,
  };
  for (const [key, pattern] of Object.entries(subjects))
    counts["subject." + key] = Number(pattern.test(title));
  for (const [key, pattern] of Object.entries(details))
    counts["details." + key] = Number(pattern.test(body));
  return counts;
}

const notes =
  /(?:^|\/)(?:changelogs?|changes|news|releases?|\.changesets?|notes?|changesets?|release-notes?)(?:[./]|$)/i;
const side = () => ({
  names: new Set<string>(),
  patterns: new Set<string>(),
  shapes: new Set<string>(),
});

// What the message, the paths and the code of a change talk about.
export function measure({ subject, message, files }: Landing) {
  const { title, body } = splitMessage(subject, message);
  const counts: Counts = {
    title: title.length,
    body: body.length,
    files: files.length,
    ...messageCounts(title, body),
  };
  const count = (key: string, n = 1) => (counts[key] = (counts[key] ?? 0) + n);
  const words = {
    title: new Set<string>(),
    body: new Set<string>(),
    path: new Set<string>(),
    prod: new Set<string>(),
    del: new Set<string>(),
    tests: new Set<string>(),
    note: new Set<string>(),
  };
  add(words.title, title);
  add(words.body, body);
  const before = side(),
    after = side();
  let remaining = codeLimit;
  function scan(text: string, area: string, incoming: boolean, local: Set<string>) {
    const list = tokens(text);
    const target = incoming ? after : before;
    count(area + (incoming ? ".tokens" : ".replaced"), list.length);
    for (const [i, { text: word, role }] of list.entries()) {
      if (role === "punct") continue;
      if (incoming) count("kind." + role);
      if (role !== "string" && /^[a-zA-Z_]/.test(word)) {
        const terms = incoming ? words.prod : words.del;
        if (terms.size < (incoming ? 1500 : 800)) add(terms, word);
        target.names.add(word);
      }
      const shape = roles(near(list, i));
      target.shapes.add(shape);
      if (!operations.has(role)) continue;
      local.add(word + "\0" + shape);
      target.patterns.add(word + "\0" + shape);
    }
  }
  for (const file of files) {
    if (file.unreadable) continue;
    const area = section(file);
    if (words.path.size < 300) add(words.path, file.path);
    count("lines", file.added + file.removed);
    count("added", file.added);
    count(area + ".n");
    count(area + ".lines", file.added);
    count(area + ".del", file.removed);
    const source = area === "existing" || area === "new",
      note = notes.test(file.path);
    if ((!source && !note && area !== "tests") || !remaining) continue;
    const removed = new Set<string>(),
      added = new Set<string>();
    for (const hunk of hunks(file.diff))
      for (const [index, raw] of hunk.entries()) {
        const incoming = index === 1;
        count(area + (incoming ? ".chars" : ".left"), raw.length);
        if (note && incoming && words.note.size < 400) add(words.note, raw.slice(0, 4000));
        if (!source && area !== "tests") continue;
        const text = raw.slice(0, remaining);
        remaining -= text.length;
        if (source) scan(text, area, incoming, incoming ? added : removed);
        else if (incoming && words.tests.size < 950) add(words.tests, text.slice(0, 24_000));
      }
    const same = overlap(added, removed);
    count(area + ".incoming", added.size - same);
    count(area + ".dropped", removed.size - same);
  }
  // An edit repeated in many files counts once here, and once per file in
  // "incoming" and "dropped".
  const fresh = new Set<string>();
  for (const name of after.names) if (!before.names.has(name)) add(fresh, name);
  counts.deltaAtoms = after.names.size - overlap(before.names, after.names);
  counts.deltaOps = after.patterns.size - overlap(before.patterns, after.patterns);
  counts.deltaShapes = after.shapes.size - overlap(before.shapes, after.shapes);
  counts.inTitle = overlap(words.title, fresh);
  counts.inTests = overlap(words.tests, fresh);
  for (const [name, terms] of Object.entries(words)) counts[name + ".distinct"] = terms.size;
  for (const [left, right] of [
    ["note", "title"],
    ["note", "body"],
    ["note", "tests"],
    ["path", "title"],
    ["path", "body"],
    ["prod", "title"],
    ["prod", "body"],
    ["prod", "tests"],
    ["tests", "title"],
    ["tests", "body"],
  ] as const)
    counts[left + "." + right] = overlap(words[left], words[right]);
  editCounts(files, count);
  const first = (terms: Set<string>) => new Set([...terms].slice(0, 512));
  const terms: Terms = { title: first(words.title), body: first(words.body), path: first(words.path) };
  return { counts, terms };
}

// What a file outside the tests is for, by its path alone.
function purpose(path: string) {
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

const ordinary = new Set(
  "true null undefined false return void import string number default export let const boolean var function from type this await new require if else as object any unknown then Promise async error value result data all it test describe expect def public class is of self super int fn for while set get throw extends break yield use and".split(
    " ",
  ),
);
const anonymous = new Set<Role>(["id", "call", "key", "prop", "string", "number"]);
const named = new Set<Role>(["call", "id", "prop", "key"]);
const guards = new Set<Role>(["branch", "exit", "check", "loop", "compare", "empty"]);
const effects = new Set<Role>(["async", "write", "call", "error"]);
const checks = {
  expect: /\b(?:assert|expect|should|toBe|toEqual)\b/g,
  suite: /\b(?:test|it|describe)\s*\(/g,
  mocks: /\b(?:mock|spy|fake|stub)\w*/gi,
  edge: /\b(?:reject|throws?|false|null|true|undefined|error|empty|missing|fail|invalid|negative|edge|broken|regression|no|not|without|when)\b/gi,
};
const vocabulary = () => ({
  names: new Set<string>(),
  sub: new Set<string>(),
  syntax: new Set<string>(),
  roles: new Set<string>(),
  shape: new Set<string>(),
  operators: new Set<string>(),
  guard: new Set<string>(),
  effect: new Set<string>(),
});
type Vocabulary = ReturnType<typeof vocabulary>;

function learn(text: string, seen: Vocabulary) {
  const list = tokens(text);
  const keep = (key: keyof Vocabulary, value: string) => {
    if (seen[key].size < 13_000) seen[key].add(value);
  };
  let acted = 0;
  for (const [i, { text: word, role }] of list.entries()) {
    if (role === "punct") continue;
    const local = near(list, i);
    const shape = roles(local);
    const syntax = local.map((t) => (t && anonymous.has(t.role) ? t.role : (t?.text ?? "_"))).join(" ");
    keep("roles", shape);
    keep("syntax", syntax);
    if (named.has(role) && word.length >= 3 && !ordinary.has(word)) {
      keep("names", word);
      if (seen.sub.size < 2800)
        for (const part of split(word).match(/[a-z]{2,26}/g) ?? []) seen.sub.add(part);
    }
    if (!guards.has(role) && !effects.has(role)) continue;
    acted++;
    // Keep the literal neighbors, so that a swapped argument counts as new.
    keep(guards.has(role) ? "guard" : "effect", local.map((t) => t?.text ?? "_").join(" "));
    keep("operators", word + " " + shape);
    keep("shape", syntax);
  }
  return { acted, words: list.length };
}

// What kind of edit it is: where it lands, what it replaces and which
// vocabulary it brings in.
function editCounts(files: Patch[], count: (key: string, n?: number) => void) {
  const old = vocabulary(),
    next = vocabulary();
  const roots = new Set<string>(),
    folders = new Set<string>(),
    extensions = new Set<string>();
  let remaining = codeLimit;
  for (const file of files) {
    if (file.unreadable) continue;
    const area = section(file),
      where = area === "tests" ? null : purpose(file.path);
    const parts = file.path.split("/");
    roots.add(parts[0]!);
    folders.add(parts.slice(0, -1).join("/"));
    extensions.add(parts.at(-1)!.split(".").at(-1)!);
    count("file.paths", file.path.length);
    count("file.depth", parts.length);
    if (file.removed) count(file.added ? "file.edited" : "file.removed");
    if (where) {
      count("file." + where + ".n");
      count("file." + where + ".add", file.added);
      count("file." + where + ".rem", file.removed);
    }
    if (area !== "existing" && area !== "new" && area !== "tests" && where !== "config") continue;
    let active = false,
      changed = false;
    for (const [left, right] of hunks(file.diff)) {
      if (!remaining) break;
      const removed = left.slice(0, remaining);
      remaining -= removed.length;
      const added = right.slice(0, remaining);
      remaining -= added.length;
      if (area === "tests") {
        for (const [key, pattern] of Object.entries(checks)) {
          count("test." + key, added.match(pattern)?.length ?? 0);
          count("test.was" + key, removed.match(pattern)?.length ?? 0);
        }
        continue;
      }
      if (removed && added) {
        changed = true;
        count("edit.replaced");
        count("edit.changed", Math.min(removed.length, added.length));
      } else count("edit.pure");
      if (removed) learn(removed, old);
      if (!added) continue;
      const { acted, words } = learn(added, next);
      if (words) count("edit.source");
      if (acted) {
        active = true;
        count("edit.task");
      } else if (added.trim()) count("edit.static");
      count("edit.acted", acted);
      count("edit.words", words);
    }
    if (active) count("edit.active");
    if (changed) count("edit.touched");
  }
  for (const [key, seen] of Object.entries(next))
    count("add." + key, seen.size - overlap(seen, old[key as keyof Vocabulary]));
  count("file.root", roots.size);
  count("file.dir", folders.size);
  count("file.ext", extensions.size);
}
