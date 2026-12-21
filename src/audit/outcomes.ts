import { z } from "zod";
import { gitSha, requireThat } from "../core.js";
import { adjustRates } from "./adjustment.js";
import { intervals } from "./coverage.js";
import { detectDrift } from "./drift.js";
import { metrics, signals } from "./factories.js";
import {
  discoverGitHub,
  type IssueTrail,
  parseGitHubOutcomes,
  type GitHubOutcomes,
} from "./github-outcomes.js";
import { auditInstant, commitTime, iso, type Window } from "./history.js";
import { gitOutcomeLinks, type OutcomeEvent } from "./outcome-links.js";
import { sameTestFixes } from "./same-test-fixes.js";
import { predict } from "./prediction.js";
import { githubSource } from "./github-host.js";
import { holdout, validationStates, type Validation } from "./holdout.js";
import { blockingGroup, compareWeakening } from "./weakening.js";
import { sizeBaseline, type ChangeSize } from "./size.js";
import type { Validation as CiValidation } from "./attribution.js";

const source = z
  .string()
  .min(1)
  .max(512)
  .refine((s) => !!s.trim() && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s));
const timestamp = z.iso.datetime({ offset: true });
const event = z.strictObject({
  commit: gitSha,
  at: timestamp,
  source,
  kind: z.enum(["fix", "incident", "revert", "rework", "regression", "ci-failure"]),
  confidence: z.enum(["confirmed", "probable", "possible", "dismissed"]),
});
const input = z.strictObject({
  through: timestamp,
  events: z.array(event),
  validation: z
    .array(
      z.strictObject({
        commit: gitSha,
        status: z.enum(validationStates),
        at: timestamp.optional(),
      }),
    )
    .optional(),
  // Only explicit negative assessments through the entire horizon can
  // provide known negatives. Silence in a feed is never enough.
  noDefect: z.array(z.strictObject({ commit: gitSha, through: timestamp, source })).default([]),
});
type Feed = z.infer<typeof input>;
export type OutcomeOptions = {
  days: number;
  git: boolean;
  feed?: Feed;
  github?: GitHubOutcomes;
  sameTestFixes?: boolean;
};
export function outcomeOptions(
  days: string | undefined,
  auto: boolean,
  raw?: unknown,
  github?: unknown,
  sameTests = false,
): OutcomeOptions {
  requireThat(!sameTests || auto, "same-test-fixes-requires-git-outcomes");
  requireThat(days === undefined || /^[1-9]\d{0,3}$/.test(days), "invalid-follow-up-days");
  const parsed = input.optional().safeParse(raw);
  const snapshot = github === undefined ? undefined : parseGitHubOutcomes(github);
  requireThat(parsed.success && (parsed.data || auto || snapshot), "invalid-outcome-feed");
  return {
    days: Number(days ?? 30),
    git: auto,
    feed: parsed.data,
    ...(snapshot && { github: snapshot }),
    ...(sameTests && { sameTestFixes: true }),
  };
}
type Landing = Parameters<typeof signals>[0] & {
  commit: string;
  paths?: number;
  counts?: { incomplete: boolean };
  size?: ChangeSize;
  validation?: CiValidation;
};

function preMergeValidation(ci?: CiValidation, outcome?: Validation): Validation {
  const check = ci === "missing" ? "not-run" : ci;
  if (!check || check === "unknown") return outcome ?? "unknown";
  requireThat(!outcome || outcome === "unknown" || outcome === check, "conflicting-pre-merge-validation");
  return check;
}

export const endpoints = [
  { id: "defect", label: "Confirmed defect" },
  { id: "reported", label: "Confirmed or probable defect" },
  { id: "regression", label: "Confirmed regression report" },
  { id: "fix", label: "Confirmed corrective fix" },
  { id: "incident", label: "Confirmed production incident" },
  { id: "ci-failure", label: "Confirmed post-merge CI failure" },
  { id: "revert", label: "Explicit rollback" },
  { id: "rework", label: "Confirmed corrective rework" },
] as const;
type Endpoint = (typeof endpoints)[number]["id"];
const metricNames = metrics.map((m) => m.id);
const ids = endpoints.map((e) => e.id);
const DAY = 86400000;

