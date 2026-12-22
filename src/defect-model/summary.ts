import { DAY } from "../core.js";
import type { Prediction } from "./evaluate.js";
import { summarize } from "./metrics.js";
import { interval, paired } from "./paired.js";
import { effort } from "./effort.js";
import type { Run } from "./studies.js";

export const contrasts = [
  ["intent", "intentChars"],
  ["intent", "intentCount"],
  ["intent", "intentSize"],
  ["intent", "intentPlain"],
  ["intent", "activity"],
  ["intent", "activityChars"],
  ["intent", "detectors"],
  ["intent", "baseline"],
  ["intent", "contextBase"],
  ["combined", "combinedChars"],
  ["combined", "intent"],
  ["combined", "detectors"],
  ["combined", "baseline"],
  ["combined", "contextBase"],
  ["mass", "lines"],
  ["mass", "codeAdded"],
  ["mass", "characters"],
  ["mass", "addedLength"],
  ["scope", "lines"],
  ["scope", "codeAdded"],
  ["scope", "characters"],
  ["scope", "primaryCharacters"],
  ["scope", "addedLength"],
  ["scope", "detailed"],
  ["scope", "detectors"],
  ["scope", "baseline"],
  ["addGrams", "baseline"],
  ["addBpe", "baseline"],
  ["compact", "compactBase"],
  ["compact", "compactVolume"],
  ["withSymbols", "detailed"],
  ["withSymbols", "detailedSize"],
  ["withSymbols", "withLength"],
  ["patterns", "areaCharacters"],
  ["patterns", "areaTokens"],
  ["patterns", "areaLines"],
  ["patterns", "areaHunks"],
  ["patterns", "lines"],
  ["patterns", "codeAdded"],
  ["patterns", "productionCharacters"],
  ["patterns", "primaryCharacters"],
  ["patterns", "mass"],
  ["patterns", "scope"],
  ["patterns", "detectors"],
  ["patterns", "baseline"],
  ["patterns", "detailed"],
  ["patterns", "patternBase"],
  ["patterns", "patternVolume"],
  ["patternModel", "patternBase"],
  ["patternModel", "patternVolume"],
  ["incomingPatterns", "patterns"],
  ["activity", "activityLines"],
  ["activity", "activityChars"],
  ["activity", "activityCount"],
  ["activity", "activityFiles"],
  ["activity", "patterns"],
  ["activity", "areaCharacters"],
  ["activity", "baseline"],
  ["activity", "detectors"],
  ["changeModel", "changeContext"],
  ["changeModel", "changeVolume"],
  ["changeModel", "activity"],
  ["changeModel", "areaCharacters"],
  ["changeModel", "patterns"],
  ["changeModel", "detectors"],
  ["changeModel", "baseline"],
  ["changeModel", "patternBase"],
  ["changeModel", "changeTokens"],
  ["changeTokens", "changeBase"],
  ["changeFull", "changeVolume"],
  ["contextModel", "contextBase"],
  ["contextModel", "contextVolume"],
  ["contextModel", "contextEdits"],
  ["contextModel", "changeModel"],
  ["contextModel", "activity"],
  ["contextModel", "editPriority"],
  ["contextModel", "areaCharacters"],
  ["contextModel", "detectors"],
  ["contextModel", "baseline"],
  ["contextOnly", "contextBase"],
  ["contextEdits", "contextBase"],
  ["contextFull", "contextVolume"],
  ["editPriority", "editCharacters"],
  ["editPriority", "editCount"],
  ["editPriority", "editLines"],
  ["editPriority", "editFiles"],
  ["editPriority", "activity"],
  ["editPriority", "areaCharacters"],
  ["editPriority", "detectors"],
  ["editPriority", "baseline"],
] as const;

export function grouped(rows: Prediction[], weeks = false) {
  return [
    ...Map.groupBy(rows, (r) => (weeks ? r.repo + "/" + Math.floor(r.time / (7 * DAY)) : r.repo)).values(),
  ];
}

export function compare(rows: Prediction[], reference: string, weekly = false, bySize = false) {
  const groups = bySize
    ? [
        ...Map.groupBy(
          rows,
          (r) => r.repo + "/" + Math.floor(Math.log2(Math.max(1, r.scores.lines!))),
        ).values(),
      ]
    : grouped(rows, weekly);
  const report = summarize(groups, reference);
  const diffs = contrasts
    .filter(([k, b]) => report.methods[k] && report.methods[b])
    .map(([key, base]) => paired(groups, key, base));
  return { ...report, paired: diffs };
}

