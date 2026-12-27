import { checkEvidence, fileLines, growthLines, protectedEntry, type Report } from "../evidence/check.js";
import { cleanupSubject, effectiveProfile, type ProfileOptions } from "../evidence/profile.js";
import {
  productionAreas,
  productionImports,
  registrationHistory,
  type WeeklyReview,
  type ReviewScope,
} from "./review.js";
import { gitTests } from "../evidence/test-context.js";
import type { TestLookup } from "../analysis/test-support.js";
import { packageIndex } from "../evidence/package-index.js";
import { balance, packageArea, type FileEvidence } from "../analysis/counts.js";
import { isSource } from "../analysis/syntax.js";
import {
  allowanceStatus,
  measureBaseline,
  watchAllowances,
  type AllowanceWatch,
} from "../analysis/ratchet.js";
import { confidence, type AttributionMap } from "./attribution.js";
import { calibrate } from "./calibration.js";
import { ruleCollector } from "./rule-calibration.js";
import { compareFactories, workCategory, ruleset } from "./factories.js";
import { endpointFiles, history, iso, landings, type Window } from "./history.js";
import { trackOutcomes, type OutcomeOptions } from "./outcomes.js";
import type { AuditCache } from "./cache.js";
import { digest } from "../core.js";
import { changeSizes } from "./size.js";
import { flowCollector } from "./flow.js";
import { testClaim, checkTestClaim, summarizeClaims, type ClaimResult } from "./pr-claims.js";
import { lossCandidates, openLossGroups, type LossGroup } from "./grouping.js";

export type AuditFinding = Pick<
  Report["findings"][number],
  | "id"
  | "kind"
  | "severity"
  | "path"
  | "line"
  | "side"
  | "output"
  | "instruction"
  | "area"
  | "review"
  | "ratchet"
> & {
  status: "outstanding" | "resolved" | "event" | "unknown";
  resolvedBy?: string;
  currentPath?: string;
  registration?: "existing" | "new" | "ambiguous";
};
type Open = { signal: string; finding: AuditFinding };
type Baseline = {
  path: string;
  before?: string;
  growthBase?: number;
  allowances?: AllowanceWatch;
  beforeId: string | undefined;
  skipped?: boolean;
  parent: string | null;
  open: Open[];
};
const events = new Set(["file-moved", "test-moved", "test-moved-unverified", "test-renamed"]);

// When either comparison was skipped, the Git entry can still prove an exact
// restoration, including a return to an absent path after an addition.
function revisitProtected(baseline: Baseline, afterId: string | undefined, commit: string) {
  if (baseline.beforeId !== afterId) return;
  for (const { finding } of baseline.open) {
    finding.status = "resolved";
    finding.resolvedBy = commit;
  }
  baseline.open = [];
}

// Re-run the same evidence predicate against the introducing parent's file.
// Match occurrences as a multiset, and never infer a fix just from a later touch.
function revisit(
  baseline: Baseline,
  after: string | undefined,
  commit: string,
  protect: string[],
  unprotect: string[],
  reporters: string[],
  afterId: string | undefined,
  lookup: TestLookup,
  cache?: ReturnType<AuditCache>,
) {
  const counts = new Map<string, number>();
  let unmeasured = false;
  if (baseline.before !== after && baseline.open.length) {
    const changes = [{ path: baseline.path, before: baseline.before, after }];
    const compute = (lookup: TestLookup) =>
      checkEvidence(changes, [], false, protect, { unprotect, reporters, lookup }).findings.map(
        ({ signal, kind }) => ({ signal, kind }),
      );
    const signals = cache
      ? cache.revisit(baseline.path, baseline.beforeId, afterId, baseline.parent, lookup, compute)
      : compute(lookup);
    for (const { signal, kind } of signals) {
      if (kind === "protected") unmeasured = true;
      counts.set(signal, (counts.get(signal) ?? 0) + 1);
    }
  }
  baseline.open = baseline.open.filter(({ signal, finding }) => {
    if (finding.ratchet && unmeasured) {
      finding.status = "unknown";
      return false;
    }
    const count = counts.get(signal) ?? 0;
    if (count) {
      counts.set(signal, count - 1);
      return true;
    }
    finding.status = "resolved";
    finding.resolvedBy = commit;
    return false;
  });
}

