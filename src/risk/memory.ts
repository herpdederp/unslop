import type { Revision } from "../audit/history.js";
import type { OutcomeEvent } from "../audit/outcome-links.js";

// Locks, changelogs, prose, snapshots and images change with everything else.
const noise =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|CHANGELOG[^/]*|\.changeset\/.*|.*\.(?:md|mdx|snap|svg|png|jpe?g|gif|lock|map|txt))$/i;
const fade = 120 * 86_400;

function places(row: Revision) {
  const paths = row.files.map((f) => f.path);
  const code = paths.filter((path) => !noise.test(path));
  const files = (code.length ? code : paths).slice(0, 300);
  return { files, folders: [...new Set(files.map((path) => path.slice(0, path.lastIndexOf("/") + 1)))] };
}

// Counts per path that lose about two thirds of their weight every 120 days.
function fading() {
  const counts = new Map<string, { value: number; time: number }>();
  const at = (path: string, time: number) => {
    const last = counts.get(path);
    return last ? last.value * Math.exp(-Math.max(0, time - last.time) / fade) : 0;
  };
  return {
    of: (paths: string[], time: number) => paths.map((path) => at(path, time)),
    add(paths: string[], time: number) {
      for (const path of paths)
        counts.set(path, { value: at(path, time) + 1, time: Math.max(time, counts.get(path)?.time ?? 0) });
    },
  };
}
type Signal = "fileFollowUps" | "worstFile" | "worstFolder" | "fileRate" | "folderRate";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const most = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);

// Remember which files and folders were part of changes that later needed a
// fix or a revert. A follow-up counts only for landings after it, so that no
// change is judged by what nobody knew yet.
export function followUps(rows: Revision[], events: OutcomeEvent[]) {
  const reports = Map.groupBy(events, (e) => e.source.replace(/^git:/, ""));
  const landed = new Map(rows.map((row) => [row.commit, places(row)]));
  // The position of the first follow-up to each change that needed one.
  const known = new Map<string, number>();
  const repaired = { files: fading(), folders: fading() },
    changed = { files: fading(), folders: fading() };
  const signals = new Map<string, Record<Signal, number>>();
  for (const [i, row] of rows.entries()) {
    const time = Date.parse(row.committedAt) / 1000;
    const { files, folders } = landed.get(row.commit)!;
    const inFiles = repaired.files.of(files, time),
      inFolders = repaired.folders.of(folders, time);
    signals.set(row.commit, {
      fileFollowUps: Math.log1p(sum(inFiles)),
      worstFile: Math.log1p(most(inFiles)),
      worstFolder: Math.log1p(most(inFolders)),
      fileRate: (sum(inFiles) + 0.2) / (sum(changed.files.of(files, time)) + 5),
      folderRate: (sum(inFolders) + 0.2) / (sum(changed.folders.of(folders, time)) + 5),
    });
    for (const { commit } of reports.get(row.commit) ?? []) {
      const target = landed.get(commit);
      if (!target || known.has(commit)) continue;
      known.set(commit, i);
      repaired.files.add(target.files, time);
      repaired.folders.add(target.folders, time);
    }
    changed.files.add(files, time);
    changed.folders.add(folders, time);
  }
  const order = new Map(rows.map((row, i) => [row.commit, i]));
  // Earlier changes to the same files that needed a follow-up, latest first.
  function related(commit: string) {
    const touched = new Set(landed.get(commit)!.files);
    return [...known]
      .flatMap(([earlier, at]) => {
        const files = landed.get(earlier)!.files.filter((path) => touched.has(path));
        const { commit: followUp, subject: title } = rows[at]!;
        return files.length && at < order.get(commit)! ? [{ commit: earlier, files, followUp, title }] : [];
      })
      .reverse();
  }
  return { signals, related };
}
