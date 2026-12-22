import { createHash } from "node:crypto";
import { z } from "zod";
import { DAY, gitSha, hash } from "../core.js";
import { auditWindow, history, type Revision } from "../audit/history.js";

export const horizon = 30 * DAY;
const utc = z.iso.datetime();
const event = z.tuple([
  z.int().nonnegative(),
  z.enum(["product", "other", "defect"]),
  utc,
  z.string().regex(/^(?:(?:pull|issues)\/[1-9]\d*|commit\/[a-f0-9]{40})$/),
]);
export const project = z.strictObject({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  head: gitSha,
  from: utc,
  to: utc,
  through: utc,
  selection: z.record(z.string().min(1), z.string().min(1)),
  digest: hash,
  outcomes: z.array(event),
});
export type Project = z.infer<typeof project>;
export type Label = {
  repo: string;
  commit: string;
  time: number;
  cohort: string;
  defect: boolean;
  product: boolean | null;
  sources: string[];
};

// Compact first-parent ordinals keep the public fixture small. Authenticate
// the exact order, parent, time and sample membership before applying labels.
export function select(pin: Project, rows: Revision[]) {
  const selection = new Map<number, string>();
  for (const [cohort, spans] of Object.entries(pin.selection)) {
    for (const span of spans.split(",")) {
      if (!/^\d+(?:-\d+)?$/.test(span)) throw new Error("Invalid selection");
      const [a, b = a] = span.split("-").map(Number) as [number, number?];
      if (a > b || b >= rows.length) throw new Error("Selection outside first-parent window");
      for (let i = a; i <= b; i++) {
        if (selection.has(i)) throw new Error("Duplicate selection");
        selection.set(i, cohort);
      }
    }
  }
  const indices = [...selection.keys()].sort((a, b) => a - b);
  const selected = indices.map((i) => rows[i]!);
  const basis = selected.map((r, j) => [r.commit, r.parent, r.committedAt, selection.get(indices[j]!)]);
  if (!selected.length || createHash("sha256").update(JSON.stringify(basis)).digest("hex") !== pin.digest)
    throw new Error("First-parent cohort changed for " + pin.repo);
  const events = Map.groupBy(pin.outcomes, (e) => e[0]);
  for (const index of events.keys())
    if (!selection.has(index)) throw new Error("Outcome outside selection");
  const labels = selected.map((r, j): Label => {
    const time = Date.parse(r.committedAt);
    const index = indices[j]!,
      cohort = selection.get(index)!;
    if (!Number.isFinite(time) || time + horizon > Date.parse(pin.through))
      throw new Error("Pending outcome " + r.commit);
    const hits = events.get(index) ?? [];
    for (const [, , at] of hits) {
      const t = Date.parse(at);
      if (t <= time || t > time + horizon) throw new Error("Outcome outside follow-up " + r.commit);
    }
    return {
      repo: pin.repo,
      commit: r.commit,
      time,
      cohort,
      defect: hits.length > 0,
      product: cohort === "openclaw" ? null : hits.some(([, k]) => k === "product"),
      sources: [...new Set(hits.map(([, , , ref]) => ref))],
    };
  });
  return { selected, labels };
}

export function cohort(repo: string, pin: Project) {
  return select(pin, history(repo, pin.head, auditWindow(pin)).rows);
}