function totals() {
  return { introduced: 0, outstanding: 0, resolved: 0, event: 0, unknown: 0 };
}
function summarize(
  commits: { paths: number; skipped: unknown[]; findings: AuditFinding[]; lossGroups?: LossGroup[] }[],
) {
  const all = totals(),
    blocking = totals(),
    info = totals();
  const kinds = new Map<string, ReturnType<typeof totals>>();
  const ratchets = { tightened: 0, loosened: 0, unchanged: 0, added: 0 };
  let blocked = 0,
    informationalOnly = 0,
    groupedDeletions = 0,
    groupedAssertions = 0,
    paths = 0,
    skipped = 0;
  for (const c of commits) {
    paths += c.paths;
    skipped += c.skipped.length;
    if (c.findings.some((f) => f.severity === "blocking")) blocked++;
    else if (c.findings.length) informationalOnly++;
    for (const group of c.lossGroups ?? []) {
      groupedDeletions++;
      groupedAssertions += group.assertions.length;
    }
    for (const f of c.findings) {
      if (f.ratchet) ratchets[f.ratchet.direction]++;
      const bucket = kinds.get(f.kind) ?? totals();
      kinds.set(f.kind, bucket);
      for (const t of [all, bucket, f.severity === "blocking" ? blocking : info]) {
        t.introduced++;
        t[f.status]++;
      }
    }
  }
  return {
    commits: commits.length,
    paths,
    skipped,
    blocked,
    informationalOnly,
    noFindings: commits.length - blocked - informationalOnly,
    all,
    blocking,
    ...(groupedDeletions && {
      grouping: {
        openItems: blocking.outstanding - groupedAssertions,
        groupedDeletions,
        groupedAssertions,
      },
    }),
    info,
    ratchets,
    byKind: Object.fromEntries([...kinds].sort(([a], [b]) => a.localeCompare(b))),
  };
}

type Boundary = Pick<FileEvidence, "path" | "area" | "before" | "after" | "incomplete">;
function endpoints(
  repo: string,
  rows: ReturnType<typeof history>["rows"],
  commits: { counts: Report["counts"]; skipped: { path: string }[] }[],
  tests: ReturnType<typeof gitTests>,
  baseRoots: ReadonlySet<string>,
  headRoots: ReadonlySet<string>,
) {
  const first = rows[0],
    last = rows.at(-1);
  const gaps = rows.some((row, i) => i > 0 && row.parent !== rows[i - 1]!.commit);
  const result: Boundary[] = [];
  const omitted = new Set<string>();
  let partial = false;
  if (first && last) {
    const files = endpointFiles(repo, first, last).filter((file) => isSource(file.path));
    const deleted = new Set(files.filter((f) => !f.after).map((f) => f.path));
    // The first and last inventories are reusable only on a continuous chain.
    // A path that was skipped at either end needs a fresh direct comparison.
    const cached = new Map<string, Boundary>();
    const partialTargets = new Set<string>();
    if (!gaps)
      for (const commit of commits) {
        for (const path of commit.counts.partialImportTargets ?? []) partialTargets.add(path);
        for (const path of commit.counts.unrecognizedTests ?? []) partialTargets.add(path);
        for (const file of commit.counts.files) {
          const prior = cached.get(file.path);
          cached.set(file.path, {
            path: file.path,
            before: prior?.before ?? file.before,
            after: file.after,
            incomplete: file.incomplete || !!prior?.incomplete,
          });
        }
        for (const { path } of commit.skipped) omitted.add(path);
      }
    const reread = [];
    for (const file of files) {
      if (gaps || omitted.has(file.path) || cached.get(file.path)?.incomplete)
        reread.push({ ...last, files: [file] });
      else {
        if (partialTargets.has(file.path)) partial = true;
        const pair = cached.get(file.path);
        if (pair) result.push(pair);
      }
    }
    omitted.clear();
    // A reconstructed range needs the same import evidence as a landing.
    // Use the original parent even when the live checkout has moved on.
    const lookup = tests(first.parent);
    for (const { changes, skipped } of landings(repo, reread)) {
      for (const { path } of skipped) omitted.add(path);
      const { counts } = checkEvidence(changes, [], false, [], { lookup });
      partial ||= counts.incomplete;
      for (const { path, before, after, incomplete } of counts.files)
        result.push({ path, before, after, incomplete });
    }
    for (const file of result) {
      const area = packageArea(file.path, deleted.has(file.path) ? baseRoots : headRoots);
      if (area !== packageArea(file.path)) file.area = area;
    }
  }
  return {
    base: first?.parent ?? null,
    head: last?.commit ?? null,
    gaps,
    skipped: [...omitted],
    ...balance(result, partial || omitted.size > 0),
  };
}

