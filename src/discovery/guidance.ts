import { allows, type Domain } from "./domains.js";
import { execute, type Execution, type Scenario } from "./execute.js";
import type { Data, Recorder } from "./model.js";
import type { Plan, Target } from "./plans.js";
import type { Meter } from "./coverage.js";

function* changes(value: Data, d: Domain, depth = 0): Generator<Data> {
  if (depth > 5) return;
  if (typeof value === "number") {
    yield* d.numbers;
    yield* [value + 1, value - 1, value * 2, -value, value / 2, 0, 1, -1, 10, 100];
  } else if (typeof value === "string") {
    yield* d.strings;
    yield* [
      value.trim(),
      value.toLowerCase(),
      value.toUpperCase(),
      value + " ",
      value + value,
      "",
      value.slice(1),
    ];
    for (const n of d.numbers) if (Number.isInteger(n) && n > 0 && n <= 128) yield "x".repeat(n);
  } else if (typeof value === "boolean") yield !value;
  else if (Array.isArray(value)) {
    if (value.length) {
      yield value.slice(1);
      yield value.toReversed();
      if (value.length < 16) yield [...value, value[0]!];
    }
    for (const [i, v] of value.slice(0, 8).entries())
      for (const next of changes(v, d, depth + 1)) yield value.with(i, next);
  } else if (value) {
    for (const key of Object.keys(value).slice(0, 12)) {
      const copy = { ...value };
      delete copy[key];
      yield copy;
      for (const next of changes(value[key]!, d, depth + 1)) yield { ...value, [key]: next };
    }
  }
}

function* mutate(t: Target, row: Data[], seed: number) {
  if (!row.length) return;
  const candidates = row.map((v) => changes(v, t.domain));
  // Interleave positions before exhausting any single nested field.
  for (let i = 0; i < 64; i++) {
    let live = false;
    for (let j = 0; j < row.length; j++) {
      const index = (seed + j) % row.length;
      const next = candidates[index]!.next();
      if (!next.done) {
        live = true;
        yield row.with(index, next.value);
      }
      if (i < Math.min(t.rows.length, 16)) {
        live = true;
        const other = t.rows[(i + seed) % t.rows.length]!;
        if (index < other.length) yield row.with(index, other[index]!);
      }
    }
    if (!live) break;
  }
}

function corpus(t: Target, parents: Data[][], seed: number) {
  const seen = new Set(t.rows.map((r) => JSON.stringify(r)));
  const queue = parents.toReversed().map((row) => mutate(t, row, seed));
  let budget = 2048;
  return {
    retain: (row: Data[]) => queue.unshift(mutate(t, row, seed)),
    next(limit: number) {
      const result: Scenario[] = [];
      while (queue.length && result.length < limit && budget-- > 0) {
        const parent = queue.shift()!;
        const next = parent.next();
        if (next.done) continue;
        queue.push(parent);
        const input = next.value;
        if (!allows(t.domain, input, true)) continue;
        const key = JSON.stringify(input);
        if (key.length > 8192 || seen.has(key)) continue;
        seen.add(key);
        result.push({ mode: "single", calls: [input], guided: true });
      }
      return result;
    },
  };
}

export function job(t: Target, scenarios: Scenario[]) {
  return {
    source: t.slice.source,
    trace: t.slice.probe?.source,
    module: t.slice.module,
    guard: t.slice.guard,
    scenarios,
  };
}

export type Trial = { plan: Plan; left: Execution; right?: Execution; useful?: number[] };

// Run a bounded second stage on property cases. Retain inputs for further
// mutation only when the measured execution reached a new line or outcome.
// A failed follow-up can never discard an original observation.
export function guide(trials: Trial[], meter: Meter, r: Recorder) {
  const limit = r.config.mutations ?? 12;
  if (!limit) return;
  const candidates = trials.flatMap(({ plan, left, useful }) => {
    const t = plan.target;
    if (
      plan.technique !== "property" ||
      "failure" in left ||
      !useful?.length ||
      t.domain.literalOnly ||
      !t.domain.params.length
    )
      return [];
    const parents = useful.map((i) => plan.scenarios[i]!.calls[0]!);
    return [{ t, plan, left, queue: corpus(t, parents, r.config.seed) }];
  });
  for (;;) {
    const jobs = candidates.flatMap((c) => {
      const { base, extra, stats } = meter.lookup(c.t);
      if (stats.guided >= limit || new Set([...base, ...extra]).size >= stats.lines + stats.branches)
        return [];
      const next = c.queue.next(Math.min(6, limit - stats.guided));
      return next.length ? [{ ...c, next, stats }] : [];
    });
    if (!jobs.length) break;
    const records = execute(
      jobs.map((j) => job(j.t, j.next)),
      r.config.timeoutMs,
    );
    for (const [i, { t, plan, left, next, queue, stats }] of jobs.entries()) {
      const result = records[i]!;
      stats.guided += next.length;
      if ("failure" in result) {
        r.runtime.coverage!.guided.failed += next.length;
        if (result.failure === "unstable") r.runtime.unstable++;
        r.runtime.incomplete.push({ subject: t.loc, reason: "guided-" + result.failure });
        r.metrics.property.skipped += next.length;
        continue;
      }
      for (const index of meter.observe(t, result, true) ?? []) queue.retain(next[index]!.calls[0]!);
      plan.scenarios.push(...next);
      left.results.push(...result.results);
    }
  }
}
