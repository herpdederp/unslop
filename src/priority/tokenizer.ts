import type { Patch } from "../defect-model/diff.js";
import { operations, operationTokens, section } from "../defect-model/operations.js";
import { sides } from "../defect-model/roles.js";
import { structure } from "./structure.js";

// One input is one landing. Keep its Git message, paths and changed code in
// separate channels so the effect of code tokens can be measured on its own.
export const codeLimit = 131_072;
const messageLimit = 32_000;
const notes =
  /(?:^|\/)(?:changelogs?|changes|news|releases?|\.changesets?|notes?|changesets?|release-notes?)(?:[./]|$)/i;
const trailers =
  /^(?:co-?authored-by|signed-off-by|reviewed-by|acked-by|tested-by|change-id|reviewed-on|generated-by|authored-by|cc):.*$/gim;
const clean = (s: string) => s.replace(trailers, "").replace(/(?:https?:\/\/|@)\S+/g, " ");

// Split acronyms, camelCase, snake_case and path separators the same way.
// This vocabulary targets English terms. The code lexer retains Unicode.
export function pieces(text: string) {
  return (
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z]{2,22}/g) ?? []
  );
}
type Words = Set<string>;
function add(set: Words, text: string) {
  for (const token of pieces(text)) set.add(token);
}
function overlap(a: Words, b: Words) {
  let count = 0;
  for (const term of a) if (b.has(term)) count++;
  return count;
}

function gitText(subject: string, message: string) {
  const lines = clean(message.slice(0, messageLimit))
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const merge = /^merge (?:pull|branch)/i.test(subject) && lines.length > 1;
  const header = merge ? lines[1]! : subject;
  const rest = lines.slice(merge ? 2 : 1).join(" ");
  return {
    title: clean(header.slice(0, 2048)),
    body: rest.slice(0, 8192),
    clipped: message.length > messageLimit || header.length > 2048 || rest.length > 8192,
  };
}

function side() {
  return { atoms: new Set<string>(), patterns: new Set<string>(), shapes: new Set<string>() };
}

export type Observation = {
  counts: Record<string, number>;
  terms: { title: string[]; body: string[]; path: string[] };
  clipped: boolean;
  skippedFiles: number;
};

export function reviewTokens(files: Patch[], subject: string, message: string): Observation {
  const text = gitText(subject, message);
  let clipped = text.clipped,
    skippedFiles = 0;
  const counts: Record<string, number> = {
    title: text.title.length,
    body: text.body.length,
    files: files.length,
    lines: 0,
    added: 0,
  };
  const words = {
    title: new Set(pieces(text.title)),
    body: new Set(pieces(text.body)),
    path: new Set<string>(),
    prod: new Set<string>(),
    del: new Set<string>(),
    tests: new Set<string>(),
    note: new Set<string>(),
  };
  const before = side(),
    after = side();
  let remaining = codeLimit;
  function bump(key: string, n = 1) {
    if (n) counts[key] = (counts[key] ?? 0) + n;
  }

  // The input often starts or ends inside a statement. Only join tokens
  // from one side of the same hunk. Count the operation's spelling with
  // the roles on either side, separately from the anonymous shape.
  function scan(line: string, incoming: boolean, area: string, local: Words) {
    const { words: tokens, kinds } = operationTokens(line);
    const target = incoming ? after : before;
    bump(area + (incoming ? ".tokens" : ".replaced"), tokens.length);
    for (const [j, t] of tokens.entries()) {
      const kind = kinds[j]!;
      if (kind === "punct") continue;
      if (incoming) bump("kind." + kind);
      if (kind !== "string" && /^[a-zA-Z_]/.test(t)) {
        const terms = incoming ? words.prod : words.del;
        if (terms.size < (incoming ? 1500 : 800)) add(terms, t);
        else clipped = true;
        target.atoms.add(t);
      }
      const shape = [kinds[j - 1] ?? "_", kind, kinds[j + 1] ?? "_"].join(" ");
      target.shapes.add(shape);
      if (!operations.has(kind)) continue;
      const pattern = t + "\0" + shape;
      local.add(pattern);
      target.patterns.add(pattern);
    }
  }

  for (const file of files) {
    if (file.binary || file.nonRegular) {
      skippedFiles++;
      continue;
    }
    const area = section(file) ?? "extra";
    if (words.path.size < 300) add(words.path, file.path);
    else clipped = true;
    bump("lines", file.added + file.removed);
    bump("added", file.added);
    bump(area + ".n");
    bump(area + ".lines", file.added);
    bump(area + ".del", file.removed);
    const source = area === "existing" || area === "new",
      note = notes.test(file.path);
    if (!source && !note && area !== "tests") continue;
    if (remaining < 1) {
      clipped = true;
      continue;
    }
    const removed = new Set<string>(),
      added = new Set<string>();
    for (const hunk of sides(file.diff)) {
      for (const [index, raw] of hunk.entries()) {
        const incoming = index === 1;
        if (!raw) continue;
        bump(area + (incoming ? ".chars" : ".left"), raw.length);
        if (note && incoming) {
          if (words.note.size >= 400 || raw.length > 4000) clipped = true;
          if (words.note.size < 400) add(words.note, raw.slice(0, 4000));
        }
        if (!source && area !== "tests") continue;
        if (raw.length > remaining) clipped = true;
        const line = raw.slice(0, remaining);
        remaining -= line.length;
        if (!source) {
          if (incoming) {
            if (words.tests.size >= 950 || line.length > 24000) clipped = true;
            if (words.tests.size < 950) add(words.tests, line.slice(0, 24000));
          }
          continue;
        }
        scan(line, incoming, area, incoming ? added : removed);
      }
    }
    if (source) {
      const same = overlap(added, removed);
      bump(area + ".incoming", added.size - same);
      bump(area + ".dropped", removed.size - same);
    }
  }

  // A repeated edit counts once in these patch-wide sets, even when it
  // occurs in many files. Preserve per-file breadth in incoming/dropped.
  const fresh = new Set<string>();
  for (const value of after.atoms) if (!before.atoms.has(value)) add(fresh, value);
  counts.deltaAtoms = after.atoms.size - overlap(before.atoms, after.atoms);
  counts.deltaOps = after.patterns.size - overlap(before.patterns, after.patterns);
  counts.deltaShapes = after.shapes.size - overlap(before.shapes, after.shapes);
  counts.inTitle = overlap(words.title, fresh);
  counts.inTests = overlap(words.tests, fresh);
  for (const [name, terms] of Object.entries(words)) counts[name + ".distinct"] = terms.size;
  for (const [left, right] of [
    ["note", "title"],
    ["note", "body"],
    ["path", "title"],
    ["path", "body"],
    ["prod", "title"],
    ["prod", "tests"],
    ["tests", "title"],
    ["tests", "body"],
    ["prod", "body"],
    ["note", "tests"],
  ] as const)
    counts[left + "." + right] = overlap(words[left], words[right]);
  const exhausted = structure(files, counts, text.title, text.body, codeLimit);
  clipped ||= exhausted || words.body.size > 512 || words.title.size > 512 || words.path.size > 512;
  const take = (s: Words) => [...s].slice(0, 512);
  return {
    counts,
    terms: { title: take(words.title), body: take(words.body), path: take(words.path) },
    clipped,
    skippedFiles,
  };
}