export function reportStudy(runs: Run[], reference: string, temporal: boolean) {
  const rows = runs.flatMap((r) => r.rows);
  const byProject = Map.groupBy(rows, (r) => r.repo);
  const coverage = {
    withCode: rows.filter((r) => r.code).length,
    ...(rows[0]?.supported !== undefined && { supported: rows.filter((r) => r.supported).length }),
    withAdditions: rows.filter((r) => r.scores.codeAdded).length,
    clipped: rows.filter((r) => r.clipped).length,
    incomplete: rows.filter((r) => r.incomplete).length,
    lines: rows.reduce((n, r) => n + r.scores.lines!, 0),
  };
  // Keep the fitted predictions unchanged when narrowing the endpoint to
  // product defects. These scores are not calibrated to that endpoint.
  const subsets: Record<string, ReturnType<typeof compare>> = {};
  function include(label: string, subset: Prediction[], weekly = temporal) {
    if (subset.length && (weekly !== temporal || subset.length !== rows.length))
      subsets[label] = compare(subset, reference, weekly);
  }
  if (!temporal) include("weekly", rows, true);
  if (rows[0]?.supported !== undefined) {
    include(
      "supported",
      rows.filter((r) => r.supported),
    );
    include(
      "passed",
      rows.filter((r) => !r.scores.blocked),
    );
    include(
      "flagged",
      rows.filter((r) => r.scores.blocked),
    );
    subsets.matchedSize = compare(rows, reference, false, true);
  }
  include(
    "code",
    rows.filter((r) => r.code),
  );
  include(
    "additions",
    rows.filter((r) => r.scores.codeAdded),
  );
  include(
    "unclipped",
    rows.filter((r) => !r.clipped),
  );
  include(
    "complete",
    rows.filter((r) => !r.incomplete),
  );
  include(
    "nonKody",
    rows.filter((r) => r.repo !== "kody-hq/kody"),
  );
  include(
    "nonPnpm",
    rows.filter((r) => r.repo !== "pnpm/pnpm"),
  );
  include(
    "unmatched",
    rows.filter((r) => r.cohort !== "matched"),
  );
  if (rows.every((r) => r.product !== null)) {
    const product = rows.map((r) => ({ ...r, positive: r.product! }));
    subsets.product = compare(product, reference, temporal);
    include(
      "productCode",
      product.filter((r) => r.code),
    );
    if (!temporal) include("productWeekly", product, true);
  }
  const allocationMethods = [
    "intent",
    "intentChars",
    "intentCount",
    "intentPlain",
    "intentSize",
    "combined",
    "combinedChars",
    "detectors",
    "size",
    "baseline",
    "patternBase",
    "lines",
    "activity",
    "activityChars",
    "areaCharacters",
    "areaLines",
    "areaTokens",
    "patterns",
    "incomingPatterns",
    "changeContext",
    "changeModel",
    "changeVolume",
    "changeFull",
    "editPriority",
    "editCharacters",
    "editCount",
    "editLines",
    "contextBase",
    "contextModel",
    "contextVolume",
    "contextEdits",
  ];
  const byRepo = grouped(rows.map((r) => ({ ...r, time: 0 })));
  const keys = rows[0]!.scores;
  const reports = Object.fromEntries(
    [...byProject].map(([name, group]) => [name, summarize(grouped(group, temporal), reference)]),
  );
  function rankingMetric(key: string, base: string, metric: "ap" | "auc") {
    const pairs: [number, number][] = [];
    for (const { methods, cases } of Object.values(reports)) {
      const a = methods[key]![metric],
        b = methods[base]![metric];
      if (cases && a !== null && b !== null) pairs.push([(a - b) * cases, cases]);
    }
    return interval(pairs);
  }
  return {
    folds: runs.map(({ rows, ...fold }) => ({ ...fold, test: rows.length })),
    ...(!temporal &&
      rows[0]?.supported !== undefined && {
        effort: effort(rows, reference, allocationMethods),
        balanced: effort(rows, reference, allocationMethods, true),
        projectBlocks: contrasts
          .filter(([a, b]) => Object.hasOwn(keys, a) && Object.hasOwn(keys, b))
          .map(([a, b]) => ({
            ...paired(byRepo, a, b),
            ap: rankingMetric(a, b, "ap"),
            auc: rankingMetric(a, b, "auc"),
          })),
      }),
    coverage,
    overall: compare(rows, reference, temporal),
    byProject: reports,
    subsets,
  };
}

export function summaries(name: string, runs: Run[]): Record<string, ReturnType<typeof reportStudy>> {
  const ref = name.startsWith("replication")
    ? "intentChars"
    : name.startsWith("panel")
      ? "contextBase"
      : name.startsWith("confirmation")
        ? "changeContext"
        : name.startsWith("validation")
          ? "patternBase"
          : name.endsWith("2")
            ? "detailed"
            : "baseline";
  if (name === "development") {
    const pick = (reserve: boolean) =>
      runs
        .map((r) => ({ ...r, rows: r.rows.filter((x) => (x.cohort === "reserve") === reserve) }))
        .filter((r) => r.rows.length);
    const extra = pick(true);
    return {
      development: reportStudy(pick(false), ref, false),
      ...(extra.length ? { reserve: reportStudy(extra, ref, false) } : {}),
    };
  }
  return { [name]: reportStudy(runs, ref, name === "chronological" || name === "ocWeeks") };
}
