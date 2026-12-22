import { balanceQueue } from "./defect-model/budget.js";
import { order } from "./priority/queue.js";
import type { Patch } from "./defect-model/diff.js";
import { sides } from "./defect-model/roles.js";
import { operationTokens, section } from "./defect-model/operations.js";
import { changeTokens } from "./priority/change-score.js";
import { recentRegions, type RegionCounts } from "./priority/regions.js";
import type { Observation } from "./priority/tokenizer.js";
import { editTokens } from "./edit-tokens.js";
import { reviewTokens } from "./priority/tokenizer.js";
import { recurrence, width } from "./recurrence.js";

// A stateless view of the same lexer used for hunk fragments. This is the
// public operation that returns source words, including literals.
export { operationTokens as tokenizeCode };
export { operationWindows } from "./priority/regions.js";
export { createReviewSelector } from "./defect-model/stream.js";

// The edit vocabulary uses chunks of at most 26 ASCII letters. This is
// the spelling step in structure.scan, without filtering on the role,
// the stop list, or occurrence on the deleted side of a patch.
export function splitIdentifier(name: string) {
  return (
    name
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z]{2,26}/g) ?? []
  );
}

type FileInput = Omit<Patch, "added" | "removed"> & Partial<Pick<Patch, "added" | "removed">>;

function patch(file: FileInput): Patch {
  if (
    !file ||
    typeof file.path !== "string" ||
    !file.path ||
    file.path.includes("\0") ||
    typeof file.diff !== "string"
  )
    throw new Error("Expected a file path and a unified diff");
  if (file.binary || file.nonRegular) return { ...file, added: 0, removed: 0 };
  if (file.diff.includes("\0") || /^Binary files |^GIT binary patch/m.test(file.diff))
    throw new Error("Mark binary files explicitly");
  if ((file.diff.match(/^diff --git /gm)?.length ?? 0) > 1) throw new Error("Provide one diff per file");
  let added = 0,
    removed = 0,
    left = 0,
    right = 0,
    hunks = 0;
  const lines = file.diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const complete = () => {
    if (left || right) throw new Error("Incomplete diff hunk");
  };
  for (const line of lines) {
    if (line.startsWith("@@")) {
      complete();
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!header) throw new Error("Invalid unified diff header");
      left = Number(header[1] ?? 1);
      right = Number(header[2] ?? 1);
      hunks++;
      continue;
    }
    if (!hunks) continue;
    switch (line[0]) {
      case " ":
        left--;
        right--;
        break;
      case "-":
        left--;
        removed++;
        break;
      case "+":
        right--;
        added++;
        break;
      case "\\":
        if (!line.startsWith("\\ ")) throw new Error("Invalid diff marker");
        break;
      default:
        throw new Error("Unexpected diff line");
    }
  }
  complete();
  // Git can report a regular file's permission change or an empty file
  // with no hunks. Require numstat confirmation for a nonempty header.
  const metadataOnly =
    file.added === 0 &&
    file.removed === 0 &&
    /^(?:old mode|new file mode|deleted file mode) [0-7]{6}\r?$/m.test(file.diff);
  if (file.diff && !hunks && !metadataOnly) throw new Error("Expected a unified diff with hunk headers");
  if (
    (file.added !== undefined && file.added !== added) ||
    (file.removed !== undefined && file.removed !== removed)
  )
    throw new Error("Line counts disagree with the diff");
  // Callers may omit the diff --git line. Retain the line boundary
  // used by the Git lexer to recognize an explicit new-file marker.
  const diff = file.diff.startsWith("new file mode ") ? "\n" + file.diff : file.diff;
  return { ...file, diff, added, removed };
}

type Side<T> = { removed: T; added: T };

// This is the raw, stateless view. Apply a lexer once per side per hunk,
// with the same line endings and removal of Git markers as the ranker.
// A custom encoder can return e.g. subword IDs, without shipping any
// vocabulary or fitted weights in the portable module.
export function tokenizeDiff(file: FileInput): Side<ReturnType<typeof operationTokens>>[];
export function tokenizeDiff<T>(file: FileInput, encode: (text: string) => T): Side<T>[];
export function tokenizeDiff<T>(file: FileInput, encode?: (text: string) => T) {
  const input = patch(file);
  if (input.binary || input.nonRegular) return [];
  const tokenize = encode ?? operationTokens;
  return sides(input.diff).map(([left, right]) => ({
    removed: tokenize(left),
    added: tokenize(right),
  }));
}

