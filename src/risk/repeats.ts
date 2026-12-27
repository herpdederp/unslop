import type { Patch } from "./patches.js";
import { hunks, near, operations, roles, section, tokens } from "./tokens.js";

// How much a change resembles the ones before it. Most look-alikes are routine
// and score lower, while files that keep changing add a little risk.
export const lookBack = 128;
const parts = [
  "title",
  "body",
  "path",
  "file",
  "src",
  "folder",
  "spec",
  "op",
  "shape",
  "pair",
  "phrase",
] as const;
type Part = (typeof parts)[number];
export type Terms = Record<"title" | "body" | "path", Set<string>>;

const names = new Set(["id", "call", "key", "prop"]);
function pieces(files: Patch[], terms: Terms) {
  const found = Object.fromEntries(parts.map((p) => [p, new Set<string>()])) as Record<Part, Set<string>>;
  Object.assign(found, terms);
  const add = (part: Part, value: string) => {
    if (found[part].size < 512) found[part].add(value);
  };
  let remaining = 65_000;
  for (const file of files) {
    if (file.unreadable) continue;
    const area = section(file);
    add("file", file.path);
    if (area === "tests") add("spec", file.path);
    if (area !== "existing" && area !== "new") continue;
    add("src", file.path);
    add("folder", file.path.slice(0, file.path.lastIndexOf("/") + 1));
    // Removed code uses up the allowance too, but only new code is compared.
    // Never join words from two hunks, files or sides of a replacement.
    for (const [removed, added] of hunks(file.diff)) {
      remaining -= removed.length;
      if (remaining <= 0) break;
      const text = added.slice(0, remaining);
      remaining -= text.length;
      const words = tokens(text);
      for (const [i, { role }] of words.entries()) {
        const before = words[i - 2];
        if (names.has(role) && before && names.has(before.role))
          add("pair", [before, words[i - 1], words[i]].map((w) => w!.text).join(" "));
        if (role === "punct") continue;
        const local = near(words, i);
        const phrase = local.map((w) => w?.text ?? "").join(" ");
        add("shape", roles(local));
        if (operations.has(role)) add("op", phrase);
        if (local[0] && local[2]) add("phrase", phrase);
      }
      if (remaining <= 0) break;
    }
  }
  return found;
}

// Compare one kind of piece with the same kind in the preceding changes.
function similarity() {
  const past = new Map<number, Set<string>>(),
    where = new Map<string, Set<number>>();
  let now = 0;
  return (current: Set<string>) => {
    const shared = new Map<number, { count: number; weight: number }>();
    let common = 0,
      peak = 0,
      hot = 0,
      total = 0;
    for (const piece of current) {
      const changes = where.get(piece) ?? new Set<number>();
      // A piece that few changes have says more about their similarity.
      const weight = Math.log((past.size + 2) / (changes.size + 1));
      total += weight;
      peak = Math.max(peak, changes.size);
      if (changes.size) common++;
      let recent = false;
      for (const change of changes) {
        if (now - change <= 8) recent = true;
        const match = shared.get(change) ?? { count: 0, weight: 0 };
        shared.set(change, { count: match.count + 1, weight: match.weight + weight });
      }
      if (recent) hot++;
    }
    const n = current.size;
    let most = 0,
      nearest = 0,
      weighted = 0;
    for (const [change, { count, weight }] of shared) {
      most = Math.max(most, count);
      nearest = Math.max(nearest, count / Math.sqrt((n + 1) * (past.get(change)!.size + 1)));
      weighted = Math.max(weighted, weight / (total + 2));
    }
    const oldest = now - lookBack;
    for (const piece of past.get(oldest) ?? []) {
      const changes = where.get(piece)!;
      changes.delete(oldest);
      if (!changes.size) where.delete(piece);
    }
    past.delete(oldest);
    for (const piece of current) where.set(piece, (where.get(piece) ?? new Set()).add(now));
    past.set(now++, current);
    return {
      n,
      peak,
      rCommon: common / (n + 3),
      rMost: most / (n + 3),
      rHot: hot / (n + 3),
      nearest,
      weighted,
    };
  };
}

export function repeats() {
  const compare = parts.map((part) => ({ part, next: similarity() }));
  return (files: Patch[], terms: Terms) => {
    const found = pieces(files, terms);
    return Object.fromEntries(
      compare.flatMap(({ part, next }) =>
        Object.entries(next(found[part])).map(([key, value]) => ["past." + part + "." + key, value]),
      ),
    );
  };
}
