import { parseArgs } from "node:util";
import { z } from "zod";
import { LineError, requireThat } from "./core.js";
import { explain } from "./evidence/check.js";
import { observations, review } from "./evidence/log.js";
import { scan } from "./evidence/scan.js";
import { explainCoverage } from "./evidence/patch-coverage.js";
import { explainMutation } from "./evidence/patch-mutation.js";
import { claimSummary } from "./evidence/completion-claims.js";

const usage = [
  "evidence --repo DIR --base REV [--file PATH ...] [--profile FILE] [--protect GLOB ...]",
  "         [--unprotect GLOB ...] [--declarations FILE] [--log FILE [--task NAME]] [--json]",
  "         [--coverage FILE [--coverage-revision SHA]]",
  "         [--mutation FILE [--mutation-revision SHA]]",
  "Coverage reads LCOV or Cobertura. Mutation reads Stryker JSON. Both are advisory and never run tests.",
  "Repeat --unprotect to omit built-in path matches. Explicit protections take precedence.",
  "Repeat --protect to add repository-relative globs. Quote each pattern and use forward slashes.",
  "evidence review --log FILE",
  "evidence observations --log FILE",
  "evidence claims --log FILE",
  "evidence judge --log FILE --id ID --verdict right|wrong [--outcome fixed|kept|false-alarm] [--note TEXT]",
].join("\n");
const string = { type: "string" } as const;

export function evidenceMain(args: string[]) {
  try {
    const { positionals, values: v } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        repo: string,
        base: string,
        profile: string,
        file: { ...string, multiple: true },
        protect: { ...string, multiple: true },
        unprotect: { ...string, multiple: true },
        declarations: string,
        coverage: string,
        "coverage-revision": string,
        mutation: string,
        "mutation-revision": string,
        log: string,
        id: string,
        verdict: string,
        outcome: string,
        note: string,
        task: string,
        json: { type: "boolean" },
        help: { type: "boolean" },
      },
    });
    if (v.help) return console.log(usage);
    requireThat(v.outcome === undefined || positionals[0] === "judge", "outcome-needs-judgment");
    if (positionals.length) {
      const [action] = positionals;
      requireThat(
        v.log &&
          positionals.length === 1 &&
          (action === "review" || action === "judge" || action === "observations" || action === "claims"),
        "invalid-action",
      );
      if (action === "observations") return console.log(JSON.stringify(observations(v.log), null, 2));
      if (action === "claims") return console.log(JSON.stringify(claimSummary(v.log), null, 2));
      requireThat(action !== "judge" || (v.id && v.verdict), "missing-judgment");
      const decision =
        action === "judge"
          ? { id: v.id!, verdict: v.verdict!, outcome: v.outcome, note: v.note }
          : undefined;
      return console.log(JSON.stringify(review(v.log, decision), null, 2));
    }
    requireThat(v.repo && v.base, "missing-repo-or-base");
    requireThat(!v.task || v.log, "task-needs-log");
    requireThat(!v["coverage-revision"] || v.coverage, "revision-needs-coverage");
    requireThat(!v["mutation-revision"] || v.mutation, "revision-needs-mutation");
    const { report } = scan({
      ...v,
      repo: v.repo,
      base: v.base,
      coverageRevision: v["coverage-revision"],
      mutationRevision: v["mutation-revision"],
    });
    console.log(JSON.stringify(report, null, 2));
    if (!v.json && (report.findings.length || report.counts.unrecognizedTests))
      console.error(explain(report));
    if (!v.json && report.patchCoverage) console.error(explainCoverage(report.patchCoverage));
    if (!v.json && report.patchMutation) console.error(explainMutation(report.patchMutation));
    if (report.blocking) process.exitCode = 1;
  } catch (error) {
    const message =
      error instanceof LineError
        ? error.code
        : error instanceof z.ZodError
          ? "invalid-input"
          : error instanceof SyntaxError
            ? "invalid-json"
            : ((error as NodeJS.ErrnoException).code ?? "could-not-check-evidence");
    console.error(JSON.stringify({ error: message, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) evidenceMain(process.argv.slice(2));
