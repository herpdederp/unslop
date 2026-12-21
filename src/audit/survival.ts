import { isUtf8 } from "node:buffer";
import { digest, filePath, LineError, requireThat } from "../core.js";
import { git } from "../source.js";
import type { AuditCache } from "./cache.js";
import { blobSizes, commitTime, history, iso, maxBlob, type Revision } from "./history.js";
import { productionSource } from "./review.js";
import type { AuditProgress } from "./report.js";

export const horizons = [7, 14, 30] as const;
type Horizon = (typeof horizons)[number];
export type Survival = {
  originated: number | null;
  retained: Record<Horizon, number | null>;
  mature: Horizon[];
};
export function emptySurvival(): Survival {
  return { originated: null, retained: { 7: null, 14: null, 30: null }, mature: [] };
}

// A copy keeps the identity of its origin. Keep ranges of nonblank lines,
// never source text, author metadata or a second count for a repeated copy.
type Span = { owner: string; file: string; line: number; length: number };
function blame(repo: string, commit: string, path: string) {
  const raw = git(repo, [
    "--no-lazy-fetch",
    "--literal-pathspecs",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotePath=true",
    "-c",
    "blame.ignoreRevsFile=",
    "blame",
    "--first-parent",
    "-w",
    "-M",
    "-C",
    "--no-textconv",
    "--line-porcelain",
    commit,
    "--",
    path,
  ]);
  requireThat(!raw.includes(0) && isUtf8(raw), "unsupported-line-history");
  const result: Span[] = [];
  const paths = new Map<string, string>();
  let header: RegExpExecArray | null = null,
    file = "";
  for (const text of raw.toString().split("\n")) {
    if (!header) {
      if (!text) continue;
      header = /^([0-9a-f]{40}) (\d+) \d+(?: \d+)?$/.exec(text);
      requireThat(header, "invalid-line-history");
      file = "";
    } else if (text.startsWith("filename ")) {
      if (!paths.has(text)) paths.set(text, digest(text));
      file = paths.get(text)!;
    } else if (text.startsWith("\t")) {
      requireThat(file, "invalid-line-history");
      const owner = header[1]!,
        line = Number(header[2]);
      if (text.trim()) {
        const last = result.at(-1);
        if (last && last.owner === owner && last.file === file && last.line + last.length === line)
          last.length++;
        else result.push({ owner, file, line, length: 1 });
      }
      header = null;
    }
  }
  requireThat(!header, "invalid-line-history");
  return result;
}

type Cohort = { report: Survival; alive: Map<string, number>; partial: boolean; remaining: number };
type Observation = { at: number; days: Horizon; cohort: Cohort };

