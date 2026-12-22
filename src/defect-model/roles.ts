import { createHash } from "node:crypto";
import { isSource } from "../analysis/syntax.js";
import type { Patch } from "./diff.js";
import { category } from "./symbols.js";

// A fragment lexer: Git hunks need not be syntactically complete. Map nearby
// spellings into roles so that identical operations with different names can
// share a pattern. This is deliberately language-light for mixed repositories.
const extra =
  /\.(?:rs|java|kt|kts|swift|h|c|cpp|cc|cxx|hpp|cs|m|mm|py|rb|go|scala|php|dart|lua|zig|sh|ps1|graphql|sql|ex|exs|svelte|vue|astro|css|scss|less|html|mdx)$/i;
const auxiliary =
  /(?:^|\/)(?:tests?|specs?|__tests__|__test__|test-?[a-z]+|testdata|benches|bench|scripts?|docs?|website|e2e|examples?|samples?|fixtures?|playgrounds?|demos?|integration|stories|__fixtures__|__snapshots__|snapshots?|generated|vendor|__mocks__|dist|benchmarks?|mocks?|build)(?:\/|$)|\.(?:stories|generated|d|config|e2e|fixture|mock|spec|test|bench)\.|(?:^|[./_-])test(?:[./_-]|[A-Z])|\.min\./;
const token =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|#\s[^\n]*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|\x60(?:[^\x60\\\n]|\\.)*\x60?|[\p{L}_$][\p{L}\p{M}\p{N}_$]*|[0-9]+(?:\.[0-9]+)?|[.]{3}|===?|!==?|=>|->|::|\+\+|--|[?.][?.]|&&|\|\||[><|&+*/%^?-]=|[^\s]/gu;
const guard =
  /^(?:if|else|case|switch|for|while|unless|match|when|loop|guard|\?|&&|\|\||\?\?|\?\.|!|[!=]==?|[<>]=?|in|instanceof|is|typeof)$/;
const effect =
  /^(?:return|throw|try|catch|except|finally|break|continue|await|async|yield|new|delete|raise|panic|exit|then|Promise|\.{3}|\+\+|--|[|&*\/+%^-]?=)$/;
