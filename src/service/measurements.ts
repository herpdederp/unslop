import { DAY, digest, requireThat, unique } from "../core.js";
import type { Replay } from "../inspection/replay.js";
import { settings } from "../inspection/probes.js";
import { summarizeBaseline, validateObservation, type Observation } from "../line/baseline.js";
import type { Journal } from "../records/store.js";
import { percentile, type Probe } from "../line/metrics.js";
import type { Pilot } from "../line/phases.js";
import type { Transaction } from "./transactions.js";
import { loadJob } from "./records.js";

export type Exit = Pilot["exits"][number]["evidence"];
export async function recordObservation(j: Journal, pilot: Pilot, at: number, value: Observation) {
  requireThat(pilot.rule && pilot.started !== undefined && !pilot.stopped, "record-threshold-first");
  const path = "observation/" + value.id;
  validateObservation(value, at, await j.latest<Observation>(path));
  return j.save(path, "observed", value, at);
}
export async function observations(j: Journal) {
  return (await j.latestByPrefix<Observation>("observation/")).map((row) => row.data);
}
export async function measurements({ s, pilot, j, at }: Transaction) {
  const from = pilot.exits.at(-1)?.at ?? pilot.started ?? at;
  if (s.phase === 0) {
    const rows = await observations(j);
    const baseline = summarizeBaseline(rows, from, at);
    const probes = (await j.history<Probe & { week: number }>("probes")).filter(
      (r) => r.at >= from && r.at <= at,
    );
    const missing: string[] = [];
    for (const task of pilot.rule?.tasks ?? [])
      for (const mode of settings(s.policy)) {
        for (const week of [0, 1]) {
          if (
            !probes.some(
              (r) =>
                r.at >= from + week * 7 * DAY &&
                r.data.task === task &&
                r.data.history === mode &&
                r.data.week === week,
            )
          )
            missing.push([task, mode, week].join("/"));
        }
      }
    return {
      phase: 0 as const,
      from,
      observations: digest(rows),
      benchmarks: digest(probes.map((r) => r.digest)),
      missing,
      changes: baseline.changes,
      humanMinutesPerSpec: baseline.humanMinutesPerSpec,
      reworkRate: baseline.reworkRate,
      surfaceGrowth: baseline.surfaceGrowth,
    };
  }
  if (s.phase === 1) {
    const gateStart = Math.max(from, pilot.access?.at ?? from);
    const reviews = Object.values(s.changes).filter((c) =>
      c.frozen.some(
        (f) =>
          f.at >= gateStart && f.binding.policy === s.approved && f.proposed === "would-merge" && f.review,
      ),
    );
    const corrected: string[] = [];
    for (const path of await j.streams("correction/")) {
      const r = (await j.history<{ change: string }>(path, true))[0]!;
      if (r.at >= gateStart && r.at <= at) corrected.push(r.data.change);
    }
    const last = (await j.history<{ result: Replay }>("seeded/" + s.policy.history, true))[0];
    const result =
      last && last.at >= gateStart && last.at <= at && last.data.result.policy === s.approved
        ? last.data.result
        : undefined;
    const cases = result?.results.filter((r) => r.kind !== "clean") ?? [];
    return {
      phase: 1 as const,
      gateStart,
      liveAccess: pilot.access?.report,
      reviewed: unique([...reviews.map((c) => c.id), ...corrected]).length,
      corrected: unique(corrected).length,
      seeded: cases.length,
      missed: cases.filter((c) => !c.passed).length,
      passed: result?.passed ?? false,
    };
  }
  if (s.phase === 2) {
    const ci: number[] = [],
      holdouts: string[] = [];
    for (const path of await j.streams("execution/")) {
      const job = await loadJob(j, path.slice("execution/".length)),
        e = job.execution;
      if (e.created < from || e.created > at || e.binding.policy !== s.approved) continue;
      const r = await j.records(e.id),
        checks = [...(r.build?.checks ?? []), ...(r.verify?.checks ?? [])];
      if (checks.length)
        ci.push((Math.max(...checks.map((c) => c.end)) - Math.min(...checks.map((c) => c.start))) / 60000);
      if (
        !r.conflict &&
        r.verify &&
        r.build &&
        job.last?.proposed === "would-merge" &&
        r.verify.checks.some((c) => c.check === "holdout" && c.status === "pass" && c.scenarios?.length)
      )
        holdouts.push(digest(r.verify.receipt));
    }
    return { phase: 2 as const, from, p95: percentile(ci, 0.95), measured: ci.length, holdouts };
  }
  const drift = (await j.history("drift", true))[0];
  const fresh = drift && drift.at >= from && drift.at <= at ? drift.digest : undefined;
  return {
    phase: s.phase,
    from,
    drift: fresh,
    controls: digest({
      decoys: s.decoys,
      reviews: s.controls.filter((c) => c.at >= from).map((c) => [c.commitment, c.outcome]),
    }),
  };
}

// Evidence that only an operator can attest to (such as an access rehearsal)
// accompanies the machine-derived totals. Both are retained with the signature.
export function verifyMeasurements(m: Awaited<ReturnType<typeof measurements>>, proof: Exit) {
  if (m.phase === 0) {
    const b = proof.baseline;
    if (!b?.build) return;
    requireThat(
      m.changes > 0 &&
        !m.missing.length &&
        m.observations === b.observations &&
        m.benchmarks === b.benchmarks &&
        m.humanMinutesPerSpec === b.humanMinutesPerSpec &&
        m.reworkRate === b.reworkRate &&
        m.surfaceGrowth === b.surfaceGrowth,
      "baseline-ledger-mismatch",
    );
  } else if (m.phase === 1) {
    const g = proof.gate;
    requireThat(
      m.passed &&
        g &&
        m.liveAccess === g.liveAccess &&
        m.reviewed === g.reviewed &&
        m.corrected === g.corrected &&
        m.gateStart === g.gateStart &&
        m.seeded === g.seeded &&
        m.missed === g.missed,
      "gate-ledger-mismatch",
    );
  } else if (m.phase === 2) {
    const v = proof.verification;
    requireThat(v && v.p95 === m.p95 && m.holdouts.includes(v.realHoldout), "verification-ledger-mismatch");
  } else if (m.phase === 3) {
    const d = proof.cleanup;
    requireThat(d && d.drift === m.drift && d.controls === m.controls, "cleanup-ledger-mismatch");
  }
}
