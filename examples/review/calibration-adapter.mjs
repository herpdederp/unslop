// Deterministic plumbing check for scripts/review-demo.mjs. No model, network
// call, external task, or genuine discovery. The fixture knows the answer.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
const p = JSON.parse(readFileSync(0, "utf8"));
if (p.model !== "calibration-script" || p.tools !== "none") throw new Error("Use the calibration fixture");
const claims = [];
if (p.source.some((file) => file.path === "src/policy.ts" && file.after?.includes("age >= 19"))) {
  claims.push({
    path: "src/policy.ts",
    line: 1,
    symptom: "The rule rejects an eligible eighteen-year-old.",
    requirement: "Eligibility starts at age 18.",
    reproducer: "Call eligible(18) and compare with true.",
  });
}
console.log(
  JSON.stringify({
    reviewer: "calibration-script",
    session: randomUUID(),
    isolated: true,
    model: p.model,
    tools: p.tools,
    seconds: 30,
    tokens: 0,
    usd: 0,
    status: "completed",
    claims,
  }),
);