const literal =
  /^(?:true|false|undefined|null|void|NaN|Infinity|None|nil|False|True|self|this)$|^[0-9'"\x60]/;
const word = /^[\p{L}_$]/u;
const declaration =
  /^(?:import|export|from|use|require|type|interface|const|let|mut|pub|fn|def|function|var|final|async|class|public|static|protected|private|impl|module|package|namespace|as|alias|extends|implements|declare|default|readonly|override|struct|enum|abstract)$/;
const punctuation = /^[{}[\](),;:.]$/;

export enum Role {
  Boundary,
  Guard,
  Effect,
  Value,
  Declaration,
  Call,
  Name,
  Punctuation,
  Operator,
}
function role(text: string, next?: string) {
  if (guard.test(text)) return Role.Guard;
  if (effect.test(text)) return Role.Effect;
  if (literal.test(text)) return Role.Value;
  if (declaration.test(text)) return Role.Declaration;
  if (word.test(text)) return next === "(" ? Role.Call : Role.Name;
  return punctuation.test(text) ? Role.Punctuation : Role.Operator;
}

export function roles(text: string) {
  const words: string[] = [];
  for (const m of text.matchAll(token)) {
    const s = m[0];
    if (!s.startsWith("//") && !s.startsWith("/*") && !s.startsWith("# ")) words.push(s);
  }
  return words.map((w, i) => role(w, words[i + 1]));
}

export type Area = "existing" | "new" | "support";
export function area(file: Patch): Area | null {
  const { path, diff } = file;
  if (file.binary || file.nonRegular || (!isSource(path) && !extra.test(path))) return null;
  const kind = category(path, diff);
  return kind === "test" || kind === "auxiliary" || auxiliary.test(path) ? "support" : kind;
}

export const roleLimit = 256 * 1024;
export function sides(diff: string) {
  const result: [string, string][] = [];
  for (const hunk of diff.split(/(?:^|\n)@@ [^\n]*\n/).slice(1)) {
    const pair: [string, string] = ["", ""];
    for (const line of hunk.split("\n")) {
      if (line[0] !== "+" && line[0] !== "-") continue;
      pair[line[0] === "+" ? 1 : 0] += line.slice(1).replace(/\r$/, "") + "\n";
    }
    result.push(pair);
  }
  return result;
}

const areas = ["existing", "new", "support"] as const;
const weights = { existing: 1, new: 0.5, support: 0.25 };
const directions = ["removed", "added"] as const;
function side() {
  return { lines: 0, characters: 0, hunks: 0, tokens: 0, patterns: 0 };
}
function counters() {
  return { files: 0, added: side(), removed: side() };
}

// Each role uses one digit (0 is a boundary). Preserve punctuation as
// context, but do not start a separate count for each delimiter.
export function trigrams(stream: Role[], seen: Set<number>) {
  for (const [i, center] of stream.entries()) {
    if (center === Role.Punctuation) continue;
    const key = 100 * (stream[i - 1] ?? Role.Boundary) + 10 * center + (stream[i + 1] ?? Role.Boundary);
    seen.add(key);
  }
}

export function profile(files: Patch[]) {
  const groups = { existing: counters(), new: counters(), support: counters() };
  const digest = createHash("sha256");
  let length = 0;
  for (const file of files) {
    const key = area(file);
    if (!key) continue;
    const group = groups[key];
    group.files++;
    const found = { added: new Set<number>(), removed: new Set<number>() };
    const lines = { added: 0, removed: 0 };
    for (const [removed, added] of sides(file.diff)) {
      for (const direction of directions) {
        const raw = direction === "added" ? added : removed;
        if (!raw) continue;
        const data = group[direction];
        const n = raw.split("\n").length - 1;
        lines[direction] += n;
        data.lines += n;
        data.hunks++;
        data.characters += raw.length;
        digest.update(direction + ":" + raw.length + ":").update(raw);
        const text = raw.slice(0, Math.max(0, roleLimit - length));
        length += raw.length;
        if (!text) continue;
        const stream = roles(text);
        data.tokens += stream.length;
        trigrams(stream, found[direction]);
      }
    }
    for (const direction of directions) {
      if (lines[direction] !== file[direction])
        throw new Error("Role tokenizer line count mismatch in " + file.path);
      group[direction].patterns += found[direction].size;
    }
  }
  return { groups, clipped: length > roleLimit, fingerprint: length ? digest.digest("hex") : null };
}

export type Profile = ReturnType<typeof profile>;
type Count = keyof ReturnType<typeof side>;

// Apply the very same path weights and square-root transform to all
// ablations, including raw tokens and character, line and hunk counts.
export function contributions({ groups }: Profile, field: Count = "patterns", deletionWeight = 0.2) {
  return areas.map((name) => {
    const { added, removed } = groups[name];
    const value = weights[name] * (Math.sqrt(added[field]) + deletionWeight * Math.sqrt(removed[field]));
    return { name, added: added[field], removed: removed[field], value };
  });
}

export function patternScores(p: Profile) {
  const sum = (field: Count, weight?: number) =>
    contributions(p, field, weight).reduce((s, x) => s + x.value, 0);
  return {
    patterns: sum("patterns"),
    incomingPatterns: sum("patterns", 0),
    areaTokens: sum("tokens"),
    areaCharacters: sum("characters"),
    areaLines: sum("lines"),
    areaHunks: sum("hunks"),
    productionCharacters: p.groups.existing.added.characters + p.groups.new.added.characters,
  };
}

export function profileFeatures(p: Profile, channel: "paths" | "tokenCounts" | "patternCounts") {
  const result: Record<string, number> = {};
  for (const name of areas) {
    const group = p.groups[name];
    if (channel === "paths") result[name + ".files"] = group.files;
    for (const direction of directions) {
      const side = group[direction];
      const key = name + "." + direction;
      if (channel === "paths") {
        result[key + ".lines"] = side.lines;
        result[key + ".characters"] = side.characters;
        result[key + ".hunks"] = side.hunks;
      } else result[key] = channel === "tokenCounts" ? side.tokens : side.patterns;
    }
  }
  return result;
}
