import { canonical, digest } from "../core.js";
import { domain, samples, signature, type Domain, type Shape } from "./domains.js";
import { slicer, type Slice } from "./slice.js";
import type { Named } from "./syntax.js";
import { compareKey, type Data, type Loc, type Recorder } from "./model.js";
import type { Program } from "./snapshot.js";
import type { Scenario } from "./execute.js";
import type { Example } from "./examples.js";

export type Target = {
  loc: Loc;
  domain: Domain;
  slice: Slice;
  rows: Data[][];
  public: boolean;
  examples: Map<string, Example>;
};
export type Technique =
  | "property"
  | "differential"
  | "idempotence"
  | "permutation"
  | "symmetry"
  | "sequence"
  | "history"
  | "concurrency";
export type Plan = { target: Target; peer?: Target; technique: Technique; scenarios: Scenario[] };
export function engineOf(t: Technique) {
  if (t === "property" || t === "differential") return t;
  if (t === "history" || t === "sequence" || t === "concurrency") return "state";
  return "metamorphic";
}
const sequenceName = /reduc|transition|dispatch|apply(?:Event|Action)|nextState/i;
const idempotent =
  /^(?:normalize|normalise|canonicali[sz]e|trim|saniti[sz]e|clean|strip|dedup(?:e|licate)?|unique|slugify|compact|sort|round|truncate|clamp)(?:[A-Z_]|$)/;
const orderFree =
  /(?:^|[a-z_])(?:[Cc]ount|[Tt]otal|[Ss]um|[Mm]ax|[Mm]in|[Aa]verage|[Mm]edian|[Ll]atest|[Ee]arliest|[Nn]ewest|[Oo]ldest|[Aa]ggregate|[Hh]ighest|[Ll]owest|[Mm]ostRecent|[Aa]ny|[Ee]very|[Hh]as[A-Z])(?:[A-Z_]|$)/;
const symmetric =
  /^(?:isEqual|equal|equals|areEqual|same|isSame|overlaps?|intersects?|distance|compare)(?:[A-Z_]|$)/;
function reducer(name: string, d: Domain) {
  const [s, a] = d.params;
  return !!(
    s &&
    a &&
    d.params.length === 2 &&
    d.stateCompatible &&
    (sequenceName.test(name) ||
      (/^(?:state|previous|prev|current|status)$/.test(s.name) &&
        /^(?:action|event|command|input|signal|transition)$/.test(a.name)))
  );
}
function needsState(t: Target) {
  return reducer(t.loc.name, t.domain) || t.slice.mutable;
}
function enabledMeta(name: string, d: Domain) {
  return (
    idempotent.test(name) ||
    symmetric.test(name) ||
    (orderFree.test(name) && d.params.some((p) => hasArray(p.shape)))
  );
}
function hasArray(s: Shape): boolean {
  return (
    s.kind === "array" ||
    (s.kind === "union" && s.items.some(hasArray)) ||
    (s.kind === "object" && s.fields.some((f) => f.value.kind === "array"))
  );
}
function groupKey(name: string, d: Domain) {
  const root = name.replace(/(?:Legacy|Reference|Baseline|Optimized|Fast|Slow|V\d+|_v\d+)$/, "");
  return [root || name, signature(d)].join("#");
}
export function select(p: Program, functions: Named[], r: Recorder): Target[] {
  const { config, runtime } = r;
  const targets: (Target & { rank: number })[] = [];
  const build = slicer(p);
  function skip(why: string) {
    runtime.exclusions[why] = (runtime.exclusions[why] ?? 0) + 1;
  }
  runtime.functions = functions.length;
  for (const f of functions) {
    if (f.fn.asteriskToken || !f.fn.parameters.length) {
      skip("generator-or-no-input");
      continue;
    }
    const d = domain(f, p.checker);
    if (!d) {
      skip("unsupported-domain");
      continue;
    }
    const slice = build(f);
    if ("reason" in slice) {
      skip(slice.reason);
      continue;
    }
    const rank = Number(f.public) + 2 * Number(enabledMeta(f.name, d)) + 4 * Number(reducer(f.name, d));
    targets.push({ loc: f.loc, domain: d, slice, rows: [], rank, public: f.public, examples: new Map() });
  }
  runtime.eligible = targets.length;
  // Keep pairs together near the front. The order is stable across machines.
  const compatible = Map.groupBy(targets, (t) => groupKey(t.loc.name, t.domain));
  for (const group of compatible.values())
    if (group.length > 1 && group.length <= 8) for (const t of group) t.rank += 3;
  targets.sort((a, b) => b.rank - a.rank || compareKey(digest(a.loc), digest(b.loc)));
  const selected = targets.slice(0, config.maxFunctions);
  if (targets.length > selected.length)
    runtime.exclusions["function-limit"] = targets.length - selected.length;
  runtime.selected = selected.length;
  for (const t of selected) t.rows = samples(t.domain, config.cases, config.seed);
  return selected;
}

