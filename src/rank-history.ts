// Optional history-aware review. Context is explicit and never competes for
// review slots. The portable build replaces only the frozen model loader.
import { readFileSync } from "node:fs";
import { reviewQueue, runQueue, type Options } from "./history-queue.js";
import { scorer } from "./priority/scorer.js";

function predictHistory() {
  const weights = new URL("../../benchmarks/history-fits.json", import.meta.url);
  return scorer(JSON.parse(readFileSync(weights, "utf8")).full.tokenPast);
}

export function historyQueue(repo: string, options: Options) {
  return reviewQueue(repo, options, predictHistory());
}

if (import.meta.main)
  runQueue(
    "npm run --silent rank:history --",
    "Rank changes by fitted local odds, including up to 128 earlier changes.",
    historyQueue,
  );
