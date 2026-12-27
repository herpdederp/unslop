import type { Change } from "../analysis/evidence.js";
import { isTest } from "../analysis/syntax.js";
import { covers } from "../core.js";
import { checkEvidence, type Report } from "../evidence/check.js";
import type { AuditCache } from "./cache.js";
import { weakeningKinds } from "./calibration.js";
import { signals } from "./factories.js";
import { FlowSources } from "./flow-source.js";
import type { Omission, Revision } from "./history.js";
import type { AuditFinding, AuditProgress } from "./report.js";
import { productionSource, type ReviewScope } from "./review.js";
import { sizeBaseline, type ChangeSize } from "./size.js";
import { emptySurvival, horizons, lineSurvival } from "./survival.js";

// Only symmetric, countable predicates have a meaningful reverse event.
// Reversing a diff cannot turn every test addition into a repaired deletion.
const debt = new Set([
  "cast",
  "any",
  "non-null",
  "suppression",
  "silent-catch",
  "new-dependency",
  "test-without-assertion",
]);
const reversible = new Set([...debt, "new-export", "mock"]);
const ratio = (n: number, d: number) => (d ? n / d : null);
const sum = <T>(rows: T[], get: (row: T) => number) => rows.reduce((n, row) => n + get(row), 0);
function weekOf(time: string) {
  const date = new Date(time);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

type Options = {
  namespace: string;
  protect: string[];
  unprotect: string[];
  reporters: string[];
  scope?: ReviewScope;
  details?: boolean;
  survival?: boolean;
  cache?: AuditCache;
  progress?: AuditProgress;
};
type Landing = Omit<Revision, "files"> & { paths: number; skipped: Omission[] };
type Measured = { commit: string; size?: ChangeSize; calibration?: string[] };
type Counts = ReturnType<typeof counters>;
function counters() {
  return {
    productAdded: 0,
    productDeleted: 0,
    testAdded: 0,
    testDeleted: 0,
    withoutTests: 0,
    testFiles: 0,
    tests: 0,
    assertions: 0,
    mocks: 0,
    tightened: 0,
    loosened: 0,
    unchanged: 0,
    baselinesAdded: 0,
    imported: 0,
    noImporter: 0,
    removed: 0,
    unknown: 0,
  };
}
function kindCounts() {
  return { introduced: 0, outstanding: 0, resolved: 0, unknown: 0, event: 0, removed: 0 };
}
type Kind = ReturnType<typeof kindCounts>;
type Removal = {
  status: "removed";
  kind: string;
  path: string;
  side: "before";
  line?: number;
};
type Row = {
  commit: string;
  week: string;
  factory: string | null;
  partial: boolean;
  formatting: boolean;
  coChange: boolean;
  directImport: boolean;
  duplicateBlocks: number | null;
  counts: Counts;
  survival: ReturnType<typeof emptySurvival>;
  byKind: Map<string, Kind>;
  removals: Removal[];
};

function summarize(rows: Row[], measure: boolean) {
  const counts = counters();
  const byKind = new Map<string, Kind>();
  let partial = 0,
    duplicates = 0,
    duplicateUnknown = 0,
    coChanges = 0,
    format = 0,
    formatLines = 0;
  for (const row of rows) {
    if (row.partial) partial++;
    if (row.formatting) {
      format++;
      formatLines += row.counts.productAdded;
    }
    if (row.coChange) coChanges++;
    if (row.duplicateBlocks === null) duplicateUnknown++;
    else duplicates += row.duplicateBlocks;
    for (const key of Object.keys(counts) as (keyof Counts)[]) counts[key] += row.counts[key];
    for (const [name, k] of row.byKind) {
      const bucket = byKind.get(name) ?? kindCounts();
      for (const key of Object.keys(k) as (keyof Kind)[]) bucket[key] += k[key];
      byKind.set(name, bucket);
    }
  }
  let added = 0,
    paid = 0;
  const kinds = Object.fromEntries(
    [...byKind]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, k]) => {
        const delta = k.introduced - k.removed;
        if (debt.has(name)) {
          added += k.introduced;
          paid += k.removed;
        }
        return [
          name,
          {
            ...k,
            removed: reversible.has(name) ? k.removed : null,
            delta: reversible.has(name) ? delta : null,
          },
        ];
      }),
  );
  return {
    landings: rows.length,
    partial,
    byKind: kinds,
    debt: {
      introduced: added,
      removed: paid,
      delta: added - paid,
      perThousandAdded: ratio((added - paid) * 1000, counts.productAdded),
    },
    lines: {
      productAdded: counts.productAdded,
      productDeleted: counts.productDeleted,
      testAdded: counts.testAdded,
      testDeleted: counts.testDeleted,
      withoutTests: counts.withoutTests,
      untestedShare: ratio(counts.withoutTests, counts.productAdded),
      testToProduct: ratio(counts.testAdded, counts.productAdded),
    },
    tests: {
      files: counts.testFiles,
      declarations: counts.tests,
      assertions: counts.assertions,
      mocks: counts.mocks,
      assertionsPerTest: ratio(counts.assertions, counts.tests),
      mocksPerFile: ratio(counts.mocks, counts.testFiles),
    },
    ratchets: {
      tightened: counts.tightened,
      loosened: counts.loosened,
      unchanged: counts.unchanged,
      added: counts.baselinesAdded,
    },
    coChange: {
      landings: coChanges,
      share: ratio(coChanges, rows.length),
      directImportLandings: rows.filter((r) => r.directImport).length,
    },
    exports: {
      imported: counts.imported,
      noImporter: counts.noImporter,
      removed: counts.removed,
      unknown: counts.unknown,
    },
    duplication: { added: duplicates, unknownLandings: duplicateUnknown },
    formatting: { landings: format, productAdded: formatLines },
    survival: (measure ? horizons : []).map((days) => {
      const mature = rows.filter((r) => r.survival.mature.includes(days));
      const measured = mature.filter(
        (r) => r.survival.retained[days] !== null && r.survival.originated !== null,
      );
      const originated = sum(measured, (r) => r.survival.originated!);
      const retained = sum(measured, (r) => r.survival.retained[days]!);
      const adding = measured.filter((r) => r.survival.originated! > 0);
      return {
        days,
        mature: mature.length,
        measured: measured.length,
        adding: adding.length,
        originated,
        retained,
        share: ratio(retained, originated),
        lostMajority: adding.filter((r) => 2 * r.survival.retained[days]! < r.survival.originated!).length,
      };
    }),
  };
}

