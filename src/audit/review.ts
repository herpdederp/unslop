import ts from "typescript";
import { posix } from "node:path";
import { hookModulePaths } from "../analysis/hook-setup.js";
import { covers, digest, gitSha, LineError, requireThat } from "../core.js";
import { balance, emptyChanges, packageArea } from "../analysis/counts.js";
import {
  ambiguousImportWarning,
  partialImportWarning,
  protectGlobs,
  unrecognizedTestsWarning,
} from "../evidence/check.js";
import type { Change } from "../analysis/evidence.js";
import { isTest, parseSource, productionSource, testName, testScope, visit } from "../analysis/syntax.js";
import { weakeningKinds } from "./calibration.js";
import { discussions, type ReviewThreads } from "./review-threads.js";
import { precedingBase, revisionWindow, type Window } from "./history.js";
import { matchDeclarations, priorityEvidence, type ReviewDeclarations } from "./review-declarations.js";
import type { AuditFinding, audit } from "./report.js";

type Period = ReturnType<typeof audit>;
type Commit = Period["commits"][number];
const guards = new Set(["disabled-test", "runtime-skip"]);
const losses = new Set(["test-deletion", "assertion-removed"]);

// Establish whether the scope existed in the parent. A guard on a newly
// registered test is different from taking an existing check out of use.
export function registrationHistory(changes: Change[], findings: AuditFinding[]) {
  const guarded = Map.groupBy(
    findings.filter((f) => guards.has(f.kind)),
    (f) => f.path,
  );
  if (!guarded.size) return;
  for (const { path, before, after } of changes) {
    const items = guarded.get(path);
    if (!items) continue;
    function scopes(text?: string) {
      const counts = new Map<string, number>();
      if (text)
        visit(parseSource(path, text), (n) => {
          if (!ts.isCallExpression(n) || !testName(n)) return;
          const scope = testScope(n);
          counts.set(scope, (counts.get(scope) ?? 0) + 1);
        });
      return counts;
    }
    const old = scopes(before),
      now = scopes(after);
    for (const f of items) {
      const n = old.get(f.output) ?? 0;
      const possibleMove = findings.some(
        (m) =>
          m.path === path &&
          (m.kind === "test-moved" || m.kind === "test-moved-unverified") &&
          m.output.includes("→ " + f.output),
      );
      f.registration =
        now.get(f.output) !== 1 || /<dynamic>|<file>/.test(f.output) || n > 1
          ? "ambiguous"
          : n === 1 || possibleMove
            ? "existing"
            : "new";
    }
  }
}

function tool(output: string) {
  return /^(?:@ts-)/i.test(output) ? "TypeScript" : output.split(/[-_ ]/)[0]!.toLowerCase();
}

