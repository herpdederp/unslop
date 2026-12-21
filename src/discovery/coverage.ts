import type { Coverage, Recorder } from "./model.js";
import type { Execution } from "./execute.js";
import type { Target } from "./plans.js";

type Profile = Coverage["targets"][number];

// Only stable jobs count as execution. A throw, an unusable value and an
// ordinary return are three different outcomes, even with an identical trace.
export function measure(r: Recorder, targets: Target[]) {
  const c = r.runtime.coverage!;
  const map = new Map<Target, { stats: Profile; base: Set<number>; extra: Set<number> }>();
  for (const t of targets) {
    const sites = t.slice.probe;
    const stats: Profile = {
      subject: t.loc,
      mode: t.slice.module ? "module" : "slice",
      inputs: t.domain.literalOnly
        ? "literal"
        : !t.domain.params.length
          ? "nullary"
          : t.domain.partial
            ? "partial"
            : "typed",
      attempted: false,
      executed: false,
      completed: false,
      supported: false,
      measured: false,
      lines: sites?.lines.length ?? 0,
      executableLines: sites?.lines ?? [],
      branches: sites?.branches.length ?? 0,
      branchLines: sites?.branches ?? [],
      hitLines: [],
      hitBranches: [],
      cases: 0,
      guided: 0,
      retained: 0,
      extraLines: 0,
      extraBranches: 0,
    };
    c.targets.push(stats);
    c.modes[stats.mode] = (c.modes[stats.mode] ?? 0) + 1;
    c.modes[stats.inputs] = (c.modes[stats.inputs] ?? 0) + 1;
    c.lines.selected += stats.lines;
    c.branches.selected += stats.branches;
    map.set(t, { stats, base: new Set(), extra: new Set() });
  }
  function observe(t: Target, result: Execution, guided = false) {
    const { stats, base, extra } = map.get(t)!;
    stats.attempted = true;
    if ("failure" in result) return;
    stats.executed = true;
    stats.cases += result.results.length;
    for (const row of result.results) {
      for (const outcome of row) {
        if (outcome.kind !== "unsupported") stats.supported = true;
        if (outcome.kind === "return" || outcome.kind === "undefined") stats.completed = true;
      }
    }
    const sites = t.slice.probe;
    if (
      !sites ||
      !result.hits ||
      result.hits.some((h) =>
        h.some((id) => (id < 0 ? -id > sites.branches.length : !sites.lines.includes(id))),
      )
    ) {
      c.traceMisses++;
      return;
    }
    stats.measured = true;
    const hits = guided ? extra : base;
    const useful: number[] = [];
    for (const [i, row] of result.hits.entries()) {
      if (row.some((id) => !hits.has(id) && !base.has(id))) useful.push(i);
      for (const id of row) hits.add(id);
    }
    if (guided) stats.retained += useful.length;
    return useful;
  }
  function finish() {
    for (const { stats, base, extra } of map.values()) {
      for (const key of ["attempted", "executed", "supported", "completed"] as const)
        if (stats[key]) c[key]++;
      for (const id of new Set([...base, ...extra])) {
        if (id > 0) {
          stats.hitLines.push(id);
          if (!base.has(id)) stats.extraLines++;
        } else {
          stats.hitBranches.push(-id - 1);
          if (!base.has(id)) stats.extraBranches++;
        }
      }
      stats.hitLines.sort((a, b) => a - b);
      stats.hitBranches.sort((a, b) => a - b);
      c.lines.hit += stats.hitLines.length;
      c.branches.hit += stats.hitBranches.length;
      c.lines.gained += stats.extraLines;
      c.branches.gained += stats.extraBranches;
      if (stats.guided) c.guided.targets++;
      c.guided.tried += stats.guided;
      c.guided.retained += stats.retained;
    }
  }
  return { observe, finish, lookup: (t: Target) => map.get(t)! };
}
export type Meter = ReturnType<typeof measure>;
