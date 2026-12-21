import { isSource, isTest } from "../analysis/syntax.js";
import type { BlockingRule, Report } from "../evidence/check.js";
import type { Omission } from "./history.js";

// Eligibility describes observable changes to the rule's input, not the
// number of individual checks. Never use this measurement to route evidence.
const basis = {
  path: "Changed paths",
  source: "JavaScript or TypeScript files",
  suite: "Test files, registrations or test support",
  priorTest: "Existing tests",
  checks: "Existing assertions",
  property: "Comparable property trial budgets",
  current: "Resulting assertions",
  table: "Existing parameter rows",
  mock: "Tests and production source together",
  baseline: "Comparable protected baselines",
};
const population = {
  protected: "path",
  suppression: "source",
  "runtime-skip": "suite",
  "disabled-test": "suite",
  runner: "suite",
  "runner-tamper": "suite",
  "test-deletion": "priorTest",
  "parameter-rows-removed": "table",
  "property-runs-reduced": "property",
  "assertion-removed": "checks",
  "assertion-unreachable": "checks",
  "assertion-bypassed": "checks",
  "matcher-widened": "checks",
  "assertion-swallowed": "current",
  "literal-assertion": "current",
  "self-comparison": "current",
  "mock-on-changed-module": "mock",
  ratchet: "baseline",
} satisfies Record<BlockingRule, keyof typeof basis>;

export function ruleCollector() {
  const rules = Object.keys(population) as BlockingRule[];
  const counters = new Map(rules.map((rule) => [rule, { affected: 0, eligible: 0, unknown: 0 }]));
  const observed = new Set<string>();
  return {
    observe(
      commit: string,
      report: Pick<Report, "counts" | "files">,
      skipped: Omission[],
      findings: { kind: string; severity: string; path: string; ratchet?: { direction: string } }[],
    ) {
      if (observed.has(commit)) return;
      observed.add(commit);
      const { counts, files } = report;
      const hits = new Set(findings.filter((f) => f.severity === "blocking").map((f) => f.kind));
      const source = files.some(isSource);
      const suite = counts.files.length > 0;
      const product = files.some((p) => isSource(p) && !isTest(p));
      const omitted = skipped.some((f) => isSource(f.path));
      const unreadable = omitted || counts.files.some((f) => f.incomplete);
      const partial = unreadable || !!counts.partialImportTargets?.length;
      const baseline = findings.some((f) => f.kind === "ratchet" && f.ratchet?.direction !== "added");
      const opaque = findings.some((f) => f.kind === "protected" && /-baseline\.json$/i.test(f.path));
      const exposures: Record<keyof typeof basis, boolean | "unknown"> = {
        path: skipped.some((f) => /(?:^|\/)package\.json$/i.test(f.path))
          ? "unknown"
          : !!(files.length || skipped.length),
        source: unreadable ? "unknown" : source,
        property:
          partial || counts.files.some((f) => f.propertyBudget === "unknown")
            ? "unknown"
            : counts.files.some((f) => f.propertyBudget === "comparable"),
        suite: partial ? "unknown" : suite,
        priorTest: partial ? "unknown" : counts.before.tests > 0,
        checks: partial ? "unknown" : counts.before.assertions > 0,
        current: partial ? "unknown" : counts.after.assertions > 0,
        table:
          partial || counts.before.dynamicTables || counts.after.dynamicTables
            ? "unknown"
            : counts.before.knownRows > 0,
        mock: partial ? "unknown" : suite && product,
        baseline: opaque ? "unknown" : baseline,
      };
      for (const rule of rules) {
        const counter = counters.get(rule)!;
        const exposure = exposures[population[rule]];
        // A confirmed interruption is observable even if a different file
        // was skipped. A missing hit on a partial comparison is inconclusive.
        if (hits.has(rule)) {
          counter.affected++;
          counter.eligible++;
        } else if (exposure === "unknown") counter.unknown++;
        else if (exposure) counter.eligible++;
      }
    },
    results() {
      return rules.map((rule) => {
        const row = counters.get(rule)!;
        return {
          rule,
          basis: basis[population[rule]],
          ...row,
          rate: row.eligible ? row.affected / row.eligible : null,
        };
      });
    },
  };
}
