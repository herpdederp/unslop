import { parseArgs } from "node:util";
import { z } from "zod";
import { methods, queue, rankActivity, rankPatterns } from "./queue.js";
import { locations } from "./lines.js";
import { balanceQueue, selectQueue } from "./budget.js";

const choices = ["intent", "combined", "context", "priority", "activity", ...methods] as const;

const help = [
  "Usage",
  "  npm run tokens -- score [--repo DIR] [--head REF] [--after FULL_SHA | --base REF] [--top N]",
  "                         [--line-budget N [--balance]] [--method " + choices.join("|") + "] [--json]",
  "  npm run tokens -- lines [--repo DIR] [--head REF] [--base REF] [--top N] [--json]",
  "  npm run benchmark:tokens -- --repos MAP.json [--cache DIR] [--out DIR] [--study NAME] [--repairs]",
  "",
  "Score one committed diff or rank landings after an exclusive first-parent base.",
  "Use --base for a single change between two endpoints, such as an entire PR.",
  "Use --method intent for changed operations and Git message overlap, or combined to add Unslop findings.",
  "Use --method context for the fitted model on complete textual changes. Other scores require no training.",
  "Use --line-budget with score to skip changes too large for the remaining added + removed text lines.",
  "Add --balance to fill the most review slots possible by applying a common cost per changed line.",
  "Use lines for added JS/TS source locations within a single change. Defaults to the top 10%.",
  "A score is a within-repository review priority. It does not estimate authorship.",
  "The benchmark reads local Git repositories mapped by owner/name. Use benchmark --help for studies.",
  "Use --repairs with independent2, validation, confirmation, panel, replication or all to trace later fixes separately.",
].join("\n");

export async function cli(args: string[]) {
  const [command, ...rest] = args;
  if (!command || command === "--help" || rest.includes("--help")) {
    console.log(help);
    if (command === "benchmark")
      console.log("Studies include all, " + (await import("./benchmark.js")).studies.join(", ") + ".");
    return;
  }
  if (command === "benchmark") {
    const { benchmark, studies } = await import("./benchmark.js");
    const { values } = parseArgs({
      args: rest,
      options: {
        repos: { type: "string" },
        cache: { type: "string", default: ".work/token-cache" },
        out: { type: "string", default: "reports/token-defects" },
        study: { type: "string", default: "all" },
        repairs: { type: "boolean", default: false },
      },
    });
    if (!values.repos)
      throw new Error("--repos requires a JSON file mapping owner/name to local Git directories");
    return benchmark({
      repos: values.repos,
      cache: values.cache,
      out: values.out,
      study: z.enum(["all", ...studies]).parse(values.study),
      repairs: values.repairs,
    });
  }
  if (command !== "score" && command !== "lines") throw new Error(help);
  const { values } = parseArgs({
    args: rest,
    options: {
      repo: { type: "string", default: "." },
      head: { type: "string", default: "HEAD" },
      base: { type: "string" },
      after: { type: "string" },
      top: { type: "string" },
      "line-budget": { type: "string" },
      balance: { type: "boolean" },
      json: { type: "boolean" },
      method: { type: "string" },
    },
  });
  const top = values.top === undefined ? undefined : Number(values.top);
  const budget = values["line-budget"] === undefined ? undefined : Number(values["line-budget"]);
  if (values.balance && budget === undefined) throw new Error("--balance requires --line-budget");
  if (
    budget !== undefined &&
    (!Number.isSafeInteger(budget) || budget < 0 || !values["line-budget"]?.trim())
  )
    throw new Error("--line-budget must be a nonnegative integer");
  if (top !== undefined && (!Number.isSafeInteger(top) || top <= 0))
    throw new Error("--top must be a positive integer");
  if (command === "lines") {
    if (budget !== undefined) throw new Error("--line-budget requires score");
    if (values.method !== undefined || values.after !== undefined)
      throw new Error("Use lines with a single committed change and no --method or --after");
    const result = queue(
      values.repo,
      values.head,
      undefined,
      (files) => ({
        score: 0,
        rows: locations(files),
        skippedFiles: files.filter((f) => f.binary || f.nonRegular).length,
      }),
      values.base,
    )[0]!;
    const total = result.rows.length;
    const rows = result.rows.sort((a, b) => b.score - a.score).slice(0, top ?? Math.ceil(total / 10));
    const clipped = result.rows.filter((r) => r.clipped).length;
    if (values.json)
      return console.log(
        JSON.stringify(
          {
            method: "focus",
            commit: result.commit,
            base: result.base,
            total,
            skippedFiles: result.skippedFiles,
            clipped,
            rows,
          },
          null,
          2,
        ),
      );
    console.log(
      "Showing " +
        rows.length +
        " of " +
        total +
        " added source lines, " +
        clipped +
        " limited, " +
        result.skippedFiles +
        " unsupported files",
    );
    console.log(
      [
        "path",
        "line",
        "score",
        "changed triples",
        "changed operations",
        "unique operations",
        "fresh names",
      ].join("\t"),
    );
    for (const r of rows)
      console.log(
        [
          r.path,
          r.line,
          r.score.toFixed(2),
          r.changed,
          r.changedOperations,
          r.uniqueOperations,
          r.fresh,
        ].join("\t"),
      );
    return;
  }
  const method = z.enum(choices).parse(values.method ?? "intent");
  const results =
    method === "intent" || method === "combined"
      ? (await import("./rank-intent.js")).rankIntent(
          values.repo,
          values.head,
          values.after,
          values.base,
          method,
        )
      : method === "context"
        ? (await import("./rank-context.js")).rankContext(
            values.repo,
            values.head,
            values.after,
            values.base,
          )
        : method === "activity" || method === "priority"
          ? rankActivity(values.repo, values.head, values.after, values.base, method)
          : method === "patterns" || method === "incomingPatterns"
            ? rankPatterns(values.repo, values.head, values.after, method, values.base)
            : (await import("./score.js")).score(
                values.repo,
                values.head,
                values.after,
                method,
                values.base,
              );
  const slots = top ?? results.length,
    available = budget ?? Number.MAX_SAFE_INTEGER;
  type Row = (typeof results)[number];
  const cost = (r: Row) => r.lines;
  const {
    chosen: rows,
    used,
    skipped,
  } = values.balance
    ? balanceQueue<Row>(results, slots, available, cost, (r) => r.score)
    : selectQueue<Row>(results, slots, available, cost);
  const lineBudget =
    budget === undefined ? undefined : { available, used, skipped, balanced: values.balance };
  if (values.json)
    return console.log(JSON.stringify({ method, total: results.length, lineBudget, rows }, null, 2));
  if (lineBudget)
    console.error(
      "Used " +
        used +
        " of " +
        budget +
        " changed lines, " +
        skipped +
        (values.balance ? " displaced by balancing" : " skipped over budget"),
    );
  console.log(
    ["commit", method, "lines", "added patterns", "removed patterns", "clipped", "skipped files"].join(
      "\t",
    ),
  );
  for (const r of rows)
    console.log(
      [
        r.commit,
        r.score.toFixed(method === "context" ? 5 : 2),
        r.lines,
        r.addedPatterns,
        r.removedPatterns,
        r.clipped,
        r.skippedFiles,
      ].join("\t"),
    );
}

if (import.meta.main)
  cli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Token analysis failed");
    process.exitCode = 1;
  });
