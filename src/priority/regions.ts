import type { Patch } from "../defect-model/diff.js";
import { operationTokens, section } from "../defect-model/operations.js";
import { sides } from "../defect-model/roles.js";

// Align the operation with its two neighbours. For example, "id < 5" and
// "id <= 5" differ even though both middle tokens serve as comparisons.
const actions = new Set([
  "loop",
  "branch",
  "exit",
  "check",
  "compare",
  "empty",
  "write",
  "call",
  "error",
  "async",
]);
const maxRegions = 1700;
const limit = 68_000;

export function operationWindows(text: string) {
  const { words, kinds } = operationTokens(text);
  const windows: [string, string, string][] = [];
  for (const [i, kind] of kinds.entries())
    if (actions.has(kind)) windows.push([words[i - 1] ?? "", words[i]!, words[i + 1] ?? ""]);
  return windows;
}

function changesOperation(left: string, right: string) {
  const words = (side: string) => new Set(operationWindows(side).map((triple) => triple.join("\0")));
  const a = words(left),
    b = words(right);
  if (a.size !== b.size) return true;
  for (const item of a) if (!b.has(item)) return true;
  return false;
}

function regions(files: Patch[]) {
  const touched = new Set<string>(),
    changed = new Set<string>();
  let remaining = limit,
    clipped = false;
  for (const file of files) {
    if (file.binary || file.nonRegular || section(file) !== "existing") continue;
    if (!remaining) {
      clipped = true;
      break;
    }
    // This is Git's optional text after the second @@, not a parsed
    // function boundary. Empty headers cannot give a positive match.
    const headers = file.diff.matchAll(/^@@ [^\n]*? @@([^\n]*)/gm);
    for (const [prior, next] of sides(file.diff)) {
      if (!remaining) {
        clipped = true;
        break;
      }
      const header = headers.next().value?.[1]?.slice(0, 128).trim();
      const a = prior.slice(0, remaining);
      remaining -= a.length;
      const b = next.slice(0, remaining);
      remaining -= b.length;
      if (a.length < prior.length || b.length < next.length) clipped = true;
      if (!header) continue;
      const key = file.path + "\0" + header;
      if (touched.size < maxRegions) touched.add(key);
      else if (!touched.has(key)) clipped = true;
      if (changesOperation(a, b)) {
        if (changed.size < maxRegions) changed.add(key);
        else if (!changed.has(key)) clipped = true;
      }
    }
  }
  return { touched, changed, clipped };
}

function remember(width: number) {
  const queue: Set<string>[] = [];
  const previous = new Map<string, number>();
  return (keys: Set<string>) => {
    let repeated = 0;
    for (const key of keys) {
      const count = previous.get(key) ?? 0;
      if (count) repeated++;
      previous.set(key, count + 1);
    }
    queue.push(keys);
    if (queue.length > width)
      for (const key of queue.shift()!) {
        const count = previous.get(key)!;
        if (count === 1) previous.delete(key);
        else previous.set(key, count - 1);
      }
    return repeated;
  };
}

export function recentRegions() {
  const any = remember(128),
    operation = remember(128);
  return (files: Patch[]) => {
    const { touched, changed, clipped } = regions(files);
    return {
      regions: touched.size,
      actionRegions: changed.size,
      repeatedRegions: any(touched),
      repeatedActionRegions: operation(changed),
      clipped,
    };
  };
}
export type RegionCounts = ReturnType<ReturnType<typeof recentRegions>>;
