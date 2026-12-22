import { horizon } from "./cohort.js";
import type { Prediction } from "./evaluate.js";
import { summarize } from "./metrics.js";
import type { repairLinks } from "./repairs.js";
import { compare, grouped } from "./summary.js";

export type Links = ReturnType<typeof repairLinks>;

// These are later edits by fix-titled commits. Keep them out of all
// feature extraction, fitting and adjudication of documented defects.
export function repairReport(rows: Prediction[], links: Links, reference: string) {
  const bySha = new Map(rows.map((r) => [r.commit, r]));
  const exposed = new Set(links.exposed);
  if (
    bySha.size !== rows.length ||
    exposed.size !== links.exposed.length ||
    links.exposed.some((sha) => !bySha.has(sha))
  )
    throw new Error("Invalid repair population");
  const touched = new Set<string>();
  for (const e of links.events) {
    const start = bySha.get(e.commit);
    const elapsed = Date.parse(e.at) - (start?.time ?? 0);
    if (
      !start ||
      !exposed.has(e.commit) ||
      e.repair === e.commit ||
      !Number.isSafeInteger(e.lines) ||
      e.lines <= 0 ||
      !Number.isFinite(elapsed) ||
      elapsed <= 0 ||
      elapsed > horizon
    )
      throw new Error("Invalid repair link");
    touched.add(e.commit);
  }
  const eligible = rows.filter((r) => exposed.has(r.commit));
  const relabeled = rows.map((r) => ({ ...r, positive: touched.has(r.commit) }));
  const subset = relabeled.filter((r) => exposed.has(r.commit));
  return {
    total: rows.length,
    exposed: eligible.length,
    links: links.events.length,
    edited: touched.size,
    documented: rows.filter((r) => r.positive).length,
    documentedExposed: eligible.filter((r) => r.positive).length,
    overlap: eligible.filter((r) => r.positive && touched.has(r.commit)).length,
    overall: compare(relabeled, reference),
    exposedOnly: subset.length ? compare(subset, reference) : null,
    matchedSize: subset.length ? compare(subset, reference, false, true) : null,
    byProject: Object.fromEntries(
      grouped(relabeled).map((group) => [group[0]!.repo, summarize([group], reference)]),
    ),
  };
}
