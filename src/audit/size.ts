import { gitSha, requireThat } from "../core.js";
import { git } from "../source.js";
import type { Validation } from "./attribution.js";
import { predict } from "./prediction.js";

export type ChangeSize = { added: number; deleted: number; lines: number; band: string };
export function sizeBand(lines: number) {
  if (lines <= 10) return "0–10";
  if (lines <= 50) return "11–50";
  if (lines <= 200) return "51–200";
  return lines <= 1000 ? "201–1000" : "1001+";
}

// Query the exact landing SHAs already selected. No date filtering, checkout,
// text conversion or branch-by-branch recounting. NUL delimits even unusual
// paths. An unmeasurable file makes the whole landing's size unknown.
export function changeSizes(
  repo: string,
  commits: string[],
  perFile?: (commit: string, path: string, added: number | null, deleted: number | null) => void,
) {
  const results = new Map<string, ChangeSize>();
  for (let i = 0; i < commits.length; i += 1000) {
    const batch = commits.slice(i, i + 1000).map((c) => gitSha.parse(c));
    const pending = new Set(batch);
    const stats = git(
      repo,
      [
        "--no-lazy-fetch",
        "-c",
        "core.fsmonitor=false",
        "log",
        "--no-walk=unsorted",
        "--stdin",
        "--format=%H",
        "--no-show-signature",
        "--no-notes",
        "--diff-merges=first-parent",
        "--root",
        "--no-renames",
        "--ignore-submodules=none",
        "--no-relative",
        "--no-textconv",
        "--no-ext-diff",
        "--diff-algorithm=myers",
        "--numstat",
        "-z",
        "--",
      ],
      Buffer.from(batch.join("\n") + "\n"),
    );
    let sha = "",
      added = 0,
      deleted = 0,
      measurable = true;
    const finish = () => {
      const lines = added + deleted;
      if (sha && measurable && Number.isSafeInteger(lines))
        results.set(sha, { added, deleted, lines, band: sizeBand(lines) });
    };
    for (const field of stats.toString().split("\0")) {
      if (!field) continue;
      if (pending.delete(field)) {
        finish();
        sha = field;
        added = deleted = 0;
        measurable = true;
        continue;
      }
      const match = /^\n?(\d+|-)\t(\d+|-)\t/.exec(field);
      requireThat(sha && match, "invalid-audit-numstat");
      perFile?.(
        sha,
        field.slice(match[0].length),
        match[1] === "-" ? null : Number(match[1]),
        match[2] === "-" ? null : Number(match[2]),
      );
      if (match[1] === "-" || match[2] === "-") measurable = false;
      else {
        added += Number(match[1]);
        deleted += Number(match[2]);
      }
    }
    finish();
    requireThat(!pending.size, "incomplete-audit-numstat");
  }
  return results;
}

type Row = {
  time: number;
  signals: string[];
  observed: string[];
  validation?: Validation;
  size?: ChangeSize;
};

// Estimate documented outcome rates on earlier landings only. Leave a full
// follow-up horizon before the split, so future labels cannot train the model.
// Small cells fall back to the coarser estimate on both sides of a comparison.
function holdout(train: Row[], test: Row[], outcome: string, metrics: string[]) {
  const positive = (r: Row) => Number(r.observed.includes(outcome));
  const hits = train.reduce((sum, r) => sum + positive(r), 0);
  const usable = train.length >= 30 && test.length >= 30 && hits >= 5 && train.length - hits >= 5;
  const predictions = new Map<string, { base: number; refinements: Map<string, [number, number]> }>();
  if (usable) {
    for (const [band, group] of Map.groupBy(train, (r) => r.size!.band)) {
      const total = group.reduce((sum, r) => sum + positive(r), 0);
      const base = group.length >= 5 ? total / group.length : hits / train.length;
      const refinements = new Map<string, [number, number]>();
      for (const metric of metrics) {
        let n = 0,
          k = 0;
        for (const row of group)
          if (row.signals.includes(metric)) {
            n++;
            k += positive(row);
          }
        if (n >= 5 && group.length - n >= 5)
          refinements.set(metric, [(total - k) / (group.length - n), k / n]);
      }
      predictions.set(band, { base, refinements });
    }
  }
  const scores = new Map(metrics.map((m) => [m, { sum: 0, supported: 0 }]));
  let baseline = 0;
  if (usable)
    for (const row of test) {
      const fit = predictions.get(row.size!.band);
      const prior = fit?.base ?? hits / train.length;
      const y = positive(row);
      baseline += (prior - y) ** 2;
      for (const [metric, score] of scores) {
        const rates = fit?.refinements.get(metric);
        if (rates) score.supported++;
        const probability = rates ? rates[Number(row.signals.includes(metric))]! : prior;
        score.sum += (probability - y) ** 2;
      }
    }
  const sizeBrier = usable ? baseline / test.length : null;
  return {
    sizeBrier,
    signal(metric: string) {
      const { sum, supported } = scores.get(metric)!;
      const brier = supported ? sum / test.length : null;
      return { supported, brier, lift: sizeBrier !== null && brier !== null ? sizeBrier - brier : null };
    },
  };
}

export function sizeBaseline(
  rows: Row[],
  metrics: string[],
  outcomes: string[],
  split: number,
  days: number,
) {
  const measured = rows.filter((r) => r.size);
  const training = measured.filter((r) => r.time + days * 86400 < split);
  const heldOut = measured.filter((r) => r.time >= split);
  // "missing" confirms that no check ran. Unknown results cannot establish a CI match.
  const knownValidation = (r: Row) => r.validation !== undefined && r.validation !== "unknown";
  const validated = measured.filter(knownValidation);
  const groupCounts = (group: Row[]) => ({
    total: group.length,
    counts: Object.fromEntries(
      outcomes.map((id) => [id, group.filter((r) => r.observed.includes(id)).length]),
    ),
  });
  const bands = [...Map.groupBy(measured, (r) => r.size!.band)]
    .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
    .map(([band, group]) => ({ band, ...groupCounts(group) }));
  const byValidation = rows.some(knownValidation)
    ? [...Map.groupBy(rows, (r) => r.validation ?? "unknown")]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([result, group]) => ({ result, ...groupCounts(group) }))
    : [];
  function compare(id: string) {
    const forecast = holdout(training, heldOut, id, metrics);
    const observation = (r: Row) => ({
      signals: r.signals,
      positive: r.observed.includes(id),
      stratum: r.size!.band,
    });
    const sizes = predict(measured.map(observation), metrics, false);
    const joint = validated.length
      ? predict(
          validated.map((r) => ({
            ...observation(r),
            stratum: r.size!.band + "/" + r.validation,
          })),
          metrics,
          false,
        )
      : undefined;
    return {
      sizeBrier: forecast.sizeBrier,
      signals: Object.fromEntries(
        sizes.map(({ metric, adjusted }, i) => [
          metric,
          {
            sizeAdjusted: adjusted,
            ...(joint && { validationAdjusted: joint[i]!.adjusted }),
            ...forecast.signal(metric),
          },
        ]),
      ),
    };
  }
  return {
    measured: measured.length,
    unmeasured: rows.length - measured.length,
    training: training.length,
    heldOut: heldOut.length,
    embargoed: measured.length - training.length - heldOut.length,
    bands,
    byValidation,
    outcomes: Object.fromEntries(outcomes.map((id) => [id, compare(id)])),
  };
}