function evidence(events: OutcomeEvent[]) {
  const flags = new Set<Endpoint>();
  let first: string | undefined;
  for (const e of events) {
    if (e.confidence === "possible") continue;
    const defect = e.kind === "fix" || e.kind === "incident" || e.kind === "regression";
    if (defect) flags.add("reported");
    if (e.confidence !== "confirmed") continue;
    flags.add(e.kind);
    if (defect) {
      first ??= e.at;
      flags.add("defect");
    }
  }
  return { observed: [...flags], first };
}
type Sample = {
  time: number;
  size?: ChangeSize;
  paths?: number;
  validation: Validation;
  stratum: string;
  signals: string[];
  blocking: ReturnType<typeof blockingGroup>;
  observed: Endpoint[];
  known: boolean;
  delay?: number;
};
function summarize(rows: Sample[], window: Window, split: number, populations: number, days: number) {
  const counts = () => Object.fromEntries(ids.map((id) => [id, 0]));
  const totals = () => ({ total: 0, assessed: 0, counts: counts(), flagged: 0, flaggedCounts: counts() });
  const baseline = totals(),
    recent = totals();
  const timeline = intervals(window).map((t) => ({ ...t, ...totals() }));
  const delays: number[] = [];
  for (const r of rows) {
    const at = iso(r.time);
    const bin = timeline.find((t) => t.from <= at && t.to >= at);
    requireThat(bin, "landing-outside-window");
    if (r.delay !== undefined) delays.push(r.delay);
    for (const section of [r.time < split ? baseline : recent, bin]) {
      section.total++;
      if (r.known) section.assessed++;
      if (r.signals.includes("blocked")) {
        section.flagged++;
        for (const key of r.observed) section.flaggedCounts[key] = section.flaggedCounts[key]! + 1;
      }
      for (const key of r.observed) section.counts[key] = section.counts[key]! + 1;
    }
  }
  delays.sort((a, b) => a - b);
  const mid = Math.floor(delays.length / 2);
  const assessed = baseline.assessed + recent.assessed;
  const complete = rows.length > 0 && assessed === rows.length;
  const history = rows.map((r) => ({ time: r.time, stratum: r.stratum, signals: r.observed }));
  return {
    total: rows.length,
    assessed,
    complete,
    baseline,
    recent,
    timeline,
    medianDaysToDefect: delays.length
      ? (delays[mid]! + delays[Math.floor((delays.length - 1) / 2)]!) / 2
      : null,
    comparisons: Object.fromEntries(
      ids.map((id) => [
        id,
        predict(
          rows.map((r) => ({ signals: r.signals, stratum: r.stratum, positive: r.observed.includes(id) })),
          metricNames,
          id === "defect" && complete,
        ),
      ]),
    ),
    adjustment: adjustRates(history, ids, split),
    sizeBaseline: sizeBaseline(
      rows.map((row) => ({
        ...row,
        validation: row.validation === "not-run" ? ("missing" as const) : row.validation,
      })),
      metricNames,
      ids,
      split,
      days,
    ),
    weakening: compareWeakening(rows, ids),
    drift: detectDrift(history, ids, populations),
  };
}

