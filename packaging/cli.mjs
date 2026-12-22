#!/usr/bin/env node
const [command, ...args] = process.argv.slice(2);
const help = [
  "unslop check [options]     Check new code and test evidence before merge",
  "unslop discover [options]  Find patterns and generate counterexamples at a commit",
  "unslop behavior [options]  Compare suites and replay production faults",
  "unslop gaps [options]      Generate independent coverage checks",
  "unslop review [options]    Prioritize a saved audit or a working change",
  "unslop compare [options]   Measure outcomes on comparable tasks",
  "unslop experiment [action] Run and score a blinded three-arm review trial",
  "unslop audit [options]     Inspect committed Git history",
  "unslop evidence [options]  Check working-tree changes",
  "unslop evaluate [options]  Score independent labels or compare measurement periods",
  "Run any command with --help for its options.",
].join("\n");
if (command === "check") {
  const { checkMain } = await import("./src/check-cli.js");
  checkMain(args);
} else if (command === "discover") {
  const { discoverMain } = await import("./src/discover-cli.js");
  discoverMain(args);
} else if (command === "audit") {
  const { auditMain } = await import("./src/audit-cli.js");
  auditMain(args);
} else if (command === "evidence") {
  const { evidenceMain } = await import("./src/evidence-cli.js");
  evidenceMain(args);
} else if (command === "evaluate") {
  const { evaluationMain } = await import("./src/evaluation-cli.js");
  evaluationMain(args);
} else if (["behavior", "gaps", "review", "compare", "experiment"].includes(command)) {
  const { reviewMain } = await import("./src/review-cli.js");
  reviewMain(command, args);
} else if (!command || command === "--help" || command === "-h") {
  console.log(help);
} else {
  console.error(help);
  process.exitCode = 2;
}
