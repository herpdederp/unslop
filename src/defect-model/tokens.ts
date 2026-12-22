import { createHash } from "node:crypto";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { editTokens } from "./edits.js";
import { symbols } from "./symbols.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { profile } from "./roles.js";
import type { Patch } from "./diff.js";
export { patches, type Patch } from "./diff.js";
export const textLimit = 128 * 1024;
const ordinary = { disallowedSpecial: new Set<string>() };

// Hash only within a channel. A prefix distinguishes source/test and
// removal/addition. No windows cross a hunk, file or side of the diff.
export function addGrams(counts: Map<number, number>, tokens: number[], channel: number) {
  for (let i = 0; i + 1 < tokens.length; i++) {
    let hash = Math.imul(2166136261 ^ channel, 16777619);
    for (let j = i; j < Math.min(i + 4, tokens.length); j++) {
      hash = Math.imul(hash ^ tokens[j]!, 16777619) >>> 0;
      if (j > i) counts.set(hash, (counts.get(hash) ?? 0) + 1);
    }
  }
}

function pack(counts: Map<number, number>) {
  const pairs = new Uint32Array(2 * counts.size);
  let i = 0;
  for (const [key, count] of counts) {
    pairs[i++] = key;
    pairs[i++] = count;
  }
  return pairs;
}

function fragments(files: Patch[], consume?: (raw: string, channel: number) => void) {
  const names = symbols();
  let remaining = textLimit;
  const size = {
    files: files.length,
    added: 0,
    removed: 0,
    testFiles: 0,
    testLines: 0,
    sourceFiles: 0,
    sourceLines: 0,
  };
  for (const { path, added, removed, diff } of files) {
    size.added += added;
    size.removed += removed;
    if (!isSource(path)) continue;
    const scan = names.file(path, diff, added);
    const test = isTest(path);
    if (test) {
      size.testFiles++;
      size.testLines += added + removed;
    } else {
      size.sourceFiles++;
      size.sourceLines += added + removed;
    }
    let plus = 0,
      minus = 0;
    for (const hunk of diff.split(/^@@ [^\n]*\n/m).slice(1)) {
      // No context lines. A source line beginning with +++ or --- here is
      // real code. Git's missing-newline markers don't start with either sign.
      const sides = ["", ""];
      for (const line of hunk.split("\n")) {
        const sign = line[0];
        if (sign !== "+" && sign !== "-") continue;
        if (sign === "+") plus++;
        else minus++;
        sides[Number(sign === "+")] += line.slice(1).replace(/\r$/, "") + "\n";
      }
      for (const [side, raw] of sides.entries()) {
        if (!raw) continue;
        const channel = (test ? 2 : 0) + side;
        if (side === 1) {
          const snippet = raw.slice(0, remaining);
          remaining -= snippet.length;
          scan(snippet, raw.length);
        }
        consume?.(raw, channel);
      }
    }
    if (plus !== added || minus !== removed) throw new Error("Changed line counts disagree for " + path);
  }
  return { size, symbols: names.finish() };
}

export function scoreSymbols(files: Patch[]) {
  return fragments(files).symbols;
}

// A separate budget for additions keeps a large deletion from hiding all of
// the incoming code. Only the within-change frequency matters for this rank.
function additions() {
  const counts = [new Map<number, number>(), new Map<number, number>()];
  let characters = 0,
    tokens = 0,
    lines = 0;
  function observe(raw: string, channel: number, encoded?: number[]) {
    if (channel % 2 === 0) return;
    const text = raw.slice(0, Math.max(0, textLimit - characters));
    characters += raw.length;
    lines += raw.split("\n").length - 1;
    if (!text) return;
    const ids = encoded ?? encode(text, ordinary);
    tokens += ids.length;
    addGrams(counts[channel >> 1]!, ids, 0);
  }
  function finish() {
    // Sum in frequency order, so reordering independent files cannot
    // change a tie via floating point rounding.
    const histogram = new Map<number, number>();
    for (const map of counts) for (const n of map.values()) histogram.set(n, 1 + (histogram.get(n) ?? 0));
    let mass = 0;
    for (const [n, terms] of [...histogram].sort(([a], [b]) => a - b)) mass += terms * Math.sqrt(n);
    return {
      mass: mass / 3,
      distinct: counts[0]!.size + counts[1]!.size,
      tokens,
      lines,
      characters,
      clipped: characters > textLimit,
    };
  }
  return { observe, finish };
}

export function scoreAdditions(files: Patch[]) {
  const incoming = additions();
  return { ...fragments(files, incoming.observe), additions: incoming.finish() };
}

export function tokenize(files: Patch[]) {
  const lexical = editTokens(),
    incoming = additions();
  const bpe = new Map<number, number>(),
    syntax = new Map<number, number>();
  const digest = createHash("sha256");
  let characters = 0;
  const measured = fragments(files, (raw, channel) => {
    digest.update(channel + ":" + raw.length + ":").update(raw);
    const text = raw.slice(0, Math.max(0, textLimit - characters));
    characters += raw.length;
    const tokens = text ? encode(text, ordinary) : [];
    incoming.observe(raw, channel, raw === text ? tokens : undefined);
    if (!text) return;
    addGrams(bpe, tokens, channel);
    addGrams(syntax, lexical.observe(text, channel, tokens.length), channel);
  });
  return {
    ...measured,
    profile: profile(files),
    ...lexical.finish(),
    additions: incoming.finish(),
    fingerprint: characters ? digest.digest("hex") : null,
    clipped: characters > textLimit,
    bpe: pack(bpe),
    syntax: pack(syntax),
  };
}
export type Features = ReturnType<typeof tokenize>;
