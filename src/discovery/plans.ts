import { canonical, digest } from "../core.js";
import ts from "typescript";
import { domain, samples, signature, type Domain, type Shape, type Problem } from "./domains.js";
import { slicer, type Slice } from "./slice.js";
import type { Named } from "./syntax.js";
import { compareKey, emptyCoverage, type Data, type Loc, type Recorder } from "./model.js";
import type { Program } from "./snapshot.js";
import type { Scenario } from "./execute.js";
import { seedRows, type Example } from "./examples.js";
import { collectSeeds, type SeedSources } from "./seeds.js";
import { moduleBuilder } from "./modules.js";
import { probe } from "./probes.js";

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
const groupedReason = (reason: string) =>
  ["unresolved-binding", "unsupported-binding", "ambient-binding"].includes(reason)
    ? "external-or-unresolved"
    : reason;

function candidateGroup(t: Target) {
  // Partial and example-only generators do not establish signature equality.
  return t.domain.partial || t.domain.rest || !t.domain.params.length ? t : groupKey(t.loc.name, t.domain);
}

export function select(p: Program, functions: Named[], r: Recorder, sources: SeedSources): Target[] {
  const { config, runtime } = r;
  const targets: (Target & { named: Named; rank: number; fallback?: string })[] = [];
  const build = slicer(p),
    whole = moduleBuilder(p);
  const coverage = emptyCoverage();
  runtime.coverage = coverage;
  const record = (counts: Record<string, number>, k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };
  const examples = new Map<string, number>();
  function problem(f: Named, reason: string, parameter?: string) {
    record(coverage.blockers, reason);
    const n = examples.get(reason) ?? 0;
    if (n < 6) {
      coverage.diagnostics.push({ subject: f.loc, reason, ...(parameter ? { parameter } : {}) });
      examples.set(reason, n + 1);
    }
  }
  function skip(why: string) {
    record(runtime.exclusions, groupedReason(why));
  }
  runtime.functions = functions.length;
  for (const f of functions) {
    const sites = probe(f);
    coverage.lines.total += sites.lines.length;
    coverage.branches.total += sites.branches.length;
    if (f.fn.asteriskToken || f.fn.parameters.some((a) => a.name.getText() === "this")) {
      const why = f.fn.asteriskToken ? "generator" : "explicit-this";
      problem(f, why);
      skip(why);
      continue;
    }
    if (!f.fn.parameters.length) {
      // A no-argument initializer with no result gives these engines neither
      // an input to vary nor an observable return contract.
      const sig = p.checker.getSignatureFromDeclaration(f.fn);
      const type = sig && p.checker.getAwaitedType(p.checker.getReturnTypeOfSignature(sig));
      if (type && type.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never)) {
        skip("no-input-or-output");
        problem(f, "no-input-or-output");
        continue;
      }
    }
    const problems: Problem[] = [];
    const d = domain(f, p.checker, problems);
    for (const issue of problems) problem(f, issue.reason, issue.parameter);
    // Check both gates, even when we cannot currently synthesize an input.
    // The preflight follows the same declaration graph without transpiling it.
    const checked = build(f, true);
    const fallback = "reason" in checked ? checked.reason : undefined;
    if (fallback) problem(f, fallback);
    if (d.literalOnly) record(coverage.overlaps, fallback ?? "sliceable");
    if (
      fallback &&
      (!config.fullModules ||
        !f.public ||
        ["unstable-or-reflective", "clock", "unsupported-name"].includes(fallback))
    ) {
      skip(d.literalOnly ? "unsupported-domain" : fallback);
      continue;
    }
    const slice =
      "reason" in checked ? { mutable: true, async: false, files: [], source: "", hash: "" } : checked;
    const rank = Number(f.public) + 2 * Number(enabledMeta(f.name, d)) + 4 * Number(reducer(f.name, d));
    targets.push({
      named: f,
      loc: f.loc,
      domain: d,
      slice,
      rows: [],
      rank,
      public: f.public,
      examples: new Map(),
      fallback,
    });
  }
  // Mine real inputs before rejecting abstract signatures. Raw seeds and
  // independent assertions retain distinct provenance throughout selection.
  collectSeeds(p, targets, sources, config.cases);
  const usable = targets.filter((t) => {
    if (t.domain.literalOnly && !t.examples.size) {
      skip("unsupported-domain");
      return false;
    }
    if (t.examples.size) t.rank += 2;
    if ([...t.examples.values()].some((x) => x.expected !== undefined)) t.rank += 4;
    return true;
  });
  const compatible = Map.groupBy(usable, candidateGroup);
  for (const group of compatible.values())
    if (group.length > 1 && group.length <= 8) for (const t of group) t.rank += 3;
  usable.sort((a, b) => b.rank - a.rank || compareKey(digest(a.loc), digest(b.loc)));
  const selected: Target[] = [];
  let moduleBytes = 0;
  for (const t of usable) {
    if (t.fallback) {
      const mod = whole(t.named);
      if ("reason" in mod) {
        problem(t.named, mod.reason);
        skip(mod.reason);
        continue;
      }
      if (moduleBytes + mod.source.length > 32 * 1024 * 1024) {
        skip("module-budget");
        continue;
      }
      if (selected.length < config.maxFunctions) t.slice = mod;
    }
    if (selected.length < config.maxFunctions) {
      if (!t.fallback) {
        const code = build(t.named);
        if ("reason" in code) {
          problem(t.named, code.reason);
          skip(code.reason);
          continue;
        }
        t.slice = code;
      }
      t.rows = samples(t.domain, config.cases, config.seed);
      seedRows(t, config.cases);
      if (!t.rows.length) {
        skip("empty-domain");
        problem(t.named, "empty-domain");
        continue;
      }
      if (t.fallback) moduleBytes += t.slice.source.length;
      if (sources.info)
        for (const e of t.examples.values())
          if (e.origin === "test" || e.origin === "fixture") {
            sources.info.inputs++;
            if (e.expected !== undefined) sources.info.assertions++;
          }
      for (const row of t.rows)
        record(coverage.inputs, t.examples.get(JSON.stringify(row))?.origin ?? "generated");
      selected.push(t);
    } else skip("function-limit");
  }
  runtime.selected = selected.length;
  runtime.eligible = selected.length + (runtime.exclusions["function-limit"] ?? 0);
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
    if (cases.size < limit) cases.set(JSON.stringify(calls), { mode: "reduce", calls });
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
    if (d.literalOnly || d.overloads || d.rest || !d.params.length) continue;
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
    for (const group of Map.groupBy(targets, candidateGroup).values()) {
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
              if (row && rows.size < r.config.cases) rows.set(JSON.stringify(row), row);
            }
          include(target, "differential", singles([...rows.values()]), peer);
        }
    }
  }
  return out;
}
