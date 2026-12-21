import { z } from "zod";
import { DAY, digest, distinct, gitSha, hash, id, reason, requireThat, unique } from "../core.js";
import { readBehavior, seal } from "../review/behavior.js";
import { paired, total, unit, type Pair, type Value } from "./paired.js";

const time = z.iso.datetime({ offset: true });
const measure = z.number().nonnegative().max(1e9);
const producer = z.strictObject({
  id,
  scope: z.enum(["agent", "factory", "workflow"]),
  name: reason,
  version: reason,
  configuration: reason,
});
const attempt = z.strictObject({ usd: measure.nullable(), reviewMinutes: measure.nullable() });
const defect = z.strictObject({
  root: id,
  at: time,
  requirement: reason,
  reproducer: reason,
  control: reason,
});
const correction = z.strictObject({ id, at: time, evidence: reason });
const followUp = z.strictObject({
  through: time,
  by: id,
  basis: reason,
  defects: z.array(defect).nullable(),
  rework: z.array(correction).nullable(),
});
const row = z.strictObject({
  repository: reason,
  task: id,
  base: gitSha,
  head: gitSha.nullable(),
  producer: id.nullable(),
  work: reason,
  band: reason,
  block: id.optional(),
  endedAt: time,
  result: z.enum(["success", "failed", "abandoned"]).nullable(),
  attempts: z.array(attempt).min(1).nullable(),
  growth: z.strictObject({ by: id, unnecessaryLines: z.int().nonnegative(), basis: reason }).nullable(),
  followUp: followUp.nullable(),
  behavior: hash.nullable(),
});
export const ledger = z.strictObject({
  asOf: time,
  match: z.enum(["exact", "matched"]),
  producers: z.array(producer).max(24),
  runs: z.array(row).min(1).max(50000),
});
type Run = z.infer<typeof row>;
type RecordOfRun = { run: Run; block: string; measures: Partial<Record<Metric, Value>>; faultSet?: string };
const metrics = [
  "defects30d",
  "rework30d",
  "reviewMinutes",
  "unnecessaryLines",
  "protectionLost",
  "usdPerSuccess",
  "successRate",
] as const;
type Metric = (typeof metrics)[number];

function values(run: Run, asOf: number, reports: Map<string, unknown>, producers: Set<string>) {
  const ended = Date.parse(run.endedAt);
  requireThat(ended <= asOf, "task-after-cutoff");
  requireThat(!run.producer || producers.has(run.producer), "unknown-producer");
  const measures: RecordOfRun["measures"] = {};
  if (run.result !== null) measures.successRate = unit(Number(run.result === "success"));
  if (run.attempts) {
    if (run.attempts.every((a) => a.reviewMinutes !== null))
      measures.reviewMinutes = unit(run.attempts.reduce((sum, a) => sum + a.reviewMinutes!, 0));
    if (run.result !== null && run.attempts.every((a) => a.usd !== null))
      measures.usdPerSuccess = unit(
        run.attempts.reduce((sum, a) => sum + a.usd!, 0),
        Number(run.result === "success"),
      );
  }
  if (run.growth) {
    requireThat(!producers.has(run.growth.by) && run.head, "independent-growth-review-required");
    measures.unnecessaryLines = unit(run.growth.unnecessaryLines);
  }
  if (run.followUp) {
    const f = run.followUp;
    requireThat(!producers.has(f.by) && run.head, "independent-outcome-review-required");
    const horizon = ended + 30 * DAY;
    const through = Date.parse(f.through);
    requireThat(through >= ended && through <= asOf, "invalid-follow-up-window");
    requireThat(
      [...(f.defects ?? []), ...(f.rework ?? [])].every(
        (e) => Date.parse(e.at) >= ended && Date.parse(e.at) <= through,
      ),
      "outcome-outside-observation",
    );
    if (through >= horizon) {
      if (f.defects)
        measures.defects30d = unit(
          unique(f.defects.filter((d) => Date.parse(d.at) <= horizon).map((d) => d.root)).length,
        );
      if (f.rework)
        measures.rework30d = unit(Number(f.rework.some((event) => Date.parse(event.at) <= horizon)));
    }
  }
  let faultSet: string | undefined;
  if (run.behavior) {
    const input = reports.get(run.behavior);
    requireThat(input, "missing-behavior-report");
    const r = readBehavior(input);
    requireThat(r.head === run.head && r.base === run.base, "behavior-commit-mismatch");
    if (
      r.trials.length &&
      !r.omitted.length &&
      !r.selection.unselected.length &&
      !r.selection.unscanned.length &&
      r.trials.every((t) => t.outcome !== "inconclusive")
    ) {
      const { identity, scopes } = z
        .object({ identity: z.object({}).passthrough(), scopes: z.object({ oldBase: z.object({ hash }) }) })
        .parse(input);
      faultSet = digest([
        identity,
        scopes.oldBase.hash,
        r.matrix.oldBase.tests,
        r.trials.map((t) => t.fault.id).sort(),
      ]);
      measures.protectionLost = unit(Number(r.trials.some((t) => t.outcome === "lost")));
    }
  }
  return { measures, faultSet };
}

