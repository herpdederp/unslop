import { DAY, classes, risks, unique, type History } from "../core.js";
import type { Analysis } from "../analysis/diff.js";
import { modulePath } from "../analysis/syntax.js";
import type { Decision } from "./verdict.js";
import { catchDecision, progress } from "./graduation.js";
import type { State } from "./state.js";

export type Probe = {
  at: number;
  week?: number;
  task: string;
  module: string;
  history: History;
  session: string;
  policy: string;
  model: string;
  prompt: string;
  ms: number;
  tokens: number;
  passed: boolean;
  copied: "none" | "exact" | "variant";
};
export type Rework = {
  change: string;
  at: number;
  kind: "fix" | "revert" | "planned-trim";
  minutes: number;
};
export type Measured = {
  change: string;
  execution: string;
  analysis: Analysis;
  decision?: Decision;
  ci: number;
  at?: number;
};
export type Outcomes = {
  assessed: { change: string; clean: boolean }[];
  corrections: { execution: string; change: string; rule: string }[];
  confirmed: { report: string; confirmed: string[] }[];
  advisors: { step: string; ref: string; model: string; prompt: string; tokens: number }[];
  seeded: {
    context: { history: History; model: string; prompt: string };
    policy: string;
    results: { kind: string; passed: boolean }[];
  }[];
  shadow: { kind: string; pass: boolean; invalid: string[]; unsafe: string[] }[];
};
export function percentile(sample: number[], fraction: number) {
  if (!sample.length) return null;
  return [...sample].sort((a, b) => a - b)[
    Math.min(sample.length - 1, Math.max(0, Math.ceil(fraction * sample.length) - 1))
  ]!;
}
function ratio(x: number, n: number) {
  return { count: x, total: n, share: n ? x / n : null };
}
function group<T>(values: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of values) {
    const name = key(item);
    const group = groups.get(name) ?? [];
    group.push(item);
    groups.set(name, group);
  }
  return groups;
}
const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);
export function probeTrend(current: Probe, previous: Probe[]) {
  const last = previous.filter(
    (p) =>
      current.week !== undefined &&
      p.week === current.week - 1 &&
      p.module === current.module &&
      p.task === current.task &&
      p.model === current.model &&
      p.prompt === current.prompt &&
      p.history === current.history,
  );
  if (!last.length) return [];
  const average = (key: "tokens" | "ms") => sum(last.map((p) => p[key])) / last.length;
  return (["tokens", "ms"] as const)
    .filter((k) => current[k] > average(k))
    .map((key) => ({ key, now: current[key], prior: average(key) }));
}
export function report(
  s: State,
  now: number,
  runs: Measured[] = [],
  probes: Probe[] = [],
  rework: Rework[] = [],
  from = 0,
  events?: Outcomes,
) {
  const changes = Object.values(s.changes).filter((c) => c.created <= now && c.created >= from);
  const shipped = changes.filter((c) => c.released !== undefined && c.released <= now);
  const mature = shipped.filter((c) => c.released! + 30 * DAY <= now);
  const reviews = changes.filter(
    (c) =>
      c.frozen.some((f) => f.proposed === "would-merge" && f.review) ||
      c.defects.some((d) => d.kind === "intervention"),
  );
  const expenses = changes.flatMap((c) => c.costs.map((e) => ({ ...e, change: c.id })));
  const ownerIds = new Set(changes.map((c) => c.id));
  const products = runs.filter((r) => ownerIds.has(r.change));
  const last = [...group(products, (r) => r.change).values()].map(
    (all) =>
      all.find((run) => s.changes[run.change]?.merged?.execution === run.execution) ??
      all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).at(-1)!,
  );
  const specs = unique(shipped.map((c) => c.spec.id));
  const applicableRework = rework.filter(
    (r) =>
      r.kind !== "planned-trim" &&
      mature.some((c) => c.id === r.change && r.at >= c.released! && r.at < c.released! + 30 * DAY),
  );
  const human =
    sum(expenses.map((e) => e.human)) +
    sum(
      rework
        .filter((r) => r.at >= from && r.at <= now && ownerIds.has(r.change) && r.kind !== "planned-trim")
        .map((r) => r.minutes),
    );
  const mutation = products.flatMap((r) =>
    r.decision?.behavior.mutation ? [r.decision.behavior.mutation] : [],
  );
  const controls = s.controls.filter((c) => c.at >= from && c.at <= now);
  const clean = (events?.assessed ?? []).filter((v) => v.clean && ownerIds.has(v.change));
  const advisory = s.attempts
    .filter((a) => a.kind === "advisory")
    .map((a) => {
      const judged = a.members.filter(
        (m) => m.judgments?.length && m.judgments.every((j) => j.wrong !== undefined),
      );
      const wrong = judged.filter((m) => m.judgments?.some((j) => j.wrong));
      return {
        id: a.id,
        rule: a.rule,
        risk: a.risk,
        flagged: a.members.length,
        pending: a.members.length - judged.length,
        falseAlarms: ratio(wrong.length, judged.length),
      };
    });
  const reviewedIds = unique([
    ...reviews.map((r) => r.id),
    ...(events?.corrections ?? []).map((r) => r.change),
  ]).filter((id) => ownerIds.has(id));
  const corrections = events?.corrections.filter((r) => ownerIds.has(r.change)) ?? [];
  const tiers = classes.flatMap((tag) => {
    const members = changes.filter((c) => c.frozen.some((f) => f.classes.includes(tag)));
    if (!members.length && !s.tracks[tag]?.earned) return [];
    const reviewed = reviews.filter((c) => members.includes(c)),
      releases = shipped.filter((c) => members.includes(c));
    const caps = s.holds
      .filter((h) => h.class === tag)
      .map((h) => [Math.max(h.at, from), Math.min(h.clearance?.at ?? now, now)] as const);
    let covered = 0,
      last = from;
    for (const [start, end] of caps.sort((a, b) => a[0] - b[0])) {
      covered += Math.max(0, end - Math.max(last, start));
      last = Math.max(last, end);
    }
    return [
      {
        class: tag,
        earned: s.tracks[tag]?.earned,
        ceiling: risks[tag][1],
        changes: members.length,
        reviews: reviewed.length,
        released: releases.length,
        daysSuspended: covered / DAY,
        interventions: ratio(
          reviewed.filter((c) => c.defects.some((d) => d.kind === "intervention")).length,
          reviewed.length,
        ),
        escapes: ratio(
          releases.filter((c) =>
            c.defects.some((d) => ["escape", "bad-deletion", "shortcut"].includes(d.kind)),
          ).length,
          releases.length,
        ),
        lateReports: members.flatMap((c) =>
          c.defects.filter((d) => c.released !== undefined && d.at >= c.released + 14 * DAY),
        ),
      },
    ];
  });
  const operations = Object.fromEntries(
    [...group(expenses, (e) => [e.model, e.prompt, e.step].join("/"))].map(([k, items]) => [
      k,
      {
        tokens: sum(items.map((e) => e.tokens)),
        ciMinutes: sum(items.map((e) => e.minutes)),
        humanMinutes: sum(items.map((e) => e.human)),
        changes: unique(items.map((e) => e.change)).length,
        bounced: unique(items.filter((e) => e.bounced).map((e) => e.change)).length,
      },
    ]),
  );
  const surface = Object.fromEntries(
    [
      ...group(
        last.flatMap((run) =>
          Object.entries(run.analysis.surface.additions).flatMap(([kind, names]) =>
            names.map((item: string) => ({
              kind,
              item,
              module: modulePath(item.split("#")[0]!, s.policy.risk),
              shipped: shipped.some((c) => c.id === run.change),
            })),
          ),
        ),
        (v) => v.module,
      ),
    ].map(([name, items]) => [
      name,
      {
        proposed: items.length,
        shipped: items.filter((i) => i.shipped).length,
        byKind: Object.fromEntries(
          [...group(items, (i) => i.kind)].map(([kind, examples]) => [kind, examples.length]),
        ),
      },
    ]),
  );
  return {
    phase: s.phase,
    policy: s.approved,
    from,
    now,
    changes: changes.length,
    attemptedExecutions: products.length,
    shipped: shipped.length,
    specs: specs.length,
    abandoned: changes.filter((c) => c.abandoned).length,
    humanMinutes: human,
    humanPerShippedSpec: specs.length ? human / specs.length : null,
    p95LeadHours: percentile(
      shipped.map((c) => (c.released! - c.created) / 3600000),
      0.95,
    ),
    p95CI: percentile(
      products.map((r) => r.ci),
      0.95,
    ),
    ciMinutes: sum(products.map((r) => r.ci)),
    tokens: sum(expenses.map((e) => e.tokens)),
    bounced: ratio(
      changes.filter((c) => c.rounds > 0 || c.costs.some((e) => e.bounced)).length,
      changes.length,
    ),
    cleanInterruptions: ratio(
      clean.filter((item) => {
        const c = s.changes[item.change]!;
        return (
          c.rounds > 0 ||
          c.costs.some((e) => e.bounced) ||
          corrections.some((r) => r.change === c.id) ||
          products.some((run) => run.change === c.id && run.decision?.proposed === "blocked")
        );
      }).length,
      clean.length,
    ),
    gateCorrections: ratio(unique(corrections.map((r) => r.change)).length, reviewedIds.length),
    advisory,
    advisoryAgents: Object.fromEntries(
      [...group(events?.advisors ?? [], (e) => [e.model, e.prompt, e.step].join("/"))].map(
        ([step, items]) => [
          step,
          {
            reports: items.length,
            tokens: sum(items.map((i) => i.tokens)),
            confirmed: sum(
              items.map((i) => events?.confirmed.find((c) => c.report === i.ref)?.confirmed.length ?? 0),
            ),
          },
        ],
      ),
    ),
    burdenByModel: operations,
    surface,
    rework: ratio(unique(applicableRework.map((r) => r.change)).length, mature.length),
    immature30Day: shipped.length - mature.length,
    trimReverts: shipped.filter((c) => c.spec.standing && c.defects.some((d) => d.kind === "revert"))
      .length,
    badDeletions: changes.filter((c) => c.defects.some((d) => d.kind === "bad-deletion")).length,
    byClass: tiers,
    mutation: {
      runs: mutation.length,
      complete: mutation.filter((m) => m.complete).length,
      generated: sum(mutation.map((m) => m.generated)),
      executed: sum(mutation.map((m) => m.executions)),
      overrun: sum(mutation.map((m) => m.overrun)),
      unmeasured: sum(mutation.map((m) => m.attribution.filter((t) => t.outcome === "unmeasured").length)),
      counts: Object.fromEntries(
        ["killed", "survived", "timedOut", "uncovered", "invalid", "waived"].map((k) => [
          k,
          sum(mutation.map((m) => m.counts[k as keyof typeof m.counts])),
        ]),
      ),
    },
    evidence: Object.fromEntries(
      [
        ...group(
          products.flatMap((r) => r.decision?.edits ?? []),
          (e) => e.bucket,
        ),
      ].map(([k, edits]) => [k, edits.length]),
    ),
    exceptions: products.filter(
      (r) => r.decision?.solo.length || r.decision?.limits.includes("regression-exception"),
    ).length,
    attempts: s.attempts.map((a) => ({
      ...progress(s, a, now),
      key: a.key,
      registered: a.at,
      policy: a.policy,
      rule: a.size,
      reason: a.reason,
      decision: a.by,
      evidence: a.evidence,
      sample: a.sample,
    })),
    cohorts: s.cohorts.map((c) => ({
      reviewer: c.reviewer,
      scope: c.classes,
      ...catchDecision(s, c, now),
    })),
    oversight: {
      scheduled: s.obligations.filter((o) => o.created >= from && o.created <= now).length,
      assigned: controls.length,
      waiting: s.obligations.filter((o) => !o.assigned).length,
      forced: controls.filter((c) => c.forced).length,
      byKind: Object.fromEntries(
        [
          ...group(controls, (c) => s.obligations.find((o) => o.id === c.obligation)?.kind ?? "unknown"),
        ].map(([kind, items]) => [
          kind,
          {
            assigned: items.length,
            caught: items.filter((i) => i.outcome === "catch").length,
            missed: items.filter((i) => i.outcome === "miss").length,
            pending: items.filter((i) => !i.outcome).length,
            overdue: items.filter((i) => !i.outcome && i.due <= now).length,
          },
        ]),
      ),
      capped: controls.filter((c) =>
        s.obligations.some((o) => o.id === c.obligation && ["cap", "restoration"].includes(o.kind)),
      ).length,
      caught: controls.filter((c) => c.outcome === "catch").length,
      missed: controls.filter((c) => c.outcome === "miss").length,
      void: controls.filter((c) => c.outcome === "void").length,
      pending: controls.filter((c) => !c.outcome).length,
      overdue: controls.filter((c) => !c.outcome && c.due <= now).length,
      overdueAudits: s.audits.filter((a) => !a.completed && a.due <= now).length,
    },
    probes: Object.fromEntries(
      [
        ...group(
          probes.filter((p) => p.at >= from && p.at <= now),
          (p) => [p.module, p.task, p.history, p.model, p.prompt, p.policy].join("/"),
        ),
      ].map(([k, items]) => [
        k,
        {
          count: items.length,
          passed: ratio(items.filter((p) => p.passed).length, items.length),
          tokens: sum(items.map((p) => p.tokens)),
          time: sum(items.map((p) => p.ms)),
          copied: ratio(items.filter((p) => p.copied !== "none").length, items.length),
          exact: items.filter((p) => p.copied === "exact").length,
          variant: items.filter((p) => p.copied === "variant").length,
        },
      ]),
    ),
    seeds: (events?.seeded ?? []).map((r) => ({
      policy: r.policy,
      ...r.context,
      caught: r.results.filter((i) => i.kind !== "clean" && i.passed).length,
      missed: r.results.filter((i) => i.kind !== "clean" && !i.passed).length,
      cleanFailures: r.results.filter((i) => i.kind === "clean" && !i.passed).length,
    })),
    deletions: {
      landed: shipped.filter((c) => c.spec.standing).length,
      shadowRuns: events?.shadow.length ?? 0,
      invalid: events?.shadow.filter((r) => r.invalid.length).length ?? 0,
      unsafe: events?.shadow.filter((r) => r.unsafe.length).length ?? 0,
    },
    inspections: s.decoys,
    notices: s.notices.length,
  };
}