export type AuditProgress = (
  stage: "history" | "size" | "evidence" | "summary" | "outcomes" | "survival" | "flow" | "source",
  done: number,
  total: number,
  cached: number,
) => void;
export function audit(
  repo: string,
  head: string,
  window: Window,
  protect: string[] = [],
  factories?: { attribution: AttributionMap; split?: number; outcomes?: OutcomeOptions },
  options: ProfileOptions & {
    scope?: ReviewScope;
    unprotect?: string[];
    cache?: AuditCache;
    progress?: AuditProgress;
    flow?: boolean;
    survival?: boolean;
    flowDetails?: boolean;
  } = {},
) {
  options.progress?.("history", 0, 0, 0);
  const { profileDigest, unprotect, reporters, policyCleanup } = effectiveProfile(
    protect,
    options.unprotect,
    options,
  );
  const { tip, rows, shallowBoundary } = history(repo, head, window, factories?.attribution);
  const rules = ruleset(protect, unprotect, reporters);
  const namespace = digest([rules, profileDigest]);
  const flow = options.flow
    ? flowCollector(repo, {
        namespace,
        protect,
        unprotect,
        reporters,
        cache: options.cache,
        scope: options.scope,
        details: options.flowDetails,
        survival: options.survival,
        progress: options.progress,
      })
    : undefined;
  if (factories?.outcomes || flow) options.progress?.("size", 0, rows.length, 0);
  const sizes =
    factories?.outcomes || flow
      ? changeSizes(
          repo,
          rows.map((row) => row.commit),
          flow?.perFile,
        )
      : undefined;
  let cached = 0;
  options.progress?.("evidence", 0, rows.length, 0);
  const last = new Map<string, string>();
  for (const row of rows) {
    for (const { path } of row.files) last.set(path, row.commit);
  }
  // Only retain the original text for open signals on paths touched again.
  const pending = new Map<string, Baseline[]>();
  const analyzed = [];
  const calibration = ruleCollector();
  const followed = (path: string) => protectedEntry(path, protect, true, unprotect);
  const tests = options.cache?.tests(repo, namespace, rows) ?? gitTests(repo);
  const claims = new Map(factories?.attribution.testClaims);
  const feed = factories?.outcomes?.github;
  const results: ClaimResult[] = [];
  if (feed)
    for (const pr of feed.pullRequests) {
      const claim = testClaim(pr);
      if (!claim) continue;
      const merged = Date.parse(pr.mergedAt);
      if (merged > Date.parse(feed.through) || (feed.from && merged < Date.parse(feed.from)))
        claim.uncertain = "The merge is outside the snapshot window.";
      const previous = claims.get(pr.mergeCommit.oid);
      if (!previous?.uncertain) claims.set(pr.mergeCommit.oid, claim);
    }
  const start = packageIndex(repo, rows[0]?.parent ?? null, rows);
  let index = start;
  for (const { entries, changes, ...row } of landings(repo, rows, followed)) {
    const { commit } = row;
    const i: number = analyzed.length;
    const revision = rows[i]!;
    // Date filters can skip an intermediate parent. Reset at each gap.
    if (i && rows[i - 1]!.commit !== row.parent) index = packageIndex(repo, row.parent, rows.slice(i));
    const { areaOf, exists } = index.advance(revision.files);
    options.scope?.observe(commit, revision.files, areaOf);
    const findings: AuditFinding[] = [];
    const opened = new Map<string, Open[]>();
    const moves = new Map<string, string>();
    const lookup = tests(row.parent);
    const cache = options.cache?.(commit, namespace, [
      row.parent,
      row.subject,
      [...entries],
      row.skipped,
      changes.map((c) => areaOf(c.path)),
    ]);
    const compute = (lookup: TestLookup) =>
      checkEvidence(changes, [], false, protect, {
        lookup,
        areaOf,
        unprotect,
        reporters,
        subject: row.subject,
        skipped: row.skipped.length,
      });
    const result = cache?.check(lookup, compute);
    if (result?.cached) cached++;
    const checked = result?.checks ?? compute(lookup);
    for (const item of checked.findings) {
      const { id, kind, path, line, side, output, severity, instruction, signal, review, area } = item;
      if (kind === "file-moved") moves.set(output, path);
      // A renamed or relocated test has lost its original scope. Do not
      // mistake a change in identity for evidence that a check was restored.
      if (item.movedFrom) {
        const { path: from, scope } = item.movedFrom;
        for (const base of pending.get(from) ?? []) {
          base.open = base.open.filter(({ finding }) => {
            if (finding.output !== scope) return true;
            finding.status = "unknown";
            return false;
          });
        }
      }
      const finding: AuditFinding = {
        id,
        kind,
        path,
        line,
        side,
        output,
        review,
        area,
        severity,
        instruction,
        ...(item.ratchet && { ratchet: item.ratchet }),
        status: events.has(kind) || (item.ratchet && severity === "info") ? "event" : "outstanding",
      };
      findings.push(finding);
      if (finding.status === "outstanding" && last.get(path) !== commit) {
        const list = opened.get(path) ?? [];
        list.push({ finding, signal });
        opened.set(path, list);
      }
    }
    registrationHistory(changes, findings);
    const claim = claims.get(commit);
    if (claim) results.push(checkTestClaim(commit, claim, changes, checked.counts.incomplete, findings));
    // A protected pattern reads only the path, so it still applies to a change
    // whose content was skipped. Give both sides a stand-in that parses
    // anywhere and keep only that rule's answer. Any review note would
    // describe the stand-in, so leave it out. A link or submodule can replace
    // a whole directory, so it also answers for a pattern rooted at its path.
    const unread = row.skipped.map(({ path, reason }) => ({
      path,
      before: "{}",
      after: JSON.stringify({ skipped: commit }),
      directory: reason === "not-regular",
    }));
    const guarded = new Map<string, Open>();
    for (const item of checkEvidence(unread, [], false, protect, { unprotect, areaOf }).findings) {
      const { id, kind, path, line, side, output, area, severity, instruction, signal } = item;
      if (kind !== "protected") continue;
      const finding: AuditFinding = {
        id,
        kind,
        path,
        line,
        side,
        output,
        review: undefined,
        area,
        severity,
        instruction,
        status: "outstanding",
      };
      findings.push(finding);
      guarded.set(path, { finding, signal });
    }
    for (const { path } of row.skipped) {
      // A package.json script finding also has kind "protected", but needs
      // readable content unless the path itself is covered.
      const open = guarded.get(path);
      const entry = entries.get(path)!;
      const kept: Baseline[] = [];
      for (const base of pending.get(path) ?? []) {
        base.open = base.open.filter(({ finding }) => {
          if (open && finding.kind === "protected") return true;
          finding.status = "unknown";
          return false;
        });
        revisitProtected(base, entry.after, commit);
        if (base.open.length) kept.push(base);
      }
      if (open)
        kept.push({ path, beforeId: entry.before, skipped: true, open: [open], parent: row.parent });
      if (kept.length && last.get(path) !== commit) pending.set(path, kept);
      else pending.delete(path);
    }
    const transfers = new Map<string, Baseline[]>();
    for (const { path, before, after } of changes) {
      const entry = entries.get(path)!;
      const prior = pending.get(path) ?? [];
      const destination = moves.get(path);
      const latest =
        after !== undefined && prior.some((b) => b.allowances) ? measureBaseline(after, true) : undefined;
      let lines: number | undefined;
      for (const base of prior) {
        if (destination) {
          // Follow only unambiguous, identical source files. A protected
          // path has its own significance even if its contents move away.
          const portable = base.open.filter(({ finding }) => finding.kind !== "protected");
          base.open = base.open.filter(({ finding }) => finding.kind === "protected");
          for (const { finding } of portable) finding.currentPath = destination;
          if (portable.length && last.get(destination) !== commit) {
            const list = transfers.get(destination) ?? [];
            list.push({ ...base, open: portable });
            transfers.set(destination, list);
          }
        }
        if (base.skipped) revisitProtected(base, entry.after, commit);
        else if (base.allowances) {
          const status = allowanceStatus(base.allowances, latest);
          if (status !== "outstanding") {
            for (const { finding } of base.open) {
              finding.status = status;
              if (status === "resolved") finding.resolvedBy = commit;
            }
            base.open = [];
          }
        } else if (base.growthBase !== undefined) {
          // Each baseline can have a different introducing parent. The
          // current file only needs counting once, even after many edits.
          if (!growthLines(base.growthBase, (lines ??= fileLines(after)))) {
            for (const { finding } of base.open) {
              finding.status = "resolved";
              finding.resolvedBy = commit;
            }
            base.open = [];
          }
        } else
          revisit(
            base,
            after,
            commit,
            protect,
            unprotect,
            reporters,
            entry.after,
            tests(base.parent),
            cache,
          );
      }
      const keep = prior.filter((b) => b.open.length);
      const open = opened.get(path);
      if (open) {
        // Keep only the original raised bounds or line count when possible.
        // Mixed findings still use the full scan.
        const sole = open.length === 1 ? open[0]!.finding : undefined;
        const allowances =
          sole?.ratchet && before !== undefined && after !== undefined
            ? watchAllowances(before, after)
            : undefined;
        const baseline = allowances
          ? { allowances }
          : sole?.kind === "growth"
            ? { growthBase: fileLines(before) }
            : { before };
        keep.push({ path, ...baseline, parent: row.parent, beforeId: entry.before, open });
      }
      if (keep.length && last.get(path) !== commit) pending.set(path, keep);
      else pending.delete(path);
    }
    for (const [path, bases] of transfers) pending.set(path, [...(pending.get(path) ?? []), ...bases]);
    cache?.save();
    calibration.observe(
      commit,
      { counts: checked.counts, files: changes.map((c) => c.path) },
      row.skipped,
      findings,
    );
    const imports = productionImports(changes, findings, exists);
    flow?.observe(row, changes, findings, checked.counts, entries, areaOf, imports);
    const work = factories && !row.skipped.length && changes.length ? workCategory(changes) : undefined;
    const cleanup = factories?.attribution.policyCleanups?.has(commit)
      ? "label"
      : cleanupSubject(row.subject, policyCleanup.subjects)
        ? "subject"
        : undefined;
    analyzed.push({
      ...row,
      ...(sizes && { size: sizes.get(commit) }),
      productionAreas: productionAreas(changes, areaOf),
      ...(imports.length && { productionImports: imports }),
      ...(cleanup && { policyCleanup: cleanup }),
      ...(row.factory && { factoryConfidence: confidence(row.factory) }),
      counts: checked.counts,
      findings,
      candidates: lossCandidates(changes, findings),
      ...(work && { work, calibration: calibrate(changes, findings) }),
    });
    options.progress?.("evidence", analyzed.length, rows.length, cached);
  }
  options.progress?.("summary", analyzed.length, rows.length, cached);
  const commits = analyzed.map(({ candidates, ...commit }) => ({
    ...commit,
    ...openLossGroups(candidates),
  }));
  const summary = summarize(commits);
  const boundaries = endpoints(repo, rows, commits, tests, start.initial, index.current);
  if (flow) options.progress?.("flow", commits.length, rows.length, cached);
  const measured = flow?.finish(
    tip,
    rows,
    commits,
    factories?.split ?? window.from + Math.floor((window.to - window.from + 1) / 2),
  );
  if (factories?.outcomes) options.progress?.("outcomes", commits.length, rows.length, cached);
  return {
    version: 1,
    head: tip,
    profileDigest,
    ruleset: rules,
    ...(window.after && { after: window.after }),
    from: iso(window.from),
    to: iso(window.to),
    firstParent: true,
    ...(shallowBoundary && { shallowBoundary }),
    summary,
    ruleCalibration: calibration.results(),
    endpoints: boundaries,
    ...(measured && { flow: measured }),
    ...(results.length > 0 && { testClaims: summarizeClaims(results) }),
    ...(factories && {
      factories: compareFactories(
        commits,
        window,
        protect,
        factories.split,
        factories.attribution.markers,
        unprotect,
        reporters,
      ),
    }),
    ...(factories?.outcomes && {
      outcomes: trackOutcomes(repo, tip, window, commits, factories.outcomes, factories.split),
    }),
    commits,
  };
}
export type AuditReport = ReturnType<typeof audit> & { review?: WeeklyReview; hostname?: string };
