#!/usr/bin/env node
const [command, ...args] = process.argv.slice(2);
const help = [
  "unslop audit [options]     Inspect committed Git history",
  "unslop evidence [options]  Check working-tree changes",
  "unslop evaluate [options]  Score independent labels or compare measurement periods",
  "Run any command with --help for its options.",
].join("\n");
if (command === "audit") {
  const { auditMain } = await import("./src/audit-cli.js");
  auditMain(args);
} else if (command === "evidence") {
  const { evidenceMain } = await import("./src/evidence-cli.js");
  evidenceMain(args);
} else if (command === "evaluate") {
  const { evaluationMain } = await import("./src/evaluation-cli.js");
  evaluationMain(args);
} else if (!command || command === "--help" || command === "-h") {
  console.log(help);
} else {
  console.error(help);
  process.exitCode = 2;
}
