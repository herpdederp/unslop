import { patches } from "../defect-model/diff.js";
import { batches } from "./queue.js";
import { recentRegions } from "./regions.js";

type Revision = { commit: string; files: readonly unknown[] };

// Retry a too-large Git read before the regional history has advanced.
function* read(repo: string, ids: string[]): ReturnType<typeof patches> {
  let rows;
  try {
    rows = Array.from(patches(repo, ids, "queue"));
  } catch (error) {
    if (ids.length < 2 || !(error instanceof Error) || error.message !== "git-log-failed") throw error;
    const mid = Math.floor(ids.length / 2);
    yield* read(repo, ids.slice(0, mid));
    yield* read(repo, ids.slice(mid));
    return;
  }
  yield* rows;
}

export function* regionInputs(repo: string, rows: Revision[]) {
  const scan = recentRegions();
  for (const batch of batches(rows)) {
    for (const { commit, files } of read(
      repo,
      batch.map((r) => r.commit),
    ))
      yield { commit, regions: scan(files) };
  }
}