// The overlapping windows in the BPE benchmark, before hashing or
// counting. Call once per stream to preserve the hunk boundaries.
export function* ngrams<T>(tokens: readonly T[]) {
  for (let at = 0; at + 1 < tokens.length; at++)
    for (let end = at + 2; end <= Math.min(tokens.length, at + 4); end++) yield tokens.slice(at, end);
}

// Some projects use these directory names for implementation code. Keep
// the benchmark's classification and surface that ambiguity to callers.
export function testPath(path: string) {
  const test = (p: string) => section({ path: p, diff: "", added: 0, removed: 0 }) === "tests";
  if (!test(path)) return "none";
  return test(path.replace(/integration|unit/gi, "component")) ? "test-like" : "ambiguous";
}

// Create one instance per independent stream. Supply changes in order.
// Process all inputs before advancing history so a rejected change cannot
// contaminate the next score. No Git access or trained model is required.
function stream<T extends { score: number; regions?: RegionCounts }>(
  score: (input: Pick<Observation, "counts">, patches: Patch[]) => T,
) {
  const advance = recurrence();
  let depth = 0;
  return ({ files, message = "", subject }: { files: FileInput[]; message?: string; subject?: string }) => {
    if (
      typeof message !== "string" ||
      (subject !== undefined && typeof subject !== "string") ||
      !Array.isArray(files)
    )
      throw new Error("Expected a change with files and optional message strings");
    const patches = files.map(patch);
    const types = patches.filter((p) => !p.binary && !p.nonRegular).map((p) => testPath(p.path));
    const title = subject ?? message.split(/\r?\n/, 1)[0]!;
    const observed = reviewTokens(patches, title, message);
    const past = advance(patches, observed.terms);
    const counts = { ...observed.counts, ...past.counts };
    const result = score({ counts }, patches);
    const previousChanges = depth;
    depth = Math.min(width, depth + 1);
    return {
      ...result,
      counts,
      lines: counts.lines!,
      previousChanges,
      testLikeFiles: types.filter((t) => t !== "none").length,
      ambiguousTestPaths: types.filter((t) => t === "ambiguous").length,
      clipped: observed.clipped || past.clipped || !!result.regions?.clipped,
      skippedFiles: observed.skippedFiles,
    };
  };
}

export function createEditTokenizer() {
  return stream(editTokens);
}

// Match a file and Git hunk header only when both landings changed an
// operation there. The returned summary never includes the raw headers.
export function createChangeTokenizer() {
  const scan = recentRegions();
  return stream((input, files) => changeTokens(input, scan(files)));
}

// The same allocation as "rank:edits --percent 10 --line-percent 10".
// Keep only commit, lines and score when retaining counts would be costly.
// Selection inspects one project's backlog without advancing its history.
type Candidate = { commit: string; score: number; lines: number };

export function selectEditReviews<T extends Candidate>(
  candidates: readonly T[],
  { percent = 10, linePercent = 10 }: { percent?: number; linePercent?: number } = {},
) {
  if (![percent, linePercent].every((n) => Number.isFinite(n) && n >= 0 && n <= 100))
    throw new Error("Invalid review percentage");
  let totalLines = 0;
  const seen = new Set<string>();
  for (const { commit, score, lines } of candidates) {
    if (typeof commit !== "string" || !commit.trim() || seen.has(commit))
      throw new Error("Expected a unique change ID");
    seen.add(commit);
    totalLines += lines;
    if (
      !Number.isFinite(score) ||
      !Number.isSafeInteger(lines) ||
      lines < 0 ||
      !Number.isSafeInteger(totalLines)
    )
      throw new Error("Invalid score or line count");
  }
  const limits = {
    slots: Math.ceil((candidates.length * percent) / 100),
    lines: Math.floor((totalLines * linePercent) / 100),
  };
  const { chosen, used } = balanceQueue(
    order([...candidates]),
    limits.slots,
    limits.lines,
    (r) => r.lines,
    (r) => r.score,
  );
  return {
    total: candidates.length,
    totalLines,
    limits,
    opened: chosen.length,
    changedLines: used,
    rows: order(chosen),
  };
}
