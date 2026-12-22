// Check complete test files in the exact repair that replaced the
// original line. The alternative endpoint uses the repair subject and
// line history without requiring a public reference to the original PR.
// No input to the tokenizer or selection changes in this pass.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditWindow, history, landings } from "../dist/src/audit/history.js";
import { isTest } from "../dist/src/analysis/syntax.js";
import { repairAssertions } from "../dist/src/defect-model/repair-assertions.js";
import { read, projects, repositories } from "./token-data.mjs";
const [locations, sample, dir = "reports/token-defects", mode = "linked"] = process.argv.slice(2);
if (
  !locations ||
  !["linked", "title"].includes(mode) ||
  !["priority", "external", "field", "renew"].includes(sample)
)
  throw new Error(
    "Use node scripts/token-repair-tests.mjs repos.json priority|external|field|renew [report-dir] [linked|title]",
  );
const repos = repositories(locations);
const title = mode === "title";
const merges = title ? null : read(new URL("../benchmarks/" + sample + "-merges.json", import.meta.url));
const trace = read(join(dir, sample + "-trace.json"));
const matches = title ? trace.repairs : trace.matches;
const targets = Map.groupBy(matches, (r) => r.repair);
const repairs = [];
for (const pin of projects(sample)) {
  const named = title
    ? null
    : new Set(
        pin.outcomes
          .map(([, , , ref]) => (ref.startsWith("commit/") ? ref.slice(7) : merges[pin.repo][ref]))
          .filter((sha) => targets.has(sha)),
      );
  if (named && !named.size) continue;
  const repo = repos[pin.repo];
  const { rows } = history(repo, pin.head, auditWindow({ from: pin.from, to: pin.through }));
  const selected = rows
    .filter((r) => (named ?? targets).has(r.commit))
    .map((r) => ({ ...r, files: r.files.filter((f) => isTest(f.path)) }));
  if (named) assert.equal(selected.length, named.size);
  if (!selected.length) continue;
  for (const { commit, changes, skipped } of landings(repo, selected)) {
    const origins = targets.get(commit).map((x) => x.commit);
    assert.equal(origins.length, new Set(origins).size);
    repairs.push({
      repo: pin.repo,
      repair: commit,
      origins,
      ...repairAssertions(changes, skipped.length > 0),
    });
    targets.delete(commit);
  }
  console.log(pin.repo, selected.length, targets.size);
}
assert.equal(targets.size, 0);
const unknown = repairs.filter((r) => r.before === null).length;
const tests = repairs.filter((r) => r.files > 0).length;
const increased = repairs.filter((r) => r.after !== null && r.after > r.before);
const cases = new Set(increased.flatMap((r) => r.origins)).size;
console.log(sample, repairs.length, unknown, tests, increased.length, cases);
writeFileSync(
  join(dir, sample + (title ? "-title-repairs.json" : "-test-repairs.json")),
  JSON.stringify({ unknown, tests, cases, repairs }, null, 2) + "\n",
);
