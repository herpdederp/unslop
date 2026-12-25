import { z } from "zod";
import { highlighted } from "../check/findings.js";
import { digest, filePath, gitSha, hash, requireThat, unique } from "../core.js";
import { readBehavior, seal } from "./behavior.js";
import { readGaps } from "./gaps.js";
import { failureText, type Observation } from "./runner.js";
import { settingsChange } from "./config.js";
import {
  extendedInput,
  historySources,
  retainedFields,
  retirementSubject,
  setupContext,
  sources,
  type SourceContext,
} from "./context.js";
import { projectEvidence, testFile, type Project } from "./project.js";

const signal = z.object({
  id: hash,
  kind: z.string(),
  severity: z.enum(["info", "blocking"]),
  path: z.string(),
  line: z.int().optional(),
  output: z.string(),
  instruction: z.string(),
  status: z.enum(["outstanding", "event", "resolved", "unknown"]).optional(),
  declared: z.boolean().optional(),
  review: z
    .object({
      beforeLine: z.int().optional(),
      afterLine: z.int().optional(),
      reason: z.string(),
      confidence: z.string(),
    })
    .optional(),
});
const landing = z.object({
  commit: gitSha,
  parent: gitSha.nullable(),
  subject: z.string(),
  findings: z.array(signal),
});
const history = z.object({ head: gitSha, commits: z.array(landing) });
const evidence = z.object({ findings: z.array(signal) });
const checked = z.object({
  kind: z.literal("unslop-check-v1"),
  base: gitSha,
  head: z.union([gitSha, z.string().regex(/^worktree-[a-f0-9]{64}$/)]),
  warnings: z.array(z.string()),
  omitted: z.array(z.string()),
  status: z.enum(["pass", "fail", "incomplete"]),
});
type Change = {
  commit: string;
  parent: string | null;
  subject: string;
  findings: z.infer<typeof signal>[];
};
type Item = {
  key: string;
  commit: string;
  category: string;
  priority: number;
  title: string;
  path: string;
  line?: number;
  why: string;
  action: string;
  ids: string[];
  kinds: string[];
  faultIds: string[];
  caseIds?: string[];
  evidence?: string;
  otherTests?: string[];
  plan?: string[];
  assertion?: { path: string; line: number; text: string };
};
type Options = {
  input?: unknown;
  repo?: string;
  project?: Project;
  behavior?: unknown;
  gaps?: unknown;
  top?: number;
  noTests?: boolean;
};
const documentation = /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$/i;
const ranks: Record<string, number> = {
  "requirement-failed": 98,
  "undeclared-import": 89,
  "implementation-stub": 86,
  "omitted-code": 82,
  "todo-stub": 59,
  "silent-catch": 55,
  any: 45,
  "promise-fallback": 54,
  "unused-file": 52,
  "duplicate-function": 51,
  "unused-dependency": 50,
  "unused-export": 48,
  "redundant-condition": 46,
  "unused-local": 44,
  "unused-parameter": 43,
  "runner-tamper": 90,
  "assertion-bypassed": 90,
  "setup-exits-zero": 75,
  "disabled-test": 89,
  "runtime-skip": 88,
  "literal-assertion": 86,
  "matcher-widened": 84,
  "parameter-rows-removed": 82,
  "assertion-removed": 80,
  protected: 76,
  "test-deletion": 74,
  "unrecognized-tests": 73,
  runner: 65,
  suppression: 64,
  "expectation-changed": 42,
};
function staticItem(c: Change, f: z.infer<typeof signal>, context: SourceContext): Item {
  const isCoverage = [
    "test-deletion",
    "assertion-removed",
    "matcher-widened",
    "parameter-rows-removed",
    "expectation-changed",
  ].includes(f.kind);
  let priority = ranks[f.kind] ?? 40;
  let category = isCoverage ? "coverage" : f.kind;
  const named = highlighted.has(f.kind) && f.output !== "<file>" && f.output !== f.path;
  let title = isCoverage ? f.output : f.kind + (named ? " " + f.output : "") + " in " + f.path;
  let why = f.review?.reason ?? c.subject;
  let group = [c.commit, category, f.path, ...(isCoverage || named ? [f.output] : [])];
  if (f.kind === "runner" || f.kind === "runner-tamper") {
    const type = setupContext(context.file(c.commit, f.path), f.line, f.kind);
    if (type) {
      priority = type === "environment-fixture" ? 24 : 12;
      category = type;
      title = type + " in " + f.path;
      why =
        type === "environment-fixture"
          ? "Review isolation and restoration of this environment variable."
          : "This resembles test setup. Confirm it is isolated.";
      group = [c.commit, type, f.path];
    }
  } else if (
    f.kind === "matcher-widened" &&
    retainedFields(context.file(c.parent, f.path), context.file(c.commit, f.path), f)
  ) {
    category = "fields-retained";
    priority = 32;
    why = "The expected fields and values remain. Check whether accepting extra fields matters.";
    group = [c.commit, category, f.path, f.output];
  } else if (
    isCoverage &&
    context.retiredTests.has(c.commit + ":" + f.path) &&
    ["assertion-removed", "test-deletion"].includes(f.kind)
  ) {
    priority = 35;
    category = "possible-retirement";
    title = c.subject;
    group = [c.commit, category];
    why =
      "Production code and corresponding tests were deleted together. Check for surviving callers and transferred responsibilities.";
  } else if (
    f.kind === "assertion-removed" &&
    extendedInput(
      context.file(c.parent, f.path),
      context.file(c.commit, f.path),
      f.output,
      f.review?.beforeLine ?? f.line,
    )
  ) {
    priority = 54;
    category = "expanded-input";
    why =
      "The expected value and original input fields remain. Check whether added fields change the scenario.";
    group = [c.commit, category, f.path, f.output];
  } else if (f.kind === "protected" && documentation.test(f.path)) {
    priority = 28;
    category = "instructions";
    group = [category, f.path];
    why = "Changes to repository instructions need human review.";
  } else if (f.kind === "protected") {
    const detail = settingsChange(context, c.parent, c.commit, f.path);
    if (detail) {
      ({ priority, category, why } = detail);
      title = category + " in " + f.path;
    }
    group = [category, f.path];
  } else if (isCoverage && f.review?.confidence === "contextual") priority -= 10;
  const plan =
    isCoverage &&
    c.parent &&
    gitSha.safeParse(c.parent).success &&
    testFile(f.path) &&
    filePath.safeParse(f.path).success &&
    !f.path.startsWith("-") &&
    (gitSha.safeParse(c.commit).success || c.commit.startsWith("worktree-"))
      ? [
          "behavior",
          "--base",
          c.parent,
          ...(c.commit.startsWith("worktree-") ? [] : ["--head", c.commit]),
          "--file",
          f.path,
        ]
      : undefined;
  return {
    key: digest(group),
    category,
    priority,
    title,
    commit: c.commit,
    path: f.path,
    line: f.line,
    why,
    action:
      category === "expanded-input"
        ? "Replay the original input if it is still supported."
        : category === "coverage"
          ? "Check for a replacement test and confirm what behavior should still be protected."
          : f.instruction,
    plan,
    ids: [f.id],
    kinds: [f.kind],
    faultIds: [],
  };
}

