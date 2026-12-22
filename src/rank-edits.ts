import { editTokens } from "./edit-tokens.js";
import { reviewQueue, runQueue, type Options } from "./history-queue.js";

export function editQueue(repo: string, options: Options) {
  return reviewQueue(repo, options, editTokens);
}

if (import.meta.main)
  runQueue(
    "npm run --silent rank:edits --",
    "Rank tokenized edits using a fixed rule. No fitted weights or defect labels are needed.",
    editQueue,
  );
