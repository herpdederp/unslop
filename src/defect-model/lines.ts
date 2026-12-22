import { isSource } from "../analysis/syntax.js";
import type { Patch } from "./diff.js";
import { control, operations, operationTokens } from "./operations.js";
import { category } from "./symbols.js";

export function production(file: Patch) {
  if (!isSource(file.path)) return false;
  const role = category(file.path, file.diff);
  return role === "existing" || role === "new";
}
export function substantive(input: string) {
  const text = input.trim();
  return !/^(?:\/\/|\/\*|\*|<!--)/.test(text) && /[\p{L}\p{N}_$]/u.test(text);
}

const limit = 5000;
const identifiers = new Set(["prop", "id", "call", "key"]);

// Run the identical neighborhood rule on characters as a size and
// punctuation control. No identifier or keyword recognition in that arm.
function characters(text: string) {
  const words = Array.from(text.replace(/\s/g, ""));
  const kinds = words.map((w) =>
    /^[\p{L}\p{M}\p{N}_$]$/u.test(w) ? "id" : /[?!<>=&|]/.test(w) ? "check" : "write",
  );
  return { words, kinds };
}
function lex(text: string, characterMode: boolean) {
  const { words, kinds } = (characterMode ? characters : operationTokens)(text.slice(0, limit));
  const triples = words.map((w, i) => [words[i - 1] ?? "", w, words[i + 1] ?? ""].join(" "));
  const names = new Set<string>();
  const actions: string[] = [];
  let guards = 0;
  for (const [i, k] of kinds.entries()) {
    if (identifiers.has(k)) names.add(words[i]!);
    if (operations.has(k)) actions.push(triples[i]!);
    if (control.has(k)) guards++;
  }
  return { triples, names, actions, control: guards };
}

type Context = {
  changed: number;
  changedOperations: number;
  fresh: number;
  uniqueOperations: number;
  mostFrequent: number;
  carried: number;
  previous: number;
  next: number;
};

export function focus(c: Context) {
  const log = Math.log1p;
  return (
    log(c.changed) +
    log(c.changedOperations) +
    log(c.fresh) +
    log(c.uniqueOperations) -
    0.3 * log(c.mostFrequent) +
    0.5 * log(c.carried) +
    0.3 * (log(c.previous) - log(c.next))
  );
}

function record(df: Map<string, number>, values: Set<string>) {
  for (const key of values) df.set(key, (df.get(key) ?? 0) + 1);
}

// Zero-context patches keep hunk deletions and additions separate. Preserve
// after-side coordinates and proof counts, without retaining any source text
// in the returned rows. Names and triples count once per line for frequency.
export function locations(files: Patch[], characterMode = false, subwordCount?: (text: string) => number) {
  const rows: {
    path: string;
    line: number;
    chars: number;
    words: number;
    tokens: number;
    subwords?: number;
    changed: number;
    changedOperations: number;
    fresh: number;
    carried: number;
    previous: number;
    next: number;
    clipped: boolean;
    names: Set<string>;
    actions: string[];
  }[] = [];
  const names = new Map<string, number>(),
    contexts = new Map<string, number>();
  for (const file of files) {
    if (file.binary || file.nonRegular || !production(file)) continue;
    const chunks = [...file.diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n/gm)];
    let total = 0;
    for (const [i, m] of chunks.entries()) {
      const body = file.diff.slice(m.index + m[0].length, chunks[i + 1]?.index);
      const old = new Set<string>(),
        carriedNames = new Set<string>();
      let n = 0,
        removed = 0,
        previous = 0,
        adjacent = false;
      for (const line of body.split("\n")) {
        if (line[0] === "-") {
          if (removed++ < 100) {
            const prior = lex(line.slice(1), characterMode);
            for (const t of prior.triples) old.add(t);
            for (const w of prior.names) carriedNames.add(w);
          }
          continue;
        }
        if (line[0] !== "+") continue;
        const at = Number(m[3]) + n++,
          raw = line.slice(1);
        const { triples, names: used, actions, control } = lex(raw, characterMode);
        // Even a skipped line separates two eligible lines.
        if (adjacent) rows.at(-1)!.next = control;
        adjacent = substantive(raw);
        if (adjacent) {
          record(names, used);
          record(contexts, new Set(triples));
          let carried = 0;
          for (const w of used) if (carriedNames.has(w)) carried++;
          const text = raw.trim();
          const incoming = (key: string) => !old.has(key);
          rows.push({
            path: file.path,
            line: at,
            chars: text.length,
            words: text.split(/\s+/).length,
            tokens: triples.length,
            ...(subwordCount ? { subwords: subwordCount(text.slice(0, 4000)) } : {}),
            changed: triples.filter(incoming).length,
            changedOperations: actions.filter(incoming).length,
            fresh: used.size - carried,
            carried,
            previous,
            next: 0,
            names: used,
            actions,
            clipped: raw.length > limit || removed > 100,
          });
        }
        previous = control;
      }
      if (n !== Number(m[4] ?? 1) || removed !== Number(m[2] ?? 1))
        throw new Error("Incomplete hunk at " + file.path);
      total += n;
    }
    if (total !== file.added) throw new Error("Missing additions at " + file.path);
  }
  return rows.map(({ names: used, actions, ...row }) => {
    let mostFrequent = 0;
    for (const w of used) mostFrequent = Math.max(mostFrequent, names.get(w)!);
    const uniqueOperations = actions.filter((k) => contexts.get(k) === 1).length;
    const data = { ...row, mostFrequent, uniqueOperations };
    return { ...data, score: focus(data) };
  });
}
export type Location = ReturnType<typeof locations>[number];
