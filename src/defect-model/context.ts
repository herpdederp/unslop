import type { Patch } from "./diff.js";
import { substantive } from "./lines.js";
import { control, operations, operationTokens, section } from "./operations.js";

// Lex each line in the diff and its unchanged surroundings the same way.
// Keep exact spelling within one file. Only counts leave this function.
const perLine = 4500;
const perFile = 120000;
const perChange = 500000;
const changedLimit = 300000;
const names = new Set(["id", "prop", "key", "call"]);
const families = ["all", "names", "operations", "control"] as const;
type Family = (typeof families)[number];

function terms() {
  return {
    all: new Set<string>(),
    names: new Set<string>(),
    operations: new Set<string>(),
    control: new Set<string>(),
  };
}
type Terms = ReturnType<typeof terms>;
function tokenize(text: string, store: (family: Family, value: string) => void) {
  const { words, kinds } = operationTokens(text.slice(0, perLine));
  for (const [i, kind] of kinds.entries()) {
    if (kind === "punct") continue;
    const word = words[i]!;
    const key = (words[i - 1] ?? "") + "\0" + word + "\0" + (words[i + 1] ?? "");
    store("all", key);
    if (names.has(kind)) store("names", word);
    if (operations.has(kind)) store("operations", key);
    if (control.has(kind)) store("control", key);
  }
}

export function contextFile(file: Patch) {
  if (file.binary || file.nonRegular) return false;
  const group = section(file);
  return group === "existing" || group === "new";
}

function familyCounts() {
  return { partial: 0, known: 0, unseen: 0 };
}

// A partial replacement drops a particular identifier or operation in the
// patch but leaves it elsewhere in the same file. "Known" is the converse,
// an incoming pattern already present outside the patch. Count each once
// per file. No source from a future revision or another PR is required.
export function contextProfile(files: Patch[], before: ReadonlyMap<string, string>) {
  const size = { lines: 0, weighted: 0, hunks: 0, populated: 0, capped: 0, clipped: 0 };
  const counts = {
    all: familyCounts(),
    names: familyCounts(),
    operations: familyCounts(),
    control: familyCounts(),
  };
  let usage = 0,
    priorLeft = perChange,
    diffLeft = changedLimit;
  const incomingNames = new Set<string>();
  const attributes = (bucket: Terms) => (family: Family, value: string) => bucket[family].add(value);
  for (const file of files) {
    if (!contextFile(file)) continue;
    const removed = terms(),
      added = terms();
    const minus = attributes(removed),
      plus = attributes(added);
    const deleted = new Set<number>();
    let a = 0,
      b = 0,
      line = 0,
      inHunk = false;
    for (const row of file.diff.split("\n")) {
      if (row.startsWith("@@ ")) {
        const match = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(row);
        if (!match) throw new Error("Invalid source context hunk");
        line = Number(match[1]);
        inHunk = true;
        size.hunks++;
        continue;
      }
      if (!inHunk || (row[0] !== "+" && row[0] !== "-")) continue;
      const out = row[0] === "-";
      if (out) {
        deleted.add(line++);
        b++;
      } else a++;
      const text = row.slice(1);
      diffLeft -= text.length;
      if (diffLeft < 0) {
        size.clipped = 1;
        continue;
      }
      if (text.length > perLine) size.clipped = 1;
      tokenize(text, out ? minus : plus);
    }
    if (a !== file.added || b !== file.removed) throw new Error("Incomplete source context diff");
    for (const name of added.names) incomingNames.add(name);
    const raw = before.get(file.path) ?? "";
    const length = Math.min(perFile, priorLeft, raw.length);
    priorLeft -= length;
    if (length < raw.length) size.capped = 1;
    const retained = terms(),
      uses = new Map<string, number>();
    function record(family: Family, key: string) {
      if (!added[family].has(key) && !removed[family].has(key)) return;
      retained[family].add(key);
      if (family === "names") uses.set(key, (uses.get(key) ?? 0) + 1);
    }
    let untouched = 0;
    if (length) {
      const lines = raw.slice(0, length).split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (const [i, text] of lines.entries()) {
        if (deleted.has(i + 1)) continue;
        untouched++;
        if (!substantive(text)) continue;
        if (text.length > perLine) size.capped = 1;
        tokenize(text, record);
      }
    }
    size.lines += untouched;
    size.weighted += Math.log1p(untouched) * Math.log1p(a + b);
    if (untouched) size.populated++;
    for (const family of families) {
      const left = removed[family],
        right = added[family],
        old = retained[family];
      const total = counts[family];
      for (const key of left) if (!right.has(key) && old.has(key)) total.partial++;
      for (const key of right)
        if (!left.has(key)) {
          if (old.has(key)) total.known++;
          else total.unseen++;
          if (family === "names") usage += Math.log1p(uses.get(key) ?? 0);
        }
    }
  }
  return { size, counts, usage, names: incomingNames.size };
}
export type ContextProfile = ReturnType<typeof contextProfile>;
