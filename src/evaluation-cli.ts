import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { proposedTargets, sample, score } from "./audit/evaluation.js";
import { compareTrends } from "./audit/trends.js";
import { LineError, requireThat } from "./core.js";

const invocation = import.meta.main ? "evaluation-cli.js" : "unslop evaluate";
const usage = [
  invocation + " targets",
  invocation + " trends --audit FILE --metrics FILE",
  invocation + " sample --audit FILE --targets FILE",
  invocation + " score --audit FILE --targets FILE --labels FILE --labels FILE",
  "Freeze targets before opening holdout data. Use audit --review --json and two independent reviewers.",
].join("\n");

function run(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean" },
      audit: { type: "string" },
      metrics: { type: "string" },
      targets: { type: "string" },
      labels: { type: "string", multiple: true },
    },
  });
  if (values.help) return console.log(usage);
  const [command] = positionals;
  const { audit, targets, labels = [] } = values;
  requireThat(positionals.length === 1, "choose-evaluation-command");
  const load = (path: string): unknown => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  function result() {
    if (command === "trends") {
      requireThat(audit && values.metrics && !targets && !labels.length, "audit-and-metrics-required");
      return compareTrends(load(audit), load(values.metrics));
    }
    requireThat(values.metrics === undefined, "unexpected-input");
    if (command === "targets") {
      requireThat(audit === undefined && targets === undefined && !labels.length, "unexpected-input");
      return proposedTargets();
    }
    requireThat(audit && targets, "audit-and-targets-required");
    if (command === "sample" && !labels.length) return sample(load(audit), load(targets));
    requireThat(command === "score" && labels.length === 2, "expected-two-labels-for-score");
    return score(load(audit), load(targets), load(labels[0]!), load(labels[1]!));
  }
  console.log(JSON.stringify(result(), null, 2));
}

export function evaluationMain(args: string[]) {
  try {
    run(args);
  } catch (error) {
    const code =
      error instanceof LineError
        ? error.code
        : error instanceof z.ZodError
          ? "invalid-evaluation-data"
          : "invalid-arguments-or-unreadable-input";
    console.error(JSON.stringify({ error: code, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) evaluationMain(process.argv.slice(2));
