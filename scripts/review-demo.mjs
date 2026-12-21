// Local calibration of all five commands on disposable, known inputs.
// No model is called. All costs, review times and judgments are fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { git } from "../dist/src/source.js";

const root = resolve(import.meta.dirname, "..");
const reports = join(root, "reports");
mkdirSync(reports, { recursive: true });
const out = mkdtempSync(join(reports, "review-demo-"));
const repo = join(out, "fixture");
mkdirSync(join(repo, "src"), { recursive: true });
const file = (name) => join(out, name);
const save = (name, value) =>
  writeFileSync(file(name), JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const read = (name) => JSON.parse(readFileSync(file(name), "utf8"));
const cli = (...args) =>
  execFileSync(process.execPath, [join(root, "dist/src/cli.js"), ...args], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 240000,
  });
const put = (path, value) => writeFileSync(join(repo, path), value);
function commit(subject) {
  git(repo, ["add", "--all"]);
  git(repo, [
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=demo@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    subject,
  ]);
  return git(repo, ["rev-parse", "HEAD"]).toString().trim();
}
const source = "src/policy.ts",
  test = "src/policy.test.ts";
const original = "export function eligible(age) { return age >= 18 }\n";
const suite =
  'import {it, expect} from "vitest"\nimport {eligible} from "./policy"\nit("adult", () => expect(eligible(18)).toBe(true))\n';
git(repo, ["init", "--quiet"]);
put(source, original);
put(test, suite);
const base = commit("Initial implementation and exact boundary");
put(test, suite.replace("18", "20"));
const weak = commit("Move the test to the interior");
const flags = [
  "--repo",
  repo,
  "--base",
  base,
  "--execute",
  "--deps",
  root,
  "--scratch",
  out,
  "--limit",
  "1",
];
console.log("Running tests and mutations in " + out);
cli("behavior", ...flags, "--head", weak, "--out", file("loss.json"));
assert.equal(read("loss.json").trials[0].outcome, "lost");
cli(
  "gaps",
  ...flags,
  "--head",
  weak,
  "--contracts",
  "examples/review/boundary.json",
  "--write-tests",
  file("generated"),
  "--out",
  file("gaps.json"),
);
assert.equal(read("gaps.json").trials[0].outcome, "gap");
console.log(
  cli("review", "--behavior", file("loss.json"), "--gaps", file("gaps.json"), "--out", file("queue.json")),
);
assert.equal(read("queue.json").items.length, 1);
cli("compare", "--input", "examples/review/comparison.json", "--out", file("comparison.json"));
assert.equal(read("comparison.json").pairs[0].measures.usdPerSuccess.delta, -2);

put(source, original.replace("18", "19"));
const head = commit("Introduce the known off-by-one error");
cli("behavior", ...flags, "--head", head, "--out", file("behavior.json"));
assert.equal(read("behavior.json").transition, "old-only-rejection");
save("manifest.json", {
  study: "dry-run",
  mode: "calibration",
  model: "calibration-script",
  tools: "none",
  frozenAt: "2025-01-01T00:00:00Z",
  prompt: "Identify incorrect behavior with a requirement and reproduction. Do not name tools.",
  budget: { seconds: 300, tokens: 1000, usd: 0 },
  cases: [
    {
      id: "example",
      repository: "demo/policy",
      repo,
      base,
      head,
      files: [source, test],
      brief: "Eligibility starts at age 18.",
      truth: ["birthday"],
      unseen: false,
    },
  ],
});
cli(
  "experiment",
  "prepare",
  "--input",
  file("manifest.json"),
  "--behavior",
  file("behavior.json"),
  "--out",
  file("private-plan.json"),
);
const plan = ["--plan", file("private-plan.json")];
cli("experiment", "packets", ...plan, "--out", file("packets"));
cli(
  "experiment",
  "run",
  ...plan,
  "--execute",
  "--adapter",
  "examples/review/calibration-adapter.mjs",
  "--out",
  file("reviews.json"),
);
const reviews = ["--reviews", file("reviews.json")];
cli("experiment", "blind", ...plan, ...reviews, "--out", file("blind.json"));
const sheet = read("blind.json");
assert.equal(sheet.cards.length, 3);
// Check the generated fixture independently of the adapter's rule.
writeFileSync(file("control.mjs"), original, { flag: "wx" });
const control = await import(pathToFileURL(file("control.mjs")).href);
const current = await import(pathToFileURL(join(repo, source)).href);
assert.equal(control.eligible(18), true);
assert.equal(current.eligible(18), false);
for (const card of sheet.cards)
  card.decision = {
    by: "fixture-check",
    verdict: "confirmed",
    root: "birthday",
    severity: "medium",
    seconds: 10,
    usd: 0,
    requirement: "Eligibility starts at 18.",
    reproducer: "Call eligible(18).",
    failure: "The changed function returns false.",
    passingControl: "The original function returns true.",
    evidence: "scripts/review-demo.mjs executes both implementations.",
  };
save("decisions.json", sheet);
cli(
  "experiment",
  "score",
  ...plan,
  ...reviews,
  "--judgments",
  file("decisions.json"),
  "--out",
  file("score.json"),
);
const result = read("score.json");
assert.equal(result.mode, "calibration");
assert.deepEqual(
  result.summaries.map((a) => a.confirmed),
  [1, 1, 1],
);
console.log("All five commands passed. This fixture uses scripted reviews and synthetic time costs.");
console.log("Calibration output  " + out);
