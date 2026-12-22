import { production, substantive } from "./lines.js";
import { git } from "../source.js";
import { type Label, horizon } from "./cohort.js";
import { patches, type Patch } from "./diff.js";

type Commit = { commit: string; time: number; subject: string };
type Line = { at: number; original: number; origin: Label };
export type Repair = { commit: string; repair: string; at: string; lines: number };
export type Replacement = { commit: string; repair: string; path: string; line: number };

// A second, noisy endpoint. Track actual additions through the intervening
// first-parent patches. Neither touching a nearby line nor editing elsewhere
// in the same file is enough. No title from this pass reaches a predictor.
export function trackLines(labels: Label[], onReplacement?: (item: Replacement) => void) {
  const selected = new Map(labels.map((r) => [r.commit, r]));
  const paths = new Map<string, Line[]>();
  const results = new Map<string, Repair>();
  const exposed = new Set<string>();

  function apply(next: Commit, files: Patch[]) {
    const source = selected.get(next.commit);
    const repair = /^(?:\[[^\]]+\]\s*)?(?:fix(?:es|ed)?|bugfix|hotfix|revert|regression)\b/i.test(
      next.subject,
    );
    for (const file of files) {
      if (!production(file)) continue;
      const prev = paths.get(file.path) ?? [];
      if (file.binary || file.nonRegular) {
        paths.delete(file.path);
        continue;
      }
      if (!prev.length && !source) continue;
      const keep: Line[] = [];
      let i = 0,
        shift = 0;
      function copy(until: number) {
        while (i < prev.length && prev[i]!.at < until) {
          const line = prev[i++]!;
          keep.push({ at: line.at + shift, original: line.original, origin: line.origin });
        }
      }
      const headers = [...file.diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@[^\n]*\n/gm)];
      let plus = 0,
        minus = 0;
      for (const [h, m] of headers.entries()) {
        const removed = Number(m[2] ?? 1),
          added = Number(m[4] ?? 1);
        const start = Number(m[1]) - Number(removed > 0),
          to = Number(m[3]) - Number(added > 0);
        if (to !== start + shift) throw new Error("Inconsistent hunk coordinates");
        copy(start);
        while (i < prev.length && prev[i]!.at < start + removed) {
          const { origin, original } = prev[i++]!;
          const elapsed = next.time - origin.time;
          if (elapsed <= 0 || elapsed > horizon) continue;
          // The separate localization study joins these locations to the
          // exact documented follow-up SHA. It does not filter by title.
          onReplacement?.({ commit: origin.commit, repair: next.commit, path: file.path, line: original });
          if (!repair) continue;
          const id = origin.commit + "/" + next.commit;
          const event = results.get(id) ?? {
            commit: origin.commit,
            repair: next.commit,
            at: new Date(next.time).toISOString(),
            lines: 0,
          };
          event.lines++;
          results.set(id, event);
        }
        if (source && added) {
          let n = 0;
          const body = file.diff.slice(m.index + m[0].length, headers[h + 1]?.index);
          for (const line of body.split("\n")) {
            if (!line.startsWith("+")) continue;
            if (substantive(line.slice(1))) {
              keep.push({ at: to + n, original: to + n + 1, origin: source });
              exposed.add(source.commit);
            }
            n++;
          }
          if (n !== added) throw new Error("Missing added lines");
        }
        shift += added - removed;
        plus += added;
        minus += removed;
      }
      if (plus !== file.added || minus !== file.removed) throw new Error("Incomplete repair diff");
      copy(Infinity);
      if (keep.length) paths.set(file.path, keep);
      else paths.delete(file.path);
    }
  }
  return { apply, exposed, events: () => [...results.values()] };
}

export function repairLinks(
  repo: string,
  head: string,
  labels: Label[],
  onReplacement?: (item: Replacement) => void,
) {
  const fields = git(repo, [
    "--no-lazy-fetch",
    "log",
    "--no-show-signature",
    "--no-notes",
    "--first-parent",
    "--reverse",
    "--format=%H%x00%ct%x00%s",
    "-z",
    head,
    "--",
  ])
    .toString()
    .split("\0");
  if (fields.pop() !== "" || fields.length % 3) throw new Error("Invalid repair history");
  const order: Commit[] = [];
  const ids = new Set(labels.map((r) => r.commit));
  for (let i = 0; i < fields.length; i += 3) {
    const commit = fields[i]!;
    if (ids.delete(commit) || order.length)
      order.push({ commit, time: Number(fields[i + 1]) * 1000, subject: fields[i + 2]! });
  }
  if (ids.size || !order.length) throw new Error("Missing first-parent landing");
  const state = trackLines(labels, onReplacement);
  let i = 0;
  for (const doc of patches(
    repo,
    order.map((r) => r.commit),
    "trace",
  )) {
    const next = order[i++]!;
    if (next.commit !== doc.commit) throw new Error("Reordered repair diff");
    state.apply(next, doc.files);
  }
  if (i !== order.length) throw new Error("Missing repair diff");
  return { exposed: [...state.exposed], events: state.events() };
}
