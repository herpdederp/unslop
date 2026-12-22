import { parseArgs } from "node:util";
import { reviewQueue } from "./queue.js";

const help = [
  "npm run --silent rank:tokens -- [options]",
  "",
  "  --repo DIR         Git checkout or bare repository (default .)",
  "  --head REV         Committed head (default HEAD)",
  "  --base REV         One diff from base to head, using the head message",
  "  --after SHA        Rank first-parent landings after a full base SHA",
  "  --effort           Order by model odds per unit of review effort",
  "  --setup-lines N    Use N lines per PR opened and enable --effort",
  "  --percent P        Stop at P percent of slots or effort (default 100)",
  "  --top N            Return at most N changes",
  "  --json             Include coverage and score contributions",
  "",
  "The default ranks by score. No review order changes merge decisions.",
].join("\n");

function number(name: string, value?: string) {
  if (value === undefined) return;
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
    throw new Error("Invalid value for --" + name);
  return Number(value);
}

function main() {
  const { values: v } = parseArgs({
    options: {
      repo: { type: "string", default: "." },
      head: { type: "string", default: "HEAD" },
      after: { type: "string" },
      base: { type: "string" },
      effort: { type: "boolean" },
      "setup-lines": { type: "string" },
      top: { type: "string" },
      percent: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(help);
    return;
  }
  const result = reviewQueue(v.repo, {
    head: v.head,
    after: v.after,
    base: v.base,
    effort: v.effort,
    setup: number("setup-lines", v["setup-lines"]),
    percent: number("percent", v.percent),
    top: number("top", v.top),
  });
  if (v.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(
    "Review order by " +
      result.by +
      (result.setupLines === undefined
        ? ""
        : " with " + result.setupLines.toFixed(1) + " lines per PR opened"),
  );
  console.log(
    result.opened +
      " of " +
      result.total +
      " changes, " +
      result.changedLines +
      " of " +
      result.totalLines +
      " changed lines",
  );
  if (result.clipped || result.skippedFiles)
    console.log(
      "Input limits reached on " +
        result.clipped +
        " changes. Skipped " +
        result.skippedFiles +
        " binary or non-regular files.",
    );
  for (const r of result.rows) {
    const flags = [
      !r.sourceFiles && "no primary source",
      r.clipped && "clipped",
      r.skippedFiles && "partial",
    ].filter(Boolean);
    console.log(
      [
        r.commit.slice(0, 12),
        r.priority.toFixed(3),
        r.lines + " lines",
        r.introducedOperations + " new operations",
        r.titleMatches + " title matches",
        ...flags,
      ].join("  "),
    );
  }
}
if (import.meta.main) {
  try {
    main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : "Could not rank changes");
    process.exitCode = 1;
  }
}