export function flowCollector(repo: string, options: Options) {
  const { namespace, cache, scope, progress } = options;
  const excluded = new Set(scope?.commits);
  const included = (path: string) =>
    !scope || (!covers(path, scope.paths) && (!scope.included.length || covers(path, scope.included)));
  const index = new FlowSources(repo, included, namespace, cache, progress);
  const lines = new Map<string, Map<string, [number | null, number | null]>>();
  const pending = new Map<string, { path: string; name: string; row: Row }>();
  const rows: Row[] = [];
  const observations = new Map<string, { row: Row; landing: Landing; findings: AuditFinding[] }>();
  let previous: string | null | undefined,
    week: string | undefined,
    gaps = 0,
    peakMissing = 0;
  function closeWeek() {
    if (!pending.size) return;
    const status = index.exportStatus();
    for (const { path, name, row } of pending.values()) row.counts[status(path, name)]++;
    pending.clear();
  }
  function perFile(commit: string, path: string, added: number | null, deleted: number | null) {
    if (!included(path) || !(isTest(path) || productionSource(path))) return;
    const paths = lines.get(commit) ?? new Map();
    paths.set(path, [added, deleted]);
    lines.set(commit, paths);
  }
  function observe(
    landing: Landing,
    changes: Change[],
    all: AuditFinding[],
    counts: Report["counts"],
    entries: ReadonlyMap<string, { after?: string }>,
    areaOf: (path: string) => string,
    imports: { test: string; path: string; side: "before" | "after" }[],
  ) {
    const { commit, parent, committedAt, subject, skipped } = landing;
    const incoming = weekOf(committedAt);
    if (incoming !== week) closeWeek();
    week = incoming;
    if (previous !== parent) {
      if (previous !== undefined) gaps++;
      index.reset(parent);
    }
    previous = commit;
    peakMissing = Math.max(peakMissing, index.missing);
    const duplicateBlocks = index.update(changes, skipped, entries);
    peakMissing = Math.max(peakMissing, index.missing);
    const stats = lines.get(commit);
    lines.delete(commit);
    const files = changes.filter((f) => included(f.path));
    const missing = skipped.filter((f) => included(f.path));
    if (
      excluded.has(commit) ||
      (scope?.excludeMerges && landing.merge) ||
      (scope && !files.length && !missing.length && (landing.paths > 0 || scope.included.length))
    )
      return;
    const findings = all.filter((f) => included(f.path));
    const moved = new Set(
      findings
        .filter(
          (f) =>
            f.kind === "file-moved" &&
            included(f.output) &&
            productionSource(f.path) === productionSource(f.output) &&
            isTest(f.path) === isTest(f.output),
        )
        .flatMap((f) => [f.path, f.output]),
    );
    const areas = new Set(files.filter((f) => productionSource(f.path)).map((f) => areaOf(f.path)));
    const testAreas = new Set(files.filter((f) => isTest(f.path)).map((f) => areaOf(f.path)));
    const weak = findings.filter(
      (f) =>
        f.severity === "blocking" && f.review?.confidence !== "contextual" && weakeningKinds.has(f.kind),
    );
    const row: Row = {
      commit,
      week,
      factory: landing.factory?.id ?? null,
      partial: !!missing.length || counts.incomplete,
      formatting:
        /^(?:style|format|lint|prettier|chore\((?:format|lint|prettier)\))(?:\([^)]*\))?(?:[!: ]|$)/i.test(
          subject,
        ),
      coChange: weak.some((f) => areas.has(f.area)),
      directImport: imports.some(
        (link) =>
          included(link.path) &&
          weak.some((f) => f.path === link.test && link.side === (f.side ?? "after")),
      ),
      counts: counters(),
      duplicateBlocks,
      survival: emptySurvival(),
      byKind: new Map(),
      removals: [],
    };
    rows.push(row);
    observations.set(commit, { row, landing, findings });
    const c = row.counts;
    for (const [path, [added, deleted]] of stats ?? []) {
      if (moved.has(path)) continue;
      if (added === null || deleted === null) {
        row.partial = true;
        continue;
      }
      if (isTest(path)) {
        c.testAdded += added;
        c.testDeleted += deleted;
      } else {
        c.productAdded += added;
        c.productDeleted += deleted;
        if (!testAreas.has(areaOf(path))) c.withoutTests += added;
      }
    }
    const inventory = new Map(counts.files.map((f) => [f.path, f]));
    for (const { path, after } of files) {
      if (!isTest(path) || after === undefined) continue;
      const file = inventory.get(path);
      const mocks = index.mocks(path);
      if (!file || file.incomplete || mocks === undefined) {
        row.partial = true;
        continue;
      }
      c.testFiles++;
      c.tests += file.after.tests;
      c.assertions += file.after.assertions;
      c.mocks += mocks;
    }
    for (const f of findings) {
      if (f.ratchet) c[f.ratchet.direction === "added" ? "baselinesAdded" : f.ratchet.direction]++;
      if (f.kind === "new-export" && productionSource(f.path)) {
        const key = JSON.stringify([f.path, f.output]);
        const prior = pending.get(key);
        if (prior) prior.row.counts.removed++;
        pending.set(key, { path: f.path, name: f.output, row });
      }
    }
    const reversed = () => {
      const removed: Removal[] = [];
      const backwards = changes.map(({ path, before, after }) => ({ path, before: after, after: before }));
      for (const f of checkEvidence(backwards, [], false, options.protect, {
        reporters: options.reporters,
        unprotect: options.unprotect,
      }).findings)
        if (reversible.has(f.kind) && included(f.path))
          removed.push({
            status: "removed",
            kind: f.kind,
            path: f.path,
            side: "before",
            ...(f.line && { line: f.line }),
          });
      return removed;
    };
    const removed = cache
      ? cache.derived(
          [namespace, "removed", commit, parent, scope?.paths, scope?.included, skipped],
          reversed,
        )
      : reversed();
    if (options.details !== false) row.removals = removed;
    for (const { kind } of removed) {
      const bucket = row.byKind.get(kind) ?? kindCounts();
      bucket.removed++;
      row.byKind.set(kind, bucket);
    }
  }
  function finish(tip: string, revisions: Revision[], commits: Measured[], split: number) {
    closeWeek();
    for (const { row, findings } of observations.values()) {
      for (const f of findings) {
        const k = row.byKind.get(f.kind) ?? kindCounts();
        k.introduced++;
        k[f.status]++;
        row.byKind.set(f.kind, k);
      }
    }
    const measure = options.survival !== false;
    // Skipping survival must avoid the follow-up history and every blame
    // request, including on warm runs. Missing measurements are not zeros.
    const coverage = measure
      ? lineSurvival(
          repo,
          tip,
          revisions,
          new Map(rows.filter((r) => !r.formatting).map((r) => [r.commit, r.survival])),
          included,
          namespace,
          cache,
          progress,
        )
      : { through: null, files: null, unavailable: null, clockReversals: null };
    const rework = (measure ? horizons : []).map((days) => {
      const inputs = commits.flatMap((commit) => {
        const entry = observations.get(commit.commit);
        if (!entry || entry.row.partial) return [];
        const { row, landing, findings } = entry;
        const originated = row.survival.originated,
          retained = row.survival.retained[days];
        if (!originated || retained === null) return [];
        const active = signals({
          ...landing,
          findings,
          calibration: scope
            ? findings.some((f) => f.kind === "growth" && !isTest(f.path))
              ? ["growth-other"]
              : []
            : commit.calibration,
        });
        if (row.coChange) active.push("co-change");
        if (row.counts.withoutTests) active.push("untested-growth");
        return [
          {
            time: Date.parse(landing.committedAt) / 1000,
            validation: landing.validation,
            size: commit.size,
            observed: retained * 2 < originated ? ["majority-removed"] : [],
            signals: active,
          },
        ];
      });
      return {
        days,
        ...sizeBaseline(
          inputs,
          ["blocked", "weakened", "co-change", "untested-growth", "growth-other"],
          ["majority-removed"],
          split,
          days,
        ),
      };
    });
    return {
      version: 1,
      survivalStatus: measure ? ("enabled" as const) : ("not-measured" as const),
      coverage: { ...coverage, gaps, peakMissingSources: peakMissing, filtered: !!scope },
      overall: summarize(rows, measure),
      weekly: [...Map.groupBy(rows, (r) => r.week)]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([week, group]) => ({
          week,
          ...summarize(group, measure),
          factories: [...Map.groupBy(group, (r) => r.factory)]
            .sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""))
            .map(([factory, bucket]) => ({ factory, ...summarize(bucket, measure) })),
        })),
      rework,
      landings:
        options.details === false
          ? []
          : rows.map((r) => ({
              ...summarize([r], measure),
              commit: r.commit,
              week: r.week,
              factory: r.factory,
              partial: r.partial,
              formatting: r.formatting,
              removals: r.removals,
              survival: {
                ...r.survival,
                share: Object.fromEntries(
                  horizons.map((days) => {
                    const count = r.survival.retained[days];
                    return [days, count === null ? null : ratio(count, r.survival.originated ?? 0)];
                  }),
                ),
              },
            })),
    };
  }
  return { perFile, observe, finish };
}