function permute(row: Data[]): Data[] | undefined {
  for (const [i, v] of row.entries()) {
    if (Array.isArray(v) && v.length > 1 && canonical(v) !== canonical(v.toReversed()))
      return row.with(i, v.toReversed());
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k, arr] of Object.entries(v))
        if (Array.isArray(arr) && arr.length > 1 && canonical(arr) !== canonical(arr.toReversed()))
          return row.with(i, { ...v, [k]: arr.toReversed() });
    }
  }
  return undefined;
}
function events(t: Target, limit: number): Scenario[] {
  const d = t.domain;
  const {
    params: [state, event],
  } = d;
  if (!state || !event) return [];
  const values = (param: typeof state) =>
    samples({ ...d, params: [param] }, Math.max(12, Math.min(limit, 32)), 1)
      .filter((row) => row.length)
      .map((row) => row[0]!);
  const states = values(state),
    actions = values(event);
  if (!actions.length || !states.length) return [];
  const cases = new Map<string, Scenario>();
  const add = (start: Data, events: Data[]) => {
    const calls = events.map((a, i) => (i === 0 ? [start, a] : [a]));
    if (cases.size < limit) cases.set(canonical(calls), { mode: "reduce", calls });
  };
  // Cover retries, both event orders, and then late repeats after a
  // different event. Every step uses the preceding result as its state.
  for (const a of actions.slice(0, Math.max(1, Math.floor(limit / 4)))) add(states[0]!, [a, a]);
  for (let delta = 1; delta <= actions.length; delta++) {
    for (let j = 0; j < actions.length; j++) {
      const a = actions[j]!,
        b = actions[(j + delta) % actions.length]!;
      add(states[0]!, [a, b, a]);
      add(states[(j + delta) % states.length]!, [b, a]);
      if (cases.size >= limit) return [...cases.values()];
    }
  }
  for (const start of states.slice(1)) for (const a of actions) add(start, [a, a]);
  return [...cases.values()];
}
export function plans(targets: Target[], r: Recorder): Plan[] {
  const out: Plan[] = [];
  const include = (target: Target, technique: Technique, scenarios: Scenario[], peer?: Target) => {
    const stat = r.metrics[engineOf(technique)];
    if (stat.status === "disabled" || !scenarios.length) return;
    stat.subjects++;
    out.push({ target, technique, scenarios, peer });
  };
  const singles = (rows: Data[][]) => rows.map((row) => ({ mode: "single" as const, calls: [row] }));
  for (const t of targets) {
    const {
      loc: { name },
      domain: d,
      rows,
    } = t;
    if (!rows.length) continue;
    if (r.metrics.property.status !== "disabled") include(t, "property", singles(rows));
    if (r.metrics.metamorphic.status !== "disabled" && enabledMeta(name, d)) {
      if (idempotent.test(name))
        include(
          t,
          "idempotence",
          rows.filter((row) => row.length).map((row) => ({ mode: "compose", calls: [row, row.slice(1)] })),
        );
      if (orderFree.test(name))
        include(
          t,
          "permutation",
          singles(
            rows.flatMap((row) => {
              const next = permute(row);
              return next ? [row, next] : [];
            }),
          ),
        );
      if (
        symmetric.test(name) &&
        d.params.length === 2 &&
        canonical(d.params[0]!.shape) === canonical(d.params[1]!.shape)
      )
        include(
          t,
          "symmetry",
          singles(
            rows
              .filter((row) => row.length === 2 && canonical(row[0]) !== canonical(row[1]))
              .flatMap((row) => [row, row.toReversed()]),
          ),
        );
    }
    if (r.metrics.state.status !== "disabled" && needsState(t)) {
      if (reducer(name, d)) include(t, "sequence", events(t, r.config.cases));
      if (t.slice.mutable && rows.length >= 2) {
        const scenarios: Scenario[] = [];
        for (let i = 0; i < Math.min(rows.length, 12); i++) {
          const a = rows[i]!,
            b = rows[(i + 1) % rows.length]!;
          // Hold the call index fixed while removing the intervening input.
          // A counter can differ from a fresh invocation even without interference.
          scenarios.push(
            { mode: "shared", calls: [a, b, a] },
            { mode: "shared", calls: [a, a, a] },
            { mode: "shared", calls: [b, b] },
          );
        }
        include(t, "history", scenarios);
        if (t.slice.async) {
          const schedules: Scenario[] = [];
          for (let i = 0; i < Math.min(rows.length, 8); i++) {
            const a = rows[i]!,
              b = rows[(i + 1) % rows.length]!;
            schedules.push(
              { mode: "concurrent", calls: [a, b] },
              { mode: "shared", calls: [a, b] },
              { mode: "shared", calls: [b, a] },
            );
          }
          include(t, "concurrency", schedules);
        }
      }
    }
  }
  if (r.metrics.differential.status !== "disabled") {
    for (const group of Map.groupBy(targets, (t) => groupKey(t.loc.name, t.domain)).values()) {
      if (group.length > 8) {
        r.metrics.differential.skipped += group.length;
        continue;
      }
      for (const [i, target] of group.entries())
        for (const peer of group.slice(i + 1)) {
          if (target.slice.hash === peer.slice.hash) continue;
          // Interleave both functions' boundary examples; require identical
          // parameter shapes, not just the same number of arguments.
          const rows = new Map<string, Data[]>();
          for (let j = 0; j < r.config.cases; j++)
            for (const side of [target, peer]) {
              const row = side.rows[j];
              if (row && rows.size < r.config.cases) rows.set(canonical(row), row);
            }
          include(target, "differential", singles([...rows.values()]), peer);
        }
    }
  }
  return out;
}
