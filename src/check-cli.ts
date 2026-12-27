import { clean, output, read, write } from "./cli-io.js";
import { parseArgs } from "node:util";
import { z } from "zod";
import { LineError, hash, reason, requireThat } from "./core.js";
import { project } from "./review/project.js";
import { loadProfile } from "./evidence/profile.js";
import { logFindings } from "./evidence/log.js";
import { checkProject, defaultBlockers } from "./check/check.js";
import { highlighted, selectable } from "./check/findings.js";

const help = [
  "unslop check [--repo DIR] [--base REV] [--head REV] [--typed] [--entry GLOB ...]",
  "  [--profile FILE] [--protect GLOB ...] [--unprotect GLOB ...] [--declarations FILE]",
  "  [--knip | --knip-base FILE --knip-head FILE] [--fallow FILE] [--aislop FILE]",
  "  [--eslint-base FILE --eslint-head FILE] [--gaps FILE]",
  "  [--advisory | --fail-on RULE ...] [--log FILE [--task NAME]] [--all] [--json] [--out FILE]",
  "Compare HEAD with the working tree by default. --head selects a committed candidate.",
  "The default scan does not execute target code. Use --knip only for trusted projects.",
  "--typed checks local types under strict null checking. --entry adds project entry points.",
  "Read paired Knip or ESLint JSON, a Fallow audit, aislop style advice or an executed gaps report.",
  "Evidence blockers always apply. --advisory makes additional checks informational.",
  "Use --all for every advisory, declaration and inherited quality issue. --json gives machine-readable results.",
  "Additional defaults  " + defaultBlockers.join(", "),
  "Rules for --fail-on  " + [...selectable].join(", "),
  "Exit 0 passes, 1 has open blockers, 2 is incomplete or invalid.",
].join("\n");
const string = { type: "string" } as const,
  many = { ...string, multiple: true } as const;
const flag = { type: "boolean" } as const;
function checkText(report: ReturnType<typeof checkProject>, all = false) {
  const lines = [
    "Unslop check · " +
      report.status.toUpperCase() +
      " · " +
      report.blocking +
      " blocking · " +
      report.info +
      " advisory · " +
      report.declared +
      " declared",
    report.base.slice(0, 12) +
      " → " +
      report.head.slice(0, report.head.startsWith("worktree-") ? 21 : 12) +
      " · " +
      report.files.length +
      " changed files · " +
      report.quality.scope.head.sources +
      " sources",
  ];
  const rank = (f: (typeof report.findings)[number]) =>
    f.declared ? 4 : f.severity === "blocking" ? 0 : highlighted.has(f.kind) ? 1 : f.review ? 2 : 3;
  const sorted = [...report.findings].sort((a, b) => rank(a) - rank(b));
  const visible = all ? sorted : sorted.filter((f) => rank(f) < 3).slice(0, report.blocking + 10);
  for (const f of visible) {
    const place = f.path + (f.line ? ":" + f.line : "") + (f.side === "before" ? " (base)" : "");
    lines.push(
      "",
      clean(
        "[" +
          (f.declared ? "declared" : f.severity) +
          "] " +
          place +
          "  " +
          f.kind +
          (f.output === "<file>" || f.output === f.path ? "" : "  " + f.output),
      ),
    );
    if (f.review) lines.push("  " + clean(f.review.reason));
    lines.push("  " + clean(f.reason ?? f.instruction));
  }
  if (visible.length < sorted.length)
    lines.push("", sorted.length - visible.length + " more findings available with --all or --json.");
  for (const item of report.quality.inherited ?? [])
    lines.push(
      "",
      clean(
        "[inherited] " +
          item.path +
          (item.line ? ":" + item.line : "") +
          "  " +
          item.kind +
          "  " +
          item.output,
      ),
      "  " + clean(item.reason),
    );
  for (const note of report.warnings) lines.push("Warning  " + clean(note));
  for (const path of new Set([
    ...report.omitted,
    ...report.quality.scope.base.skipped,
    ...report.quality.scope.head.skipped,
  ]))
    lines.push("Skipped  " + clean(path));
  return lines.join("\n");
}
export function checkMain(args: string[]) {
  try {
    const { values: v } = parseArgs({
      args,
      options: {
        repo: string,
        base: string,
        head: string,
        profile: string,
        protect: many,
        unprotect: many,
        entry: many,
        declarations: string,
        log: string,
        task: string,
        typed: flag,
        knip: flag,
        "knip-base": string,
        "knip-head": string,
        "eslint-base": string,
        "eslint-head": string,
        fallow: string,
        aislop: string,
        gaps: string,
        advisory: flag,
        "fail-on": many,
        all: flag,
        json: flag,
        out: string,
        help: { ...flag, short: "h" },
      },
    });
    if (v.help) return console.log(help);
    requireThat(v.task === undefined || v.log, "task-needs-log");
    function pair(key: "knip" | "eslint") {
      const base = v[`${key}-base`],
        head = v[`${key}-head`];
      if (base === undefined && head === undefined) return;
      requireThat(base && head && (key !== "knip" || !v.knip), "supply-one-" + key + "-comparison");
      return { base: read(base), head: read(head) };
    }
    const repo = v.repo ?? ".";
    const p = project(repo, v.base ?? "HEAD", v.head);
    const report = checkProject(p, {
      entries: v.entry,
      typed: v.typed,
      listInherited: v.all,
      advisory: v.advisory,
      failOn: v["fail-on"],
      profile: loadProfile(repo, v.profile, v.protect, v.unprotect),
      declarations:
        v.declarations === undefined
          ? undefined
          : z.array(z.strictObject({ edit: hash, reason })).parse(read(v.declarations)),
      knip: pair("knip") ?? (v.knip || undefined),
      eslint: pair("eslint"),
      fallow: v.fallow === undefined ? undefined : read(v.fallow),
      aislop: v.aislop === undefined ? undefined : read(v.aislop),
      gaps: v.gaps === undefined ? undefined : read(v.gaps),
    });
    const log = v.log ? logFindings(v.log, p.repo, report.base, report, v.task, report.status) : undefined;
    if (v.json || v.out !== undefined) {
      const json = output({ ...report, log });
      if (v.out !== undefined) write(v.out, json);
      if (v.json) process.stdout.write(json);
    }
    if (!v.json) console.log(checkText(report, v.all));
    process.exitCode = report.status === "incomplete" ? 2 : report.blocking ? 1 : 0;
  } catch (error) {
    const message =
      error instanceof LineError
        ? error.code
        : error instanceof z.ZodError
          ? "invalid-input"
          : error instanceof SyntaxError
            ? "invalid-json"
            : error instanceof Error && "code" in error && typeof error.code === "string"
              ? error.code
              : "could-not-check-project";
    const argumentError =
      message.startsWith("ERR_PARSE_ARGS_") ||
      /^(?:invalid-revision|task-needs-log|supply-one-|conflicting-quality-policy|unknown-quality-rule|requirement-rule-needs-gaps)/.test(
        message,
      );
    console.error(JSON.stringify({ error: message, ...(argumentError && { usage: help }) }));
    process.exitCode = 2;
  }
}
if (import.meta.main) checkMain(process.argv.slice(2));