export function compare(input: unknown, behaviorReports: unknown[] = []) {
  const data = ledger.parse(input);
  const asOf = Date.parse(data.asOf);
  const ids = data.producers.map((p) => p.id);
  requireThat(
    distinct(ids) && distinct(data.producers.map(({ id: _id, ...p }) => digest(p))),
    "duplicate-producer",
  );
  const producers = new Set(ids);
  const reports = new Map(behaviorReports.map((raw) => [readBehavior(raw).fingerprint, raw]));
  requireThat(
    reports.size === behaviorReports.length &&
      [...reports.keys()].every((k) => data.runs.some((r) => r.behavior === k)),
    "duplicate-or-unused-behavior-report",
  );
  const seen = new Set<string>();
  const blocks = new Map<string, Map<string, RecordOfRun>>();
  const rows: RecordOfRun[] = [];
  for (const run of data.runs) {
    const measured = values(run, asOf, reports, producers);
    if (!run.producer) continue;
    const exact = data.match === "exact";
    requireThat(exact ? !run.block : !!run.block, "invalid-match-block");
    const task = digest([run.repository, run.task, run.producer]);
    requireThat(!seen.has(task), "duplicate-task-for-producer");
    seen.add(task);
    const block = digest([run.repository, exact ? run.task : run.block]);
    const peers = blocks.get(block) ?? new Map<string, RecordOfRun>();
    requireThat(!peers.has(run.producer), "duplicate-producer-in-block");
    for (const peer of peers.values()) {
      requireThat(
        peer.run.work === run.work &&
          peer.run.band === run.band &&
          (exact
            ? peer.run.base === run.base
            : Math.abs(Date.parse(peer.run.endedAt) - Date.parse(run.endedAt)) <= 30 * DAY),
        "incomparable-work",
      );
    }
    const entry = { run, block, ...measured };
    peers.set(run.producer, entry);
    blocks.set(block, peers);
    rows.push(entry);
  }
  const summaries = data.producers.map((p) => {
    const all = rows.filter((r) => r.run.producer === p.id);
    return {
      ...p,
      tasks: all.length,
      attemptsKnown: all.filter((r) => r.run.attempts).length,
      attempts: all.reduce((sum, r) => sum + (r.run.attempts?.length ?? 0), 0),
      measures: Object.fromEntries(
        metrics.map((metric) => {
          const observed = all.flatMap((r) => (r.measures[metric] ? [r.measures[metric]!] : []));
          return [
            metric,
            { observed: observed.length, missing: all.length - observed.length, ...total(observed) },
          ];
        }),
      ),
    };
  });
  const pairs = ids.flatMap((left, index) =>
    ids.slice(index + 1).map((right) => {
      const matched = [...blocks.values()].flatMap((peers) => {
        const a = peers.get(left),
          b = peers.get(right);
        return a && b ? [{ a, b }] : [];
      });
      const measures = Object.fromEntries(
        metrics.map((metric) => {
          const complete: Pair[] = [];
          const missing: string[] = [];
          for (const { a, b } of matched) {
            const x = a.measures[metric],
              y = b.measures[metric];
            if (!x || !y || (metric === "protectionLost" && a.faultSet !== b.faultSet))
              missing.push(a.block);
            else complete.push({ repository: a.run.repository, left: x, right: y });
          }
          return [metric, { ...paired(complete), excludedBlocks: missing }];
        }),
      );
      return {
        left,
        right,
        matched: matched.length,
        unmatchedLeft: rows.filter((r) => r.run.producer === left).length - matched.length,
        unmatchedRight: rows.filter((r) => r.run.producer === right).length - matched.length,
        assignments: matched.map(({ a, b }) => ({
          block: a.block,
          repository: a.run.repository,
          left: a.run.task,
          right: b.run.task,
        })),
        measures,
      };
    }),
  );
  return seal({
    kind: "unslop-comparison-v1",
    ledger: digest(data),
    asOf: data.asOf,
    match: data.match,
    runs: data.runs.length,
    unattributed: data.runs.length - rows.length,
    summaries,
    pairs,
  });
}

// Seed a collection worksheet from direct factory or CI records. Git history
// cannot tell us which attempts failed, what they cost, or who reviewed them.
export function worksheet(input: unknown, repository: string, asOf: string) {
  const audit = z
    .object({
      commits: z.array(
        z.object({
          commit: gitSha,
          parent: gitSha.nullable(),
          committedAt: time,
          work: z.string().optional(),
          factoryConfidence: z.string().optional(),
          factory: z
            .object({
              id: id.nullable(),
              version: reason.nullable(),
              scope: z.string().optional(),
              disputed: z.boolean().optional(),
            })
            .optional(),
        }),
      ),
    })
    .parse(input);
  const producers = new Map<string, z.infer<typeof producer>>();
  const runs: Run[] = [];
  const cutoff = Date.parse(time.parse(asOf));
  for (const c of audit.commits) {
    if (!c.parent) continue;
    requireThat(Date.parse(c.committedAt) <= cutoff, "task-after-cutoff");
    const factory = c.factory;
    let source: string | null = null;
    if (
      c.factoryConfidence === "direct" &&
      factory?.id &&
      factory.version &&
      !factory.disputed &&
      factory.scope !== "publisher"
    ) {
      const identity = {
        scope: factory.scope === "workflow" ? ("workflow" as const) : ("factory" as const),
        name: factory.id,
        version: factory.version,
        configuration: "recorded version",
      };
      source = "p-" + digest(identity).slice(0, 16);
      producers.set(source, { id: source, ...identity });
    }
    runs.push({
      repository,
      task: c.commit,
      base: c.parent,
      head: c.commit,
      endedAt: c.committedAt,
      work: c.work ?? "unclassified",
      band: "unclassified",
      producer: source,
      result: null,
      attempts: null,
      growth: null,
      followUp: null,
      behavior: null,
    });
  }
  return ledger.parse({ asOf, match: "exact", producers: [...producers.values()], runs });
}