export function trackOutcomes(
  repo: string,
  tip: string,
  window: Window,
  commits: Landing[],
  options: OutcomeOptions,
  split = window.from + Math.floor((window.to - window.from + 1) / 2),
) {
  const { feed, days, github } = options;
  requireThat(!options.sameTestFixes || options.git, "same-test-fixes-requires-git-outcomes");
  const tipTime = options.git ? commitTime(repo, tip) : Infinity;
  const cutoff = Math.min(
    tipTime,
    feed ? auditInstant(feed.through, true) : Infinity,
    github ? auditInstant(github.through, true) : Infinity,
  );
  requireThat(Number.isSafeInteger(cutoff) && cutoff >= window.from, "invalid-outcome-cutoff");
  const through = iso(cutoff);
  const horizon = days * DAY;
  const targets = new Map(commits.map((c) => [c.commit, c]));
  requireThat(targets.size === commits.length, "duplicate-outcome-target");
  const validation = new Map<string, Validation>();
  for (const v of feed?.validation ?? []) {
    const target = targets.get(v.commit);
    requireThat(
      !validation.has(v.commit) && (!target || !v.at || Date.parse(v.at) <= Date.parse(target.committedAt)),
      "invalid-pre-merge-validation",
    );
    validation.set(v.commit, v.status);
  }
  const discovered = options.git
    ? gitOutcomeLinks(
        repo,
        tip,
        window.from,
        cutoff,
        commits.map((c) => ({ commit: c.commit, pr: c.factory?.pr })),
      )
    : [];
  // A merged PR and its landing are two names for the same later change.
  // Normalize only the key, so either name can dismiss a candidate.
  const aliases = new Map(
    github?.pullRequests.map((p) => [githubSource(github, p.number), "git:" + p.mergeCommit.oid]),
  );
  const key = (e: Pick<OutcomeEvent, "commit" | "kind" | "source">) =>
    JSON.stringify([e.commit, e.kind, aliases.get(e.source) ?? e.source]);
  let trails: IssueTrail[] = [];
  const links = new Map(discovered.map((e) => [key(e), e]));
  if (github) {
    const cohort = commits.map((c) => ({
      commit: c.commit,
      committedAt: c.committedAt,
      pr: c.factory?.pr,
    }));
    const found = discoverGitHub(repo, tip, window.from, cutoff, cohort, github, horizon);
    trails = found.trails;
    for (const event of found.events) {
      const prior = links.get(key(event));
      if (!prior || (prior.confidence === "possible" && event.confidence === "probable"))
        links.set(key(event), event);
    }
  }
  const supplied = new Set<string>();
  const excluded = { unmatched: 0, outside: 0, dismissed: 0, pending: 0, partial: 0, empty: 0 };
  for (const e of feed?.events ?? []) {
    const k = key(e);
    requireThat(!supplied.has(k), "duplicate-outcome-event");
    supplied.add(k);
    if (e.confidence === "dismissed") {
      links.delete(k);
      excluded.dismissed++;
      continue;
    }
    links.set(k, { ...e, at: new Date(e.at).toISOString(), confidence: e.confidence });
  }
  const byCommit = new Map<string, OutcomeEvent[]>();
  for (const e of links.values()) {
    const c = targets.get(e.commit);
    if (!c) {
      excluded.unmatched++;
      continue;
    }
    const lag = Date.parse(e.at) - Date.parse(c.committedAt);
    requireThat(lag > 0, "outcome-before-landing");
    if (lag > horizon || Date.parse(e.at) > cutoff * 1000) {
      excluded.outside++;
      continue;
    }
    const entries = byCommit.get(e.commit) ?? [];
    entries.push(e);
    byCommit.set(e.commit, entries);
  }
  const negative = new Map<string, Feed["noDefect"][number]>();
  for (const n of feed?.noDefect ?? []) {
    requireThat(
      !negative.has(n.commit) && Date.parse(n.through) <= Date.parse(feed!.through),
      "invalid-negative-assessment",
    );
    negative.set(n.commit, n);
  }
  const all: Sample[] = [];
  const groups = new Map<string, { scope: string; rows: Sample[] }>();
  const records = commits.map((c) => {
    const time = Date.parse(c.committedAt);
    const due = time + horizon;
    const preMerge = preMergeValidation(c.validation, validation.get(c.commit));
    const status =
      c.skipped.length || c.counts?.incomplete
        ? "partial"
        : !c.work
          ? "empty"
          : due > cutoff * 1000
            ? "pending"
            : "mature";
    const linked = (byCommit.get(c.commit) ?? []).sort((a, b) => a.at.localeCompare(b.at));
    const { observed, first } = evidence(linked);
    const assessment = negative.get(c.commit);
    const noDefect =
      assessment && Date.parse(assessment.through) >= due && due <= cutoff * 1000 ? assessment : undefined;
    requireThat(!noDefect || !first, "conflicting-outcome-assessment");
    const delay = first ? (Date.parse(first) - time) / DAY : undefined;
    if (status !== "mature") excluded[status]++;
    else {
      const a = c.factory;
      const row = {
        time: time / 1000,
        size: c.size,
        paths: c.paths,
        validation: preMerge,
        signals: signals(c),
        blocking: blockingGroup(c.findings),
        observed,
        known: !!first || !!noDefect,
        delay,
        stratum: JSON.stringify([a?.id ?? null, a?.source ?? null, a?.task ?? null, c.work, preMerge]),
      };
      all.push(row);
      if (a?.id) {
        const group = groups.get(a.id) ?? { scope: a.scope ?? "factory", rows: [] };
        group.rows.push(row);
        groups.set(a.id, group);
      }
    }
    return {
      commit: c.commit,
      status,
      ...(c.size && { size: c.size }),
      validation: preMerge,
      observed,
      events: linked,
      noDefect,
      daysToDefect: delay,
    };
  });
  const mature = new Set(records.filter((r) => r.status === "mature").map((r) => r.commit));
  const reviewed = new Set(
    feed?.events.map((e) => JSON.stringify([e.commit, aliases.get(e.source) ?? e.source])),
  );
  // A direct reference or a human review (including dismissal) takes
  // priority over a test edit at the same target and source.
  let sameTests;
  if (options.sameTestFixes) {
    const known = new Set(reviewed);
    for (const e of links.values())
      known.add(JSON.stringify([e.commit, aliases.get(e.source) ?? e.source]));
    const seconds = days * 86400;
    const until = Math.min(cutoff, window.to + seconds);
    sameTests = sameTestFixes(repo, tip, window.from, until, seconds, mature).filter(
      (pair) => !known.has(JSON.stringify([pair.commit, pair.source])),
    );
  }
  const populations = groups.size + 1;
  return {
    through,
    days,
    split: iso(split),
    git: options.git,
    external: !!feed,
    ...(sameTests && { sameTestFixes: sameTests }),
    ...(github && {
      github: {
        repository: github.repository,
        ...(github.hostname && { hostname: github.hostname }),
        branch: github.branch,
        from: github.from,
        through: github.through,
        issueTrails: trails.filter(
          (t) =>
            mature.has(t.commit) &&
            [t.issue, t.closingPR].every((n) => {
              const source = githubSource(github, n);
              return !reviewed.has(JSON.stringify([t.commit, aliases.get(source) ?? source]));
            }),
        ),
      },
    }),
    excluded,
    records,
    endpoints,
    metrics,
    overall: summarize(all, window, split, populations, days),
    holdout: holdout(all, split, days * 86400, ids, metricNames),
    groups: [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, g]) => ({ id, scope: g.scope, ...summarize(g.rows, window, split, populations, days) })),
  };
}
export type OutcomeReport = ReturnType<typeof trackOutcomes>;
