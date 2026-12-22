import { parseArgs } from "node:util";
import { balanceQueue } from "./defect-model/budget.js";
import { range } from "./defect-model/rank-context.js";
import { historyInputs, width } from "./recurrence.js";
import { order, spend } from "./priority/queue.js";
import { setupLines } from "./priority/scorer.js";
import type { Observation } from "./priority/tokenizer.js";

export type Options = {
  head: string;
  after: string;
  context?: string;
  effort?: boolean;
  setup?: number;
  percent?: number;
  linePercent?: number;
  top?: number;
};
type Score = { score: number; units?: { actionHunks: number; newNameParts: number; testTerms: number } };

export function reviewQueue<T extends Score>(
  repo: string,
  options: Options,
  score: (change: Observation) => T,
) {
  const { after, head, context, top } = options;
  const checked = (n: number) => Number.isSafeInteger(n) && n > 0;
  if (top !== undefined && !checked(top)) throw new Error("Expected a positive integer for --top");
  if (options.setup !== undefined && !checked(options.setup))
    throw new Error("Expected a positive integer for --setup-lines");
  const percent = options.percent ?? 100;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100)
    throw new Error("Invalid review percentage");
  const { linePercent } = options;
  if (linePercent !== undefined) {
    if (!Number.isFinite(linePercent) || linePercent < 0 || linePercent > 100)
      throw new Error("Invalid line percentage");
    if (options.effort || options.setup !== undefined)
      throw new Error("--line-percent uses a separate line limit. Omit --effort and --setup-lines.");
  }
  const recent = range(repo, head, after);
  const prior = context === undefined ? [] : range(repo, after, context).slice(-width);
  const queue = [];
  let clipped = 0,
    skippedFiles = 0,
    at = 0;
  let contextClipped = 0,
    contextSkippedFiles = 0;
  for (const change of historyInputs(repo, [...prior, ...recent])) {
    const partial = change.clipped || change.historyClipped;
    if (at++ < prior.length) {
      contextClipped += Number(partial);
      contextSkippedFiles += change.skippedFiles;
      continue;
    }
    const c = change.counts;
    const introduced = c["past.op.n"]!;
    const repeats = Math.round((introduced + 3) * c["past.op.rCommon"]!);
    queue.push({
      commit: change.commit,
      ...score(change),
      lines: c.lines!,
      files: c.files!,
      sourceFiles: (c["existing.n"] ?? 0) + (c["new.n"] ?? 0),
      previousChanges: change.depth,
      distinctOperations: introduced,
      repeatedOperations: repeats,
      clipped: partial,
      skippedFiles: change.skippedFiles,
    });
    clipped += Number(partial);
    skippedFiles += change.skippedFiles;
  }
  const setup =
    options.setup ?? (options.effort && queue.length ? setupLines(queue.map((r) => r.lines)) : undefined);
  const totalLines = queue.reduce((t, r) => t + r.lines, 0);
  const ranking = order(queue, setup);
  const slots = Math.min(top ?? queue.length, Math.ceil((queue.length * percent) / 100));
  const limits =
    linePercent === undefined ? undefined : { slots, lines: Math.floor((totalLines * linePercent) / 100) };
  const rows = limits
    ? order(
        balanceQueue(
          ranking,
          limits.slots,
          limits.lines,
          (r) => r.lines,
          (r) => r.score,
        ).chosen,
      )
    : spend(ranking, percent, setup).slice(0, top);
  return {
    by: options.effort || setup !== undefined ? "effort" : "score",
    limits,
    setupLines: setup,
    context: prior.length,
    contextClipped,
    contextSkippedFiles,
    total: queue.length,
    totalLines,
    clipped,
    skippedFiles,
    opened: rows.length,
    changedLines: rows.reduce((t, r) => t + r.lines, 0),
    rows,
  };
}

const help = (command: string, description: string) =>
  [
    command + " --after SHA [options]",
    "",
    description,
    "",
    "  --repo DIR          Git checkout or bare repository (default .)",
    "  --after SHA         Rank first-parent changes after this full SHA",
    "  --head REV          Committed head (default HEAD)",
    "  --context SHA       Use up to 128 changes after this earlier full SHA",
    "                      through --after as history only (default none)",
    "  --top N             Return at most N changes",
    "  --percent P         Use P percent of slots or effort (default 100)",
    "  --line-percent P    Fill as many slots as possible within P percent",
    "                      of all changed lines. Use with --percent or --top.",
    "  --effort            Order by review weight per unit of effort",
    "  --setup-lines N     Charge N lines per PR opened and enable --effort",
    "  --json              Show contributions, context and coverage",
    "",
    "Experimental. Uses preceding changes and leaves merge policy unchanged.",
  ].join("\n");

function parse(v?: string) {
  if (v === undefined) return;
  if (!/^\d+(?:\.\d+)?$/.test(v) || !Number.isFinite(Number(v)))
    throw new Error("Invalid numeric argument");
  return Number(v);
}

function main<T extends Score>(
  command: string,
  description: string,
  run: (repo: string, options: Options) => ReturnType<typeof reviewQueue<T>>,
) {
  const { values: v } = parseArgs({
    options: {
      head: { type: "string", default: "HEAD" },
      repo: { type: "string", default: "." },
      after: { type: "string" },
      context: { type: "string" },
      top: { type: "string" },
      percent: { type: "string" },
      "line-percent": { type: "string" },
      effort: { type: "boolean" },
      "setup-lines": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(help(command, description));
    return;
  }
  if (!v.after) throw new Error("Pass --after with a full first-parent commit SHA");
  const data = run(v.repo, {
    after: v.after,
    head: v.head,
    context: v.context,
    top: parse(v.top),
    percent: parse(v.percent),
    linePercent: parse(v["line-percent"]),
    effort: v.effort,
    setup: parse(v["setup-lines"]),
  });
  if (v.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(
    data.opened +
      " of " +
      data.total +
      " changes ordered by " +
      data.by +
      ", " +
      data.changedLines +
      " of " +
      data.totalLines +
      " lines",
  );
  if (data.limits)
    console.log("Review capped at " + data.limits.slots + " changes and " + data.limits.lines + " lines.");
  console.log(
    data.context + " earlier changes supplied for context. History grows to " + width + " changes.",
  );
  if (data.clipped || data.skippedFiles || data.contextClipped || data.contextSkippedFiles)
    console.log(
      "Limits reached on " +
        (data.clipped + data.contextClipped) +
        " changes. Skipped " +
        (data.skippedFiles + data.contextSkippedFiles) +
        " files including context.",
    );
  for (const r of data.rows) {
    console.log(
      [
        r.commit.slice(0, 12),
        r.priority.toFixed(3),
        r.lines + " lines",
        r.units &&
          r.units.actionHunks +
            " action hunks, " +
            r.units.newNameParts +
            " new name parts, " +
            r.units.testTerms +
            " test terms",
        r.repeatedOperations +
          "/" +
          r.distinctOperations +
          " operation patterns seen in " +
          r.previousChanges +
          " prior changes",
        !r.sourceFiles && "no primary source",
        r.clipped && "clipped",
        r.skippedFiles && "partial",
      ]
        .filter(Boolean)
        .join("  "),
    );
  }
}
export function runQueue<T extends Score>(
  command: string,
  description: string,
  run: (repo: string, options: Options) => ReturnType<typeof reviewQueue<T>>,
) {
  try {
    main(command, description, run);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : "Could not rank changes");
    process.exitCode = 1;
  }
}
