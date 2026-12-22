import { resolveHead } from "./audit/history.js";
import { range } from "./defect-model/rank-context.js";
import { reviewQueue, runQueue, type Options } from "./history-queue.js";
import { changeTokens } from "./priority/change-score.js";
import { regionInputs } from "./priority/region-inputs.js";
import { width } from "./recurrence.js";

// Read only counts in the extra pass. The existing queue still owns
// ordering, tie breaks, effort and budget limits. Pin the head across
// both passes and verify the sequence of Git identities.
export function changeQueue(repo: string, options: Options) {
  const head = resolveHead(repo, options.head);
  const prior =
    options.context === undefined ? [] : range(repo, options.after, options.context).slice(-width);
  const rows = range(repo, head, options.after);
  const history = regionInputs(repo, [...prior, ...rows]);
  let contextRegionClipped = 0,
    extra = 0;
  for (const { commit } of prior) {
    const next = history.next();
    if (next.done || next.value.commit !== commit) throw new Error("Misaligned context");
    contextRegionClipped += Number(next.value.regions.clipped);
  }
  const result = reviewQueue(repo, { ...options, head }, (change) => {
    const next = history.next();
    if (next.done || !("commit" in change) || next.value.commit !== change.commit)
      throw new Error("Misaligned change");
    const { regions } = next.value;
    if (regions.clipped && !change.clipped && !("historyClipped" in change && change.historyClipped))
      extra++;
    return changeTokens(change, regions);
  });
  if (!history.next().done) throw new Error("Unused patches");
  for (const row of result.rows) row.clipped ||= row.regions.clipped;
  return { ...result, clipped: result.clipped + extra, contextRegionClipped };
}

if (import.meta.main)
  runQueue(
    "npm run --silent rank:changes --",
    "Rank tokenized changes with their recent Git hunk history. No trained model or defect labels required.",
    changeQueue,
  );