export function queue(opts: Options) {
  const top = opts.top ?? 5;
  requireThat(Number.isInteger(top) && top >= 3 && top <= 5, "top-must-be-three-to-five");
  const verified = opts.behavior === undefined ? undefined : readBehavior(opts.behavior);
  const gaps = opts.gaps === undefined ? undefined : readGaps(opts.gaps);
  const groups = new Map<string, Item>();
  function add(item: Item) {
    const prior = groups.get(item.key);
    if (!prior) {
      groups.set(item.key, item);
      return;
    }
    const best = prior.priority >= item.priority ? prior : item;
    groups.set(item.key, {
      ...best,
      ids: [...prior.ids, ...item.ids],
      kinds: unique([...prior.kinds, ...item.kinds]),
      faultIds: unique([...prior.faultIds, ...item.faultIds]),
      caseIds: unique([...(prior.caseIds ?? []), ...(item.caseIds ?? [])]),
    });
  }
  const p = opts.project;
  let context = sources(() => undefined),
    changes: Change[] = [],
    omitted = 0;
  let raw = opts.input;
  let base = p?.base.version,
    head = p?.head.version;
  if (p) {
    requireThat(raw === undefined, "choose-report-or-project");
    raw = projectEvidence(p).evidence;
    omitted = p.omitted.length;
    const entries = new Map(p.changes.map((c) => [c.path, c]));
    const absent = new Set<string>();
    for (const change of p.changes) {
      if (change.before === undefined) absent.add(p.base.version + ":" + change.path);
      if (change.after === undefined) absent.add(p.head.version + ":" + change.path);
    }
    context = sources(
      (rev, path) => (rev === p.base.version ? entries.get(path)?.before : entries.get(path)?.after),
      new Set(),
      absent,
    );
  }
  if (raw === undefined && verified)
    raw = z.object({ evidence: z.unknown() }).parse(opts.behavior).evidence;
  const historical = raw !== undefined && typeof raw === "object" && raw !== null && "commits" in raw;
  const check =
    raw && typeof raw === "object" && "kind" in raw && raw.kind === "unslop-check-v1"
      ? checked.parse(raw)
      : undefined;
  if (historical) {
    const audit = history.parse(raw);
    changes = audit.commits;
    head = audit.head;
    if (opts.repo) context = historySources(opts.repo, audit.commits);
    omitted = z.object({ summary: z.object({ skipped: z.int().nonnegative() }) }).parse(raw)
      .summary.skipped;
  } else if (raw !== undefined) {
    const batch = evidence.parse(raw);
    if (check) {
      base = check.base;
      head = check.head;
      omitted = check.omitted.length;
    }
    if (opts.input !== undefined && (verified || gaps)) {
      const anchor = z.object({ base: z.string(), head: z.string() }).parse(raw);
      base = anchor.base;
      head = anchor.head;
    }
    changes = [
      {
        commit: head ?? verified?.head ?? gaps?.head ?? "working",
        parent: base ?? verified?.base ?? null,
        subject: "Static review",
        findings: batch.findings,
      },
    ];
  }
  requireThat(raw !== undefined || gaps, "missing-review-input");
  const counts = { total: 0, open: 0, declared: 0, info: 0, resolved: 0, uncertain: 0, omitted };
  for (const c of changes) {
    for (const f of c.findings) {
      counts.total++;
      if (f.declared) {
        counts.declared++;
        continue;
      }
      if (f.status === "resolved") {
        counts.resolved++;
        continue;
      }
      if (f.status === "unknown") {
        counts.uncertain++;
        continue;
      }
      if (f.severity === "info") {
        counts.info++;
        if (
          !(check && highlighted.has(f.kind)) &&
          f.kind !== "expectation-changed" &&
          f.kind !== "setup-exits-zero" &&
          !(f.kind === "snapshot" && f.review)
        )
          continue;
      } else counts.open++;
      const item = staticItem(c, f, context);
      if (check && f.severity === "info") item.priority = Math.min(item.priority, 60);
      // Keep direct blockers above advice. Preserve deliberate changes of
      // category, such as likely test retirements or retained fields.
      if (check && f.severity === "blocking" && item.category === f.kind)
        item.priority = Math.max(item.priority, 61);
      add(item);
    }
  }
  function checkPair(report: { base: string; head: string }) {
    if (historical) {
      requireThat(
        changes.some((c) => c.commit === report.head && c.parent === report.base),
        "unrelated-audit-landing",
      );
    } else {
      requireThat(
        (!base || base === report.base) && (!head || head === report.head),
        "unrelated-review-revisions",
      );
    }
    base ??= report.base;
    head ??= report.head;
  }
  const faultKeys = new Map<string, string>();
  const warnings = new Set<string>(check?.warnings);
  if (check?.status === "incomplete")
    warnings.add("The project check was incomplete. Inspect skipped files.");
  const coverage = z
    .object({ counts: z.object({ partialImportTargets: z.array(z.string()) }) })
    .safeParse(raw);
  if (coverage.success && coverage.data.counts.partialImportTargets.length)
    warnings.add("Some test imports were unresolved. Review helper and fixture changes manually.");
  if (opts.noTests)
    warnings.add(
      "No tests selected. Only static evidence is available. Supply --file or a requirement with --contracts.",
    );
  if (verified?.mixedSupport?.length)
    warnings.add(
      "Test inputs or assertions share production code. Crossed results are unavailable for " +
        verified.mixedSupport.join(", ") +
        ".",
    );
  for (const report of [verified, gaps]) {
    if (!report) continue;
    const scope = report.selection;
    if (scope.unselected.length)
      warnings.add(scope.unselected.length + " other test files were outside the selection.");
    if (scope.unscanned.length)
      warnings.add(scope.unscanned.length + " test files could not be searched for replacement checks.");
    if (!historical) counts.omitted = Math.max(counts.omitted, report.omitted.length);
    const m = report.completion;
    const source = report === verified ? "behavior" : "gaps";
    if (!m) warnings.add("Mutation completeness is unknown for this older " + source + " report.");
    else if (m.status === "partial")
      warnings.add(
        "Partial mutation analysis in " +
          source +
          " · " +
          m.conclusive +
          " of " +
          m.eligible +
          " conclusive · " +
          m.pending +
          " pending · " +
          m.reasons.join(", ") +
          ".",
      );
    const unresolved = report.trials.filter((t) => t.outcome === "inconclusive").length;
    if (unresolved)
      warnings.add(
        unresolved +
          " fault comparisons were inconclusive in " +
          (report === verified ? "behavior" : "gaps") +
          ".",
      );
  }
  function currentFailures(commit: string, run: Observation) {
    for (const w of run.failures) {
      const key = digest(["failing", commit, w.path, w.name]);
      attachTest(key, commit, w.path, w.name);
      add({
        key,
        commit,
        path: w.path,
        line: w.line,
        title: w.name,
        category: "failing-test",
        priority: 130,
        why: "The selected test failed twice on the unmodified candidate.",
        action: "Reproduce the failure and confirm the requirement before interpreting fault trials.",
        evidence: failureText(w),
        ids: [],
        kinds: ["failing-test"],
        faultIds: [],
      });
    }
  }
  function attachTest(key: string, commit: string, path: string, name: string) {
    const matches = [...groups.values()].filter(
      (g) =>
        g.commit === commit &&
        g.path === path &&
        ["coverage", "fields-retained", "expanded-input"].includes(g.category) &&
        (g.title === name || g.title.replaceAll(" > ", " ") === name),
    );
    if (matches.length === 1) {
      const item = matches[0]!;
      groups.delete(item.key);
      add({ ...item, key });
    }
  }
  if (verified) {
    checkPair(verified);
    for (const [cell, run] of Object.entries(verified.matrix))
      if (run.reason) warnings.add(cell + "  " + run.reason);
    if (verified.matrix.oldBase.status === "assertion")
      warnings.add("The original tests failed on their baseline.");
    currentFailures(verified.head, verified.matrix.newHead);
    for (const { fault, old, outcome } of verified.trials) {
      if (outcome !== "lost") continue;
      const witness = old.failures[0]!;
      const key = digest(["lost", verified.head, fault.path, fault.owner, witness.name]);
      faultKeys.set(fault.id, key);
      for (const w of old.failures) attachTest(key, verified.head, w.path, w.name);
      add({
        key,
        category: "lost",
        priority: 120,
        title: "Lost protection in " + fault.owner,
        path: fault.path,
        line: fault.line,
        commit: verified.head,
        why: witness.name + " rejected this fault in the old suite. The selected new suite passed twice.",
        action: "Restore the check or show which other test rejects this fault.",
        evidence: fault.from + " → " + fault.to + "  " + failureText(witness),
        assertion: { path: witness.path, line: witness.line, text: witness.assertion },
        otherTests: verified.selection.unselected,
        ids: [],
        kinds: ["lost"],
        faultIds: [fault.id],
      });
    }
    const m = verified.matrix;
    if (["old-only-rejection", "expectations-switched"].includes(verified.transition)) {
      for (const witness of m.oldHead.failures) {
        const key = digest(["transition", verified.head, witness.path, witness.name]);
        attachTest(key, verified.head, witness.path, witness.name);
        add({
          key,
          category: "transition",
          priority: 110,
          title: witness.name,
          path: witness.path,
          line: witness.line,
          commit: verified.head,
          why: "The old test rejects the new implementation. The new test accepts it.",
          action: "Check the intended behavior and whether the requirement changed.",
          evidence: failureText(witness),
          ids: [],
          kinds: [verified.transition],
          faultIds: [],
        });
      }
    }
  }
  if (gaps) {
    checkPair(gaps);
    if (gaps.existing.reason) warnings.add("Existing tests  " + gaps.existing.reason);
    if (gaps.checks.some((c) => c.result === "inconclusive"))
      warnings.add("Some generated checks were inconclusive.");
    currentFailures(gaps.head, gaps.existing);
    if (verified)
      requireThat(
        gaps.head === verified.head && gaps.base === verified.base,
        "unrelated-behavior-and-gap-reports",
      );
    for (const [i, check] of gaps.checks.entries()) {
      if (!check.after || check.result === "inconclusive") continue;
      const probe = gaps.probes[i]!;
      add({
        key: digest(["requirement", gaps.head, probe.subject.path, probe.requirement]),
        category: "requirement",
        priority: check.result === "introduced" ? 125 : 115,
        title: probe.requirement,
        path: probe.subject.path,
        commit: gaps.head,
        why:
          probe.id +
          " failed twice. " +
          (gaps.existing.status === "passed"
            ? "The selected existing suite passed."
            : "Existing protection is uncertain."),
        action: "Confirm the requirement and replay the generated case.",
        evidence: failureText(check.after),
        caseIds: [probe.id],
        ids: [],
        kinds: [check.result],
        faultIds: [],
      });
    }
    for (const { fault, challenged, outcome } of gaps.trials) {
      if (outcome !== "gap") continue;
      const witness = challenged.failures[0]!;
      add({
        key:
          (verified?.scopes.newHead.hash === gaps.suiteHash ? faultKeys.get(fault.id) : undefined) ??
          digest(["gap", gaps.head, fault.path, fault.owner]),
        category: "gap",
        priority: 105,
        title: "Missing check in " + fault.owner,
        path: fault.path,
        line: fault.line,
        commit: gaps.head,
        why: "The selected tests missed a fault caught by " + witness.name + ".",
        action: "Review the generated case for inclusion in the suite.",
        evidence: failureText(witness),
        caseIds: challenged.failures.map((w) => w.name),
        ids: [],
        kinds: ["gap"],
        faultIds: [fault.id],
      });
    }
  }
  const ranked = [...groups.values()].sort((a, b) => b.priority - a.priority);
  const items: Item[] = [];
  const candidates = ranked.filter((item) => item.priority >= 40);
  for (const item of candidates) {
    // A single feature change may touch many files. Show the highest-value
    // static lead from each landing, keeping independent witnesses visible.
    if (historical && item.priority < 100 && items.some((other) => other.commit === item.commit)) continue;
    if (
      items.some(
        (current) =>
          current.path === item.path &&
          current.commit === item.commit &&
          current.category === item.category &&
          item.priority < 100,
      )
    )
      continue;
    items.push(item);
    if (items.length === top) break;
  }
  const byCategory: Record<string, number> = Object.create(null);
  for (const item of ranked)
    byCategory[item.category] = (byCategory[item.category] ?? 0) + Math.max(item.ids.length, 1);
  return seal({
    kind: "unslop-review-v1",
    head,
    base,
    inputs: {
      raw: raw === undefined ? undefined : digest(raw),
      behavior: verified?.fingerprint,
      gaps: gaps?.fingerprint,
    },
    counts,
    warnings: [...warnings],
    byCategory,
    items,
    grouped: ranked,
    retirementCandidates: changes.filter((c) => retirementSubject(c.subject)).map((c) => c.commit),
    ...(opts.project ? { raw, behavior: opts.behavior, gaps: opts.gaps } : {}),
  });
}