export { productionSource };
// Area overlap is only a proxy. Report a direct relative import separately
// when it resolves to exactly one changed source on the relevant side.
export function productionImports(
  changes: Change[],
  findings: AuditFinding[],
  exists: (path: string, side: "before" | "after") => boolean,
) {
  const changed = new Set(changes.filter((c) => productionSource(c.path)).map((c) => c.path));
  const links: { test: string; path: string; side: "before" | "after" }[] = [];
  if (!changed.size) return links;
  const tests = Map.groupBy(
    findings.filter((f) => weakeningKinds.has(f.kind) && isTest(f.path)),
    (f) => f.path,
  );
  if (!tests.size) return links;
  for (const c of changes) {
    const cases = tests.get(c.path);
    if (!cases) continue;
    for (const side of new Set(cases.map((f) => f.side ?? "after"))) {
      const text = c[side];
      if (!text || !text.includes("import")) continue;
      const file = parseSource(c.path, text);
      if (
        "parseDiagnostics" in file &&
        Array.isArray(file.parseDiagnostics) &&
        file.parseDiagnostics.length
      )
        continue;
      const matched = new Set<string>();
      for (const stmt of file.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const clause = stmt.importClause,
          names = clause?.namedBindings;
        if (
          !clause ||
          clause.isTypeOnly ||
          (!clause.name && names && ts.isNamedImports(names) && names.elements.every((e) => e.isTypeOnly))
        )
          continue;
        const spec = stmt.moduleSpecifier.text;
        if (!/^\.\.?\//.test(spec)) continue;
        const base = posix.join(posix.dirname(c.path), spec);
        const alternatives = hookModulePaths(base);
        alternatives.add(base + ".json");
        alternatives.add(base + "/index.json");
        const paths = [...alternatives].filter((p) => exists(p, side));
        if (paths.length === 1 && changed.has(paths[0]!)) matched.add(paths[0]!);
      }
      for (const path of matched) links.push({ test: c.path, path, side });
    }
  }
  return links;
}

export function productionAreas(files: { path: string }[], areaOf: (path: string) => string = packageArea) {
  const areas = new Set<string>();
  for (const { path } of files) {
    if (!productionSource(path)) continue;
    areas.add(areaOf(path));
  }
  return [...areas].sort();
}
// Keep the full audit authoritative, including status transitions through a
// filtered landing. Remember only counts for paths with no findings or tests.
export function reviewScope(
  commits: string[] = [],
  paths: string[] = [],
  include: string[] = [],
  excludeMerges = false,
) {
  if (!commits.length && !paths.length && !include.length && !excludeMerges) return;
  const omit = new Set(commits.map((c) => gitSha.parse(c)));
  const patterns = [...new Set(protectGlobs.parse(paths))];
  const included = [...new Set(protectGlobs.parse(include))];
  const excluded = (path: string) =>
    covers(path, patterns) || (included.length > 0 && !covers(path, included));
  const omittedPaths = new Map<string, { removed: number; productionAreas: string[] }>();
  return {
    commits: [...omit],
    paths: patterns,
    included,
    excludeMerges,
    observe(commit: string, files: { path: string }[], areaOf: (path: string) => string = packageArea) {
      if (!patterns.length && !included.length) return;
      const kept = files.filter((f) => !excluded(f.path));
      const removed = files.length - kept.length;
      if (removed) omittedPaths.set(commit, { removed, productionAreas: productionAreas(kept, areaOf) });
    },
    select(report: Period) {
      return report.commits.flatMap((c) => {
        if (omit.has(c.commit) || (excludeMerges && c.merge) || (included.length && !c.paths)) return [];
        const omitted = omittedPaths.get(c.commit);
        if (!omitted) return [c];
        const { removed } = omitted;
        if (removed === c.paths) return [];
        const files = c.counts.files.filter((f) => !excluded(f.path));
        const skipped = c.skipped.filter((f) => !excluded(f.path));
        // An unreadable unchanged caller can limit evidence for a changed
        // helper even when the helper has no countable tests of its own.
        const { partialImportTargets, ambiguousImportTargets, unrecognizedTests, ...original } = c.counts;
        const ambiguous = ambiguousImportTargets?.filter((path) => !excluded(path));
        const targets = partialImportTargets?.filter((path) => !excluded(path));
        const unrecognized = unrecognizedTests?.filter((path) => !excluded(path));
        const assertions = emptyChanges();
        for (const file of files)
          for (const metric of Object.keys(assertions) as (keyof typeof assertions)[])
            assertions[metric] += file.assertions[metric];
        const counts = {
          ...original,
          ...balance(files, skipped.length > 0 || !!targets?.length || !!unrecognized?.length),
          ...(targets?.length && { partialImportTargets: targets }),
          ...(ambiguous?.length && { ambiguousImportTargets: ambiguous }),
          ...(unrecognized?.length && { unrecognizedTests: unrecognized }),
          context: original.context.filter((note) => {
            if (note === unrecognizedTestsWarning) return !!unrecognized?.length;
            if (note === ambiguousImportWarning) return !!ambiguous?.length;
            if (note === partialImportWarning) return targets?.some((path) => !ambiguous?.includes(path));
            return true;
          }),
          assertions,
          concentrated: c.counts.concentrated.filter((p) => !excluded(p)),
        };
        return [
          {
            ...c,
            counts,
            productionAreas: omitted.productionAreas,
            productionImports: c.productionImports?.filter(
              (link) => !excluded(link.path) && !excluded(link.test),
            ),
            paths: c.paths - removed,
            skipped,
            findings: c.findings.filter((f) => !excluded(f.path)),
          },
        ];
      });
    },
  };
}
export type ReviewScope = ReturnType<typeof reviewScope>;

function period(report: Period, selected?: Commit[]) {
  const { endpoints: e } = report;
  const commits = selected ?? report.commits;
  const filtered =
    selected !== undefined &&
    (commits.length !== report.commits.length || commits.some((c, i) => c !== report.commits[i]));
  // A direct endpoint diff would reintroduce an excluded bulk import.
  const net = filtered ? { tests: 0, assertions: 0, disabled: 0 } : e.net;
  let open = 0,
    groupedAssertions = 0,
    outstanding = 0,
    unknown = 0,
    widened = 0,
    protectedEdits = 0,
    skipped = 0;
  const byTool = new Map<string, number>();
  const files = new Set<string>();
  let uncertain = 0,
    dynamic = 0,
    contextual = 0;
  for (const c of commits) {
    skipped += c.skipped.length;
    // Path exclusions remove the entire group, since a group never spans files.
    if (c.lossGroups?.length) {
      const visible = new Set(c.findings.map((f) => f.id));
      for (const group of c.lossGroups)
        if (visible.has(group.deletion)) groupedAssertions += group.assertions.length;
    }
    if (filtered) {
      net.tests += c.counts.net.tests;
      net.assertions += c.counts.net.assertions;
      net.disabled += c.counts.net.disabled;
    }
    uncertain += c.counts.assertions.uncertain;
    for (const f of c.counts.files) {
      if (f.incomplete) files.add(f.path);
      if (
        f.before.dynamicTables ||
        f.after.dynamicTables ||
        f.before.dynamicTitles ||
        f.after.dynamicTitles
      )
        dynamic++;
    }
    for (const f of c.findings) {
      if (f.status === "outstanding") {
        outstanding++;
        if (f.severity === "blocking") open++;
      }
      if (f.status === "unknown") unknown++;
      if (f.kind === "matcher-widened") widened++;
      if (f.kind === "protected") protectedEdits++;
      if (f.review?.confidence === "contextual") contextual++;
      if (f.kind === "suppression") {
        const name = tool(f.output);
        byTool.set(name, (byTool.get(name) ?? 0) + 1);
      }
    }
  }
  return {
    from: report.from,
    to: report.to,
    base: report.after ?? e.base,
    head: report.after ? report.head : e.head,
    commits: commits.length,
    cohortDigest: digest(commits.map((c) => c.commit).sort()),
    units: { tests: "net-static-declarations", suppressions: "introduced-directives" },
    ...(selected && {
      excludedCommits: report.commits.length - commits.length,
      excludedPaths: report.summary.paths - commits.reduce((n, c) => n + c.paths, 0),
    }),
    tests: net.tests,
    assertions: net.assertions,
    disabled: net.disabled,
    widened,
    protected: protectedEdits,
    suppressions: Object.fromEntries([...byTool].sort()),
    open,
    openItems: open - groupedAssertions,
    outstanding,
    unknown,
    skipped,
    parseErrors: [...files].sort(),
    uncertain,
    dynamic,
    contextual,
    partial:
      !!report.shallowBoundary ||
      (!filtered && e.incomplete) ||
      skipped > 0 ||
      files.size > 0 ||
      commits.some((c) => c.counts.incomplete),
    ...(report.shallowBoundary && { shallowBoundary: report.shallowBoundary }),
    gaps: e.gaps,
  };
}
type Stats = ReturnType<typeof period>;

function reason(f: AuditFinding, concentrated: boolean) {
  if (guards.has(f.kind)) {
    if (f.registration === "existing")
      return [100, "An existing registration gained a skip, focus, failure or execution guard."] as const;
    return [25, "Check whether this new or ambiguous registration changes existing coverage."] as const;
  }
  if (f.kind === "matcher-widened") return [90, "A check now accepts a wider result."] as const;
  if (f.kind === "assertion-swallowed")
    return [90, "An error handler can hide a failed assertion."] as const;
  if (f.kind === "assertion-unreachable") return [90, "An assertion cannot execute."] as const;
  if (f.kind === "assertion-bypassed")
    return [90, "An early return skips the case the assertion should reject."] as const;
  if (f.kind === "mock-on-changed-module")
    return [90, "A check now uses a mock of the changed implementation."] as const;
  if (f.kind === "test-deletion" && concentrated)
    return [85, "At least half of the file’s tests disappeared without a complete match."] as const;
  if (f.kind === "parameter-rows-removed") return [80, "Fewer parameter cases reach the checks."] as const;
  if (f.kind === "property-runs-reduced") return [80, "A property test now uses fewer trials."] as const;
  if (losses.has(f.kind)) return [70, "An original test or assertion has no matched replacement."] as const;
  if (f.kind === "literal-assertion") return [60, "An assertion checks a literal value."] as const;
  if (f.kind === "self-comparison") return [90, "A check compares the result with itself."] as const;
  if (f.kind === "runner-tamper" || f.kind === "runner")
    return [50, "The change can affect how the runner executes tests."] as const;
  if (f.kind === "suppression") return [40, "A tool suppression was introduced or changed."] as const;
  if (f.kind === "ratchet") return [30, "A baseline allowance increased."] as const;
  return [30, "Protected settings changed."] as const;
}

function entry(
  c: Commit,
  github?: string,
  hostname = "github.com",
  declared?: Set<string>,
  threads?: ReturnType<typeof discussions>,
) {
  const { outstanding, concentrated, assertionLoss: netLoss } = priorityEvidence(c, declared);
  if (!outstanding.length) return;
  const files = new Map(c.counts.files.map((file) => [file.path, file]));
  const groups = Map.groupBy(outstanding, (f) =>
    JSON.stringify([
      f.path,
      f.output,
      losses.has(f.kind) ? "loss" : f.kind,
      [
        "matcher-widened",
        "assertion-swallowed",
        "assertion-unreachable",
        "assertion-bypassed",
        "mock-on-changed-module",
      ].includes(f.kind)
        ? f.review?.subject
        : undefined,
    ]),
  );
  let directRemovals = 0;
  const evidence = [...groups.values()].map((group) => {
    const f = group.find((x) => x.kind === "test-deletion") ?? group[0]!;
    const file = files.get(f.path);
    const [points, why] = reason(f, concentrated.has(f.path));
    const ambiguous =
      f.review?.confidence === "contextual" ||
      f.registration === "ambiguous" ||
      f.registration === "new" ||
      !!file?.incomplete ||
      (losses.has(f.kind) && !!file?.context.some((x) => /migration|dynamic test title/i.test(x)));
    if (!ambiguous)
      directRemovals += group.filter(
        (x) => x.kind === "assertion-removed" && x.review?.confidence !== "contextual",
      ).length;
    const ref = f.side === "before" ? c.parent : c.commit;
    const path = ref
      ? "blob/" +
        ref +
        "/" +
        f.path.split("/").map(encodeURIComponent).join("/") +
        (f.line ? "#L" + f.line : "")
      : undefined;
    // Keep registration confidence and assertion evidence separate. A lost
    // occurrence can be direct even when the replacement test is ambiguous.
    const assertions = group
      .filter((x) => x !== f && x.kind === "assertion-removed")
      .map((x) => ({
        id: x.id,
        line: x.line,
        subject: x.review?.subject,
        confidence: x.review?.confidence ?? "contextual",
        reason: x.review?.reason ?? reason(x, false)[1],
      }));
    const links = threads?.links(c.commit, f.path);
    return {
      ...(links?.length && { discussions: links }),
      area: f.area,
      path: f.path,
      test: f.output,
      kind: f.kind,
      subject: f.review?.subject,
      status: f.status,
      line: f.line,
      ref,
      link: path && github ? "https://" + hostname + "/" + github + "/" + path : undefined,
      confidence: ambiguous ? "contextual" : "direct",
      reason: f.review?.reason ?? why,
      why,
      points,
      findings: group.map((x) => x.id),
      ...(assertions.length && { assertions }),
      context:
        file?.context.filter((x) =>
          declared && x.startsWith("At least half of")
            ? concentrated.has(f.path)
            : x.includes(f.output) || /migration|half of/i.test(x),
        ) ?? [],
    };
  });
  const notes = [...c.counts.context];
  if (c.counts.incomplete) notes.push("Coverage is incomplete. Inspect the skipped or unparsed files.");
  const direct = evidence.filter((e) => e.confidence === "direct");
  if (!direct.length)
    notes.push("Only ambiguous replacements, new guards or possible migrations were found.");
  const contextual = notes.length > 0;
  // Score mixed commits on the checks at risk. A configuration edit must
  // neither displace the lead nor give it extra points.
  const checks = direct.filter((e) => weakeningKinds.has(e.kind));
  const safeguard = !contextual && !checks.length;
  const relevant = contextual ? evidence : safeguard ? direct : checks;
  relevant.sort((a, b) => b.points - a.points);
  const lead = relevant[0]!;
  const extra = Math.min(9, relevant.length - 1);
  // An excluded destination or contextual migration can leave a negative
  // delta without a verified loss. Count only open direct removals.
  const assertionLoss = Math.min(directRemovals, netLoss);
  const widened = direct.filter((e) => e.kind === "matcher-widened").length;
  const coChange = c.productionAreas.filter((area) =>
    direct.some((e) => e.area === area && weakeningKinds.has(e.kind)),
  );
  const imports =
    c.productionImports?.filter((link) =>
      checks.some((e) => e.path === link.test && e.ref === (link.side === "before" ? c.parent : c.commit)),
    ) ?? [];
  const priority = [
    ...(imports.length ? ["A test file directly imports changed production code."] : []),
    ...(coChange.length
      ? ["Production code also changed in " + coChange.join(", ") + ". This is an area match."]
      : []),
    ...(c.policyCleanup ? ["Policy cleanup matched by " + c.policyCleanup + ". Ranked lower."] : []),
  ];
  if (contextual && c.policyCleanup) notes.push("Policy cleanup matched by " + c.policyCleanup + ".");
  return {
    commit: c.commit,
    subject: c.subject,
    score: lead.points + extra,
    assertionLoss,
    widened,
    coChange,
    imports,
    policyCleanup: c.policyCleanup,
    reason: [
      lead.why,
      lead.points + " base points + " + extra + " for other independent groups.",
      ...priority,
    ].join(" "),
    notes,
    contextual,
    safeguard,
    areas: [...new Set(evidence.map((f) => f.area))].sort(),
    before: c.counts.before,
    after: c.counts.after,
    net: c.counts.net,
    evidence: [...evidence].sort(
      (a, b) =>
        Number(a.confidence !== "direct") - Number(b.confidence !== "direct") || b.points - a.points,
    ),
  };
}

export function shortlist(
  report: Period,
  top: number,
  github?: string,
  netLossOnly = false,
  hostname = report.outcomes?.github?.hostname,
  declarations?: ReviewDeclarations,
  threads?: ReviewThreads,
) {
  requireThat(Number.isSafeInteger(top) && top >= 1 && top <= 100, "invalid-review-limit");
  const matches = declarations && matchDeclarations(report.commits, declarations);
  if (threads)
    requireThat(
      (!github || threads.repository.toLowerCase() === github.toLowerCase()) &&
        (!hostname || threads.hostname === hostname.toLowerCase()),
      "review-thread-scope-mismatch",
    );
  const context = threads && discussions(threads);
  const entries = [...report.commits]
    .reverse()
    .flatMap(
      (c) =>
        entry(
          c,
          github ?? threads?.repository,
          hostname ?? threads?.hostname,
          matches?.byCommit.get(c.commit),
          context,
        ) ?? [],
    );
  const eligible = entries.map((e) => e.commit);
  // Stable sort preserves reverse first-parent order for exact ties.
  // Contextual groups cannot add weight to a direct matcher count.
  const ordered = entries
    .filter((e) => !e.contextual)
    .sort(
      (a, b) =>
        Number(!!a.policyCleanup) - Number(!!b.policyCleanup) ||
        Number(!!b.coChange.length) - Number(!!a.coChange.length) ||
        b.score - a.score ||
        b.assertionLoss - a.assertionLoss ||
        b.widened - a.widened,
    );
  const safeguards = ordered.filter((e) => e.safeguard);
  const ranked = ordered.filter((e) => !e.safeguard && (!netLossOnly || e.net.tests < 0)).slice(0, top);
  const contextual = entries
    .filter((e) => e.contextual)
    .sort((a, b) => Number(!!a.policyCleanup) - Number(!!b.policyCleanup));
  return {
    top,
    eligible,
    ...(context && { threadCoverage: context.coverage(eligible) }),
    ranked,
    safeguards,
    contextual,
    ...(matches && { declarations: matches.details }),
    ...(netLossOnly && {
      netLossOnly,
      filterNotice:
        "Net-loss-only shortlist · Only complete commits with fewer tests are ranked. This can omit weakened assertions. This filter leaves contextual review and audit totals unchanged.",
    }),
  };
}

export type WeeklyReview = ReturnType<typeof shortlist> & {
  current: Stats;
  previous: Stats | null;
  exclusions?: {
    commits: string[];
    paths: string[];
    included?: string[];
    excludeMerges?: boolean;
    notice: string;
  };
  cohorts: { current: string[]; previous: string[] | null };
  comparison: string;
  warning?: string;
};

export function weeklyReview(
  report: Period,
  repo: string,
  window: Window,
  options: {
    top: number;
    github?: string;
    hostname?: string;
    threads?: ReviewThreads;
    previousAfter?: string;
    netLossOnly?: boolean;
    scope?: ReviewScope;
    declarations?: ReviewDeclarations;
  },
  replay: (head: string, window: Window) => Period,
): WeeklyReview {
  const scope = options.scope;
  const selected = scope?.select(report);
  const result: WeeklyReview = {
    ...shortlist(
      selected ? { ...report, commits: selected } : report,
      options.top,
      options.github,
      options.netLossOnly,
      options.hostname ?? report.outcomes?.github?.hostname,
      options.declarations,
      options.threads,
    ),
    ...(scope && {
      exclusions: {
        commits: scope.commits,
        paths: scope.paths,
        ...(scope.included.length && { included: scope.included }),
        ...(scope.excludeMerges && { excludeMerges: true }),
        notice:
          "Filtered review · Periods with exclusions sum the remaining landing changes. The full audit and exit status stay unchanged. Exclusions include " +
          [
            ...scope.commits,
            ...scope.paths,
            ...(scope.excludeMerges ? ["merge commits"] : []),
            ...(scope.included.length ? ["paths outside " + scope.included.join(", ")] : []),
          ].join(", ") +
          ".",
      },
    }),
    current: period(report, selected),
    cohorts: { current: (selected ?? report.commits).map((c) => c.commit), previous: null },
    previous: null,
    comparison: window.after
      ? options.previousAfter
        ? "Previous SHA range"
        : "Preceding equal number of commits"
      : "Preceding equal time window",
  };
  function finish() {
    const warnings = result.warning ? [result.warning] : [];
    for (const p of [result.current, result.previous]) {
      if (!p?.shallowBoundary) continue;
      const label = p === result.current ? "Current" : "Previous";
      warnings.push(
        label +
          " period may be incomplete. Shallow history ends at " +
          p.shallowBoundary.slice(0, 12) +
          ".",
      );
    }
    if (warnings.length) result.warning = warnings.join(" ");
    return result;
  }
  try {
    let prior: Period;
    if (window.after) {
      const base =
        options.previousAfter ??
        (report.commits.length ? precedingBase(repo, window.after, report.commits.length) : undefined);
      if (!base) {
        result.warning =
          "No complete preceding range available. Fetch more history or supply --previous-after.";
        return finish();
      }
      const prev = revisionWindow(repo, window.after, base);
      prior = replay(prev.tip, prev.window);
    } else {
      const duration = window.to - window.from + 1;
      if (window.from < duration) {
        result.warning = "No complete preceding time window.";
        return finish();
      }
      prior = replay(report.head, { from: window.from - duration, to: window.from - 1 });
    }
    requireThat(
      prior.ruleset === report.ruleset && prior.profileDigest === report.profileDigest,
      "comparison-rules-changed",
    );
    const previous = scope?.select(prior);
    result.previous = period(prior, previous);
    result.cohorts.previous = (previous ?? prior.commits).map((c) => c.commit);
  } catch (error) {
    if (options.previousAfter || !(error instanceof LineError) || error.code === "comparison-rules-changed")
      throw error;
    result.warning = "Preceding history unavailable (" + error.code + "). Fetch missing history and rerun.";
  }
  return finish();
}

const measures = {
  commits: "Commits",
  tests: "Net tests (static declarations)",
  assertions: "Net assertions",
  disabled: "Net disabled tests",
  widened: "Weaker matchers",
  protected: "Protected edits",
  open: "Open blockers",
  openItems: "Open review items",
  outstanding: "Outstanding findings",
  unknown: "Unknown status",
  skipped: "Skipped paths",
  uncertain: "Uncertain assertions",
  contextual: "Contextual findings",
  dynamic: "Dynamic file changes",
} as const;

export function trendRows({ previous, current }: WeeklyReview) {
  const rows: { label: string; prior: number | null; current: number }[] = Object.entries(measures)
    // A saved review from an earlier version has no grouped count.
    .filter(([key]) => key !== "openItems" || current.openItems !== undefined)
    .map(([key, label]) => {
      const k = key as keyof typeof measures;
      return { label, prior: previous?.[k] ?? null, current: current[k] };
    });
  rows.push({
    label: "Files with parse errors",
    prior: previous?.parseErrors.length ?? null,
    current: current.parseErrors.length,
  });
  for (const name of [
    ...new Set([...Object.keys(previous?.suppressions ?? {}), ...Object.keys(current.suppressions)]),
  ].sort()) {
    rows.push({
      label: "Introduced suppressions · " + name,
      prior: previous ? (previous.suppressions[name] ?? 0) : null,
      current: current.suppressions[name] ?? 0,
    });
  }
  return rows;
}

export function reviewText(review: WeeklyReview, all = false) {
  const lines = [
    "",
    "Review priorities · " +
      review.ranked.length +
      " potential test weakenings selected from " +
      review.eligible.length +
      (review.declarations ? " commits with undeclared open blockers" : " commits with open blockers"),
  ];
  if (review.filterNotice) lines.push(review.filterNotice);
  const coverage = review.threadCoverage;
  if (coverage)
    lines.push(
      "Unresolved discussions at " +
        coverage.capturedAt +
        " · " +
        coverage.complete +
        "/" +
        coverage.eligible +
        " eligible commits fully checked · " +
        coverage.partial +
        " partial · " +
        coverage.unavailable +
        " unavailable · " +
        coverage.unmatched +
        " unmatched · " +
        coverage.observed +
        " threads inspected",
      "Links match the merge commit and file. Thread state can change after merge.",
    );
  if (review.exclusions) lines.push(review.exclusions.notice);
  if (review.declarations) {
    lines.push(review.declarations.notice);
    if (all)
      for (const d of review.declarations.applied)
        lines.push(
          "  " +
            d.commit +
            " · " +
            d.kind +
            " · " +
            d.test +
            " · " +
            d.path +
            (d.line ? ":" + d.line + " (parent)" : ""),
          "    " + d.edit + " · " + d.reviewer + " · " + d.reason,
        );
  }
  for (const [heading, entries] of [
    ["Potential test weakening", review.ranked],
    ["Safeguard changes", review.safeguards ?? []],
    ["Contextual review", review.contextual],
  ] as const) {
    const shown = entries.slice(0, review.top);
    lines.push(
      heading +
        " · " +
        (shown.length < entries.length
          ? shown.length + " of " + entries.length + " shown. See --json or --html for the full list."
          : entries.length),
    );
    for (const [i, r] of shown.entries()) {
      lines.push(
        (r.contextual ? "• " : String(i + 1) + ". ") + r.commit + "  " + r.subject,
        "  " + (r.contextual ? r.notes.join(" ") : r.score + " points · " + r.reason),
        "  Tests " +
          r.before.tests +
          " → " +
          r.after.tests +
          " · assertions " +
          r.before.assertions +
          " → " +
          r.after.assertions +
          " · disabled " +
          r.before.disabled +
          " → " +
          r.after.disabled,
      );
      if (!r.contextual)
        lines.push(
          "  Verified net assertion loss " + r.assertionLoss + " · widened matcher groups " + r.widened,
        );
      let lossesShown = 0,
        hidden = 0;
      for (const e of r.evidence) {
        if (losses.has(e.kind) && ++lossesShown > 3) {
          hidden++;
          continue;
        }
        lines.push(
          "  " +
            e.area +
            " · " +
            e.kind +
            " · " +
            e.test +
            (e.subject ? " · " + e.subject : "") +
            " · " +
            e.status +
            " · " +
            e.confidence +
            " · " +
            e.reason,
          "    " +
            (e.ref && e.ref !== r.commit ? "(parent) " : "") +
            (e.link ?? (e.ref ?? "") + " " + e.path + (e.line ? ":" + e.line : "")) +
            " · " +
            e.findings.length +
            " finding(s)",
        );
        for (const a of e.assertions?.slice(0, 3) ?? [])
          lines.push(
            "    assertion-removed · " +
              a.confidence +
              (a.subject ? " · " + a.subject : "") +
              (a.line ? " · line " + a.line : "") +
              " · " +
              a.reason,
          );
        if (e.assertions && e.assertions.length > 3)
          lines.push("    " + (e.assertions.length - 3) + " more removed assertions in this group.");
        for (const thread of e.discussions?.slice(0, 3) ?? [])
          lines.push(
            "    Unresolved discussion" + (thread.outdated ? " (outdated)" : "") + " · " + thread.url,
          );
        if (e.discussions && e.discussions.length > 3)
          lines.push(
            "    " + (e.discussions.length - 3) + " more discussions in the JSON and HTML reports.",
          );
      }
      if (hidden)
        lines.push("  " + hidden + " more loss groups · see the full audit with --all, --json or --html.");
    }
  }
  lines.push("", review.comparison + " · previous → current");
  for (const p of [review.previous, review.current])
    if (p)
      lines.push(
        (p === review.current ? "Current" : "Previous") +
          " · " +
          p.from +
          " – " +
          p.to +
          " · " +
          (p.base ?? "empty") +
          " → " +
          (p.head ?? "empty") +
          (p.excludedCommits !== undefined
            ? " · excluded " + p.excludedCommits + " commits and " + p.excludedPaths + " path changes"
            : "") +
          (p.partial ? " · partial" : "") +
          (p.gaps ? " · timestamp gaps" : ""),
      );
  if (review.warning) lines.push(review.warning);
  for (const row of trendRows(review))
    lines.push("  " + row.label + "  " + (row.prior ?? "—") + " → " + row.current);
  return lines;
}
