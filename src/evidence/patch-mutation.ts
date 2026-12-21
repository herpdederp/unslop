import { z } from "zod";
import type { Change } from "../analysis/evidence.js";
import { categories, rawMutant } from "../analysis/mutation.js";
import { digest, requireThat } from "../core.js";
import { addedRanges, measuredSources, readPatchReport, reportPath } from "./patch-report.js";

// Import observations only. The worker's signed run, selection, attribution
// and waiver machinery never accepts a report supplied at this boundary.
const sourceFile = z.object({ source: z.string().optional(), mutants: z.array(rawMutant) });
const stryker = z.object({ files: z.record(z.string(), sourceFile) });
const empty = () => ({
  killed: 0,
  survived: 0,
  timedOut: 0,
  uncovered: 0,
  invalid: 0,
  pending: 0,
  ignored: 0,
});
type Counts = ReturnType<typeof empty>;
type FileResult = { path: string; counts: Counts; survivingLines: number[]; reason?: string };
type PatchMutation = {
  status: "measured" | "partial" | "unknown";
  format: "stryker";
  revision?: string;
  reason?: string;
  counts: Counts;
  denominator: number;
  percent: number | null;
  files: FileResult[];
};

// Use the same denominator as mutationSummary. A timeout is not a kill,
// uncovered mutants still count, and an incomplete run gets no percentage.
const eligible = (c: Counts) => c.killed + c.survived + c.timedOut + c.uncovered;
function intersect(
  root: string,
  base: string,
  change: Change,
  entry?: z.infer<typeof sourceFile>,
): FileResult {
  const { path, after } = change;
  const counts = empty();
  const noData = (reason: string) => ({ path, counts, survivingLines: [], reason });
  if (!entry || !after) return noData("No mutation records for this file.");
  const normalize = (s: string) => s.replaceAll("\r\n", "\n");
  const current = normalize(after);
  if (entry.source !== undefined && normalize(entry.source) !== current)
    return noData("Reported source differs from the current file.");
  const lines = current.split("\n");
  const count = lines.length - Number(current.endsWith("\n"));
  const ranges = addedRanges(root, base, change, count);
  const ids = new Set<string>(),
    seen = new Set<string>(),
    survivors = new Set<number>();
  // Stryker coordinates are one-based and the end is exclusive.
  let cursor = 0;
  for (const m of entry.mutants.sort((a, b) => a.location.start.line - b.location.start.line)) {
    const { start, end } = m.location;
    requireThat(
      start.line <= count &&
        end.line <= lines.length &&
        start.column <= lines[start.line - 1]!.length + 1 &&
        end.column <= lines[end.line - 1]!.length + 1 &&
        (start.line < end.line || (start.line === end.line && start.column <= end.column)),
      "invalid-mutant-location",
    );
    const identity = digest([m.location, m.mutatorName, m.replacement]);
    requireThat(!!m.id && !!m.mutatorName && !ids.has(m.id) && !seen.has(identity), "duplicate-mutant");
    ids.add(m.id);
    seen.add(identity);
    while (cursor < ranges.length && ranges[cursor]!.last < start.line) cursor++;
    const range = ranges[cursor];
    const last = end.line > start.line && end.column === 1 ? end.line - 1 : end.line;
    if (!range || range.first > last) continue;
    counts[categories[m.status]]++;
    if (m.status === "Survived") survivors.add(Math.max(range.first, start.line));
  }
  const reason = counts.pending
    ? "Pending mutants on changed lines."
    : !eligible(counts)
      ? "No eligible mutants on changed lines."
      : undefined;
  return { path, counts, survivingLines: [...survivors], reason };
}

export function patchMutation(
  root: string,
  base: string,
  changes: Change[],
  file: string,
  revision?: string,
  repo = root,
): PatchMutation {
  const unknown = (reason: string): PatchMutation => ({
    status: "unknown",
    format: "stryker",
    reason,
    counts: empty(),
    denominator: 0,
    percent: null,
    files: [],
  });
  const sources = measuredSources(changes);
  if (!sources.length) return unknown("No changed source files to measure.");
  try {
    const report = readPatchReport("Mutation", root, repo, changes, file, revision);
    if ("reason" in report) return unknown(report.reason);
    const data = stryker.parse(JSON.parse(report.text));
    const paths = new Set(sources.map((c) => c.path));
    const selected = new Map<string, z.infer<typeof sourceFile>>();
    for (const [label, entry] of Object.entries(data.files)) {
      const candidates = new Set(
        report.roots.map((r) => reportPath(r, label)).filter((x) => x !== undefined),
      );
      const [path] = candidates;
      if (candidates.size !== 1 || !path || !paths.has(path)) continue;
      requireThat(!selected.has(path), "duplicate-mutant-file");
      selected.set(path, entry);
    }
    const files = sources.map((c) => intersect(root, base, c, selected.get(c.path)));
    const counts = empty();
    for (const f of files)
      for (const k of Object.keys(counts) as (keyof Counts)[]) counts[k] += f.counts[k];
    const denominator = eligible(counts);
    const status = !denominator ? "unknown" : files.some((f) => f.reason) ? "partial" : "measured";
    return {
      status,
      format: "stryker",
      revision,
      counts,
      files,
      denominator,
      percent: status === "measured" ? Math.round((10000 * counts.killed) / denominator) / 100 : null,
    };
  } catch {
    return unknown("Could not validate the mutation report or match it to the working tree.");
  }
}

export function explainMutation(result: PatchMutation) {
  const { counts, denominator, percent } = result;
  const summary =
    result.reason ??
    counts.killed +
      "/" +
      denominator +
      " mutants killed on changed lines" +
      (percent === null ? "" : " (" + percent + "%)") +
      ", " +
      counts.survived +
      " survived, " +
      counts.uncovered +
      " uncovered, " +
      counts.timedOut +
      " timed out";
  return [
    "[mutation] " + result.status + " — " + summary,
    ...result.files.flatMap((f) => [
      ...(f.reason ? [f.path + " — " + f.reason] : []),
      ...(f.survivingLines.length
        ? [
            f.path +
              " — surviving mutations on lines " +
              f.survivingLines.slice(0, 30).join(", ") +
              (f.survivingLines.length > 30 ? "…" : ""),
          ]
        : []),
    ]),
  ].join("\n");
}
