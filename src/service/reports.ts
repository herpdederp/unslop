import { digest, requireThat } from "../core.js";
import { summarizeBaseline, type Observation } from "../line/baseline.js";
import { report, type Measured, type Outcomes, type Probe, type Rework } from "../line/metrics.js";
import { levelExposure, type Levels } from "../line/exposure.js";
import { changeById } from "../line/state.js";
import type { Advice } from "../inspection/advisors.js";
import type { Replay } from "../inspection/replay.js";
import { measurements } from "./measurements.js";
import { loadJob } from "./records.js";
import type { Transaction } from "./transactions.js";

export async function retainedBundle({ s, j }: Transaction, id: string) {
  const job = await loadJob(j, id),
    e = job.execution,
    c = changeById(s, e.binding.change);
  const saved = await j.latest<Record<string, unknown>>("bundle/" + id);
  const records = await j.records(id);
  const reviews = c.frozen.filter((f) => f.execution === id),
    tags = job.analysis.classes;
  const history = await j.history("bundle/" + id);
  return {
    version: 1,
    identity: e,
    producers: records,
    spec: job.spec,
    intent: job.intent,
    analysis: job.analysis,
    decision: job.last,
    ...saved,
    operations: {
      strategy: job.work,
      actual: job.status,
      currentRecords: records,
      limits: job.last?.limits,
      reason: job.reason,
      published: job.published,
      history: c.sessions,
      attempts: c.frozen.map((f) => f.execution),
      review: reviews,
      draw: c.draw,
      rounds: c.rounds,
      costs: c.costs,
      defects: c.defects,
      release: c.released,
      releaseReview: c.releaseReview,
      merge: c.merged,
      takeover: c.takeover,
      approvals: s.gates[c.id],
      controls: s.controls.filter((r) => r.host === c.id).map((r) => r.id),
      audits: s.audits.filter((a) => a.change === c.id),
      holds: s.holds.filter((h) => tags.includes(h.class)),
      journal: history.map((row) => ({ at: row.at, digest: row.digest, event: row.event })),
      receiptDigest: digest(records),
    },
  };
}
export async function lineReport({ s, j, at, pilot }: Transaction, from: number) {
  requireThat(from <= at, "invalid-report-period");
  const runs: Measured[] = [];
  for (const path of await j.streams("execution/")) {
    const job = await loadJob(j, path.slice("execution/".length)),
      e = job.execution,
      records = await j.records(e.id);
    const checks = [...(records.build?.checks ?? []), ...(records.verify?.checks ?? [])];
    const ci = checks.length
      ? (Math.max(...checks.map((c) => c.end)) - Math.min(...checks.map((c) => c.start))) / 60000
      : 0;
    runs.push({
      change: e.binding.change,
      execution: e.id,
      analysis: job.analysis,
      decision: job.last,
      ci,
      at: e.created,
    });
  }
  const events: Outcomes = {
    assessed: [],
    corrections: [],
    confirmed: [],
    advisors: [],
    seeded: [],
    shadow: [],
  };
  async function latest<T>(prefix: string, includePast = false) {
    const rows = [];
    for (const path of await j.streams(prefix)) {
      const row = (await j.history<T>(path, true))[0];
      if (row && (includePast || (row.at >= from && row.at <= at))) rows.push(row);
    }
    return rows;
  }
  for (const row of await latest<Outcomes["assessed"][number]>("assessed/")) events.assessed.push(row.data);
  for (const row of await latest<Outcomes["corrections"][number]>("correction/"))
    events.corrections.push(row.data);
  for (const row of await latest<Outcomes["confirmed"][number]>("confirmed/"))
    events.confirmed.push(row.data);
  for (const row of await latest<{ score: Outcomes["shadow"][number] }>("shadow/"))
    events.shadow.push(row.data.score);
  for (const row of await latest<{ report: Advice }>("advice/")) {
    const { model, prompt, step, tokens } = row.data.report;
    events.advisors.push({ model, prompt, step, tokens, ref: row.digest });
  }
  for (const path of await j.streams("seeded/"))
    for (const row of await j.history<{ result: Replay }>(path))
      if (row.at >= from && row.at <= at) events.seeded.push(row.data.result);
  const baseline = (await latest<Observation>("observation/", true)).map((row) => row.data);
  const drift = (await j.history("drift"))
    .filter((row) => row.at >= from && row.at <= at)
    .map(({ data, at }) => ({ data, at }));
  const probes = (await j.history<Probe>("probes")).map((e) => e.data);
  const rework = (await j.history<Rework>("rework")).map((e) => e.data);
  return {
    ...report(s, at, runs, probes, rework, from, events),
    baseline: summarizeBaseline(baseline, Math.max(from, pilot.started ?? from), at),
    drift,
    levelDays: levelExposure(await j.history<Levels>("levels"), from, at),
    pilot: {
      observed: await measurements({ s, j, at, pilot }),
      started: pilot.started,
      threshold: pilot.rule,
      stopped: pilot.stopped ?? false,
      phases: pilot.exits.map((exit) => ({ phase: exit.phase, at: exit.at, proof: digest(exit.evidence) })),
    },
  };
}