// Replay immutable first-parent states in order. The state at a deadline is
// the last snapshot before the first later landing, including all ties. Never
// substitute today's checkout for an immature or unreadable observation.
export function lineSurvival(
  repo: string,
  tip: string,
  rows: Revision[],
  selected: Map<string, Survival>,
  included: (path: string) => boolean,
  namespace: string,
  cache?: AuditCache,
  progress?: AuditProgress,
) {
  const through = commitTime(repo, tip);
  const cohorts = new Map<string, Cohort>();
  const observations: Observation[] = [];
  const coverage = { through: iso(through), files: 0, unavailable: 0, clockReversals: 0 };
  for (const row of rows) {
    const report = selected.get(row.commit);
    if (!report) continue;
    const cohort: Cohort = { report, alive: new Map(), partial: false, remaining: 0 };
    const time = Date.parse(row.committedAt) / 1000;
    for (const days of horizons) {
      const at = time + days * 86400;
      if (at > through) continue;
      report.mature.push(days);
      observations.push({ at, days, cohort });
      cohort.remaining++;
    }
    if (cohort.remaining) cohorts.set(row.commit, cohort);
  }
  if (!observations.length) return coverage;
  observations.sort((a, b) => a.at - b.at);
  const first = rows.find((r) => cohorts.has(r.commit))!;
  const contiguous =
    rows.at(-1)?.commit === tip && rows.every((r, i) => !i || r.parent === rows[i - 1]!.commit);
  const followup = contiguous
    ? rows.slice(rows.indexOf(first))
    : [first, ...history(repo, tip, { from: 0, to: through, after: first.commit }).rows];
  const cutoff = observations.at(-1)!.at;
  const stop = followup.findIndex((row) => Date.parse(row.committedAt) / 1000 > cutoff);
  const chain = stop < 0 ? followup : followup.slice(0, stop);
  const ids = new Set<string>();
  // A single landing can change thousands of files. Report this pass in
  // file versions so the caller can see progress inside a large landing.
  let total = 0;
  for (const row of chain) {
    for (const { path, before, after, unsupported } of row.files) {
      if (!after || after === before || !productionSource(path) || !included(path)) continue;
      total++;
      if (!unsupported) ids.add(after);
    }
  }
  progress?.("survival", 0, total, 0);
  const sizes = blobSizes(repo, [...ids]);
  const bare = git(repo, ["rev-parse", "--is-bare-repository"]).toString().trim() === "true";
  const root = bare ? repo : git(repo, ["rev-parse", "--show-toplevel"]).toString().trimEnd();
  const gitVersion = git(repo, ["--version"]).toString();
  const shallow = git(repo, ["rev-parse", "--is-shallow-repository"]).toString().trim() === "true";
  const live = new Map<string, [Cohort, string][]>();
  const missing = new Set<string>();
  let index = 0,
    latest = 0,
    cached = 0;
  function snapshot(until: number) {
    while (observations[index] && observations[index]!.at < until) {
      const { cohort, days } = observations[index++]!;
      const { report, alive } = cohort;
      if (!cohort.partial && !missing.size && report.originated !== null)
        report.retained[days] = [...alive.values()].filter((n) => n > 0).length;
      if (!--cohort.remaining) alive.clear();
    }
  }
  for (const row of chain) {
    const time = Date.parse(row.committedAt) / 1000;
    if (time < latest) coverage.clockReversals++;
    latest = Math.max(time, latest);
    snapshot(latest);
    if (index === observations.length) break;
    const current = cohorts.get(row.commit);
    for (const entry of row.files) {
      const { path, after } = entry;
      if (!productionSource(path) || !included(path) || entry.before === after) continue;
      for (const [owner, id] of live.get(path) ?? []) {
        if (owner.remaining) owner.alive.set(id, owner.alive.get(id)! - 1);
      }
      live.delete(path);
      missing.delete(path);
      if (!after) continue;
      coverage.files++;
      let spans: Span[];
      try {
        requireThat(
          !entry.unsupported &&
            filePath.safeParse(path).success &&
            (sizes.get(after) ?? Infinity) <= maxBlob,
          "unsupported-line-history",
        );
        let hit = true;
        const compute = () => {
          hit = false;
          return blame(root, row.commit, path);
        };
        spans =
          cache && !shallow
            ? cache.derived([namespace, "blame", gitVersion, row.commit, path, after], compute)
            : compute();
        if (hit) cached++;
      } catch (error) {
        if (
          !(error instanceof LineError) ||
          !["git-blame-failed", "invalid-line-history", "unsupported-line-history"].includes(error.code)
        )
          throw error;
        missing.add(path);
        if (current) current.partial = true;
        coverage.unavailable++;
        continue;
      } finally {
        progress?.("survival", coverage.files, total, cached);
      }
      const refs: [Cohort, string][] = [];
      for (const span of spans) {
        const cohort = cohorts.get(span.owner);
        if (!cohort?.remaining) continue;
        for (let j = 0; j < span.length; j++) {
          const id = span.file + ":" + (span.line + j);
          const count = cohort.alive.get(id);
          if (cohort !== current && count === undefined) continue;
          cohort.alive.set(id, (count ?? 0) + 1);
          refs.push([cohort, id]);
        }
      }
      if (refs.length) live.set(path, refs);
    }
    if (current && !current.partial) current.report.originated = current.alive.size;
  }
  snapshot(Infinity);
  return coverage;
}
