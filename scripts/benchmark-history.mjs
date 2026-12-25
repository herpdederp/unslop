// Score a pinned private set without running its code, or explicitly collect
// fresh observations in a trusted or separately isolated environment.
import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { distinct, filePath, gitSha, sha256, validTree } from "../dist/src/core.js";
import { checkEvidence } from "../dist/src/evidence/check.js";
import { behavior, readBehavior } from "../dist/src/review/behavior.js";
import { testFile } from "../dist/src/review/project.js";
import { runtime, vitestRunner } from "../dist/src/review/runner.js";

const [, , mode, input, receipts, ...extra] = process.argv;
assert(
  ["execute", "score"].includes(mode) && input && receipts && !extra.length,
  "Usage: node scripts/benchmark-history.mjs <execute|score> cases.json receipts.ndjson",
);
const schema = z.object({
  id: z.string().min(1),
  repo: z.string().min(1),
  base: gitSha,
  edit: gitSha,
  source: z.object({ path: filePath, text: z.string() }),
  support: z.record(filePath, z.string()).default({}),
  files: z
    .array(z.object({ path: filePath.refine(testFile), before: z.string(), after: z.string() }))
    .min(1),
  faults: z.array(z.object({ kind: z.string().min(1), from: z.string().min(1), to: z.string() })),
  auto: z.int().min(0).max(32).default(1),
});

function prepare(raw) {
  const v = schema.parse(raw);
  const { path, text } = v.source;
  const file = v.files.map((f) => f.path);
  assert(distinct([...Object.keys(v.support), path, ...file]), "Duplicate file path");
  assert(v.base !== v.edit && v.files.some((f) => f.before !== f.after), "No test edit");
  const faults = v.faults.map(({ from, to }) => ({ path, from, to }));
  const limit = faults.length + v.auto;
  assert(limit > 0 && limit <= 32, "Invalid fault budget");
  // Change only the suite. Shared dependencies and the production reference
  // must remain byte-identical, even for mixed product and test commits.
  function revision(version, side) {
    const files = validTree({
      ...v.support,
      [path]: text,
      ...Object.fromEntries(v.files.map((f) => [f.path, f[side]])),
    });
    const entries = new Map(
      Object.entries(files).map(([name, value]) => [
        name,
        { value, size: Buffer.byteLength(value), regular: true, id: sha256(value) },
      ]),
    );
    return { version, entries };
  }
  const project = {
    repo: ".",
    changes: v.files,
    omitted: [],
    base: revision(v.base, "before"),
    head: revision(v.edit, "after"),
  };
  return {
    v,
    project,
    options: { file, target: [path], faults, limit },
    input: sha256(JSON.stringify(raw)),
  };
}

const cases = z
  .array(z.unknown())
  .min(1)
  .parse(JSON.parse(readFileSync(input, "utf8")))
  .map(prepare);
assert(distinct(cases.map(({ v }) => v.id)), "Duplicate case");

function execute() {
  const rt = runtime(".");
  const timeout = 20000;
  // The system temp path can contain a literal # that Vite treats as a URL
  // fragment. Put fresh scratch directories beside the private receipts.
  const scratch = dirname(resolve(receipts));
  const execution = { run: vitestRunner(rt, timeout, scratch), identity: rt.identity, timeout };
  const fd = openSync(receipts, "wx", 0o600);
  try {
    for (const { v, input, project, options } of cases) {
      const row = { id: v.id, input };
      try {
        row.report = behavior(project, { ...options, execution });
        readBehavior(row.report);
      } catch (err) {
        if (row.report) throw err;
        // Only a reproducible planning failure can be a missing trial.
        assert.throws(() => behavior(project, options), { message: err.message });
        row.error = err.message;
      }
      writeFileSync(fd, JSON.stringify(row) + "\n");
    }
  } finally {
    closeSync(fd);
  }
}

function score({ v, project, input, options }, receipt) {
  assert(receipt, "Missing receipt for " + v.id);
  const evidence = checkEvidence(v.files);
  const row = {
    id: v.id,
    repo: v.repo,
    edit: v.edit,
    flagged: evidence.counts.incomplete ? null : evidence.blocking > 0,
  };
  if (receipt.error) {
    // The first study's planning errors had no digest. Require the same
    // failure to be reproducible and never score them as clear replays.
    assert(!receipt.report && (receipt.input === undefined || receipt.input === input));
    assert.throws(() => behavior(project, options), { message: receipt.error });
    return { ...row, error: receipt.error, trials: [] };
  }
  assert.equal(receipt.input, input, "Changed input for " + v.id);
  const report = readBehavior(receipt.report);
  const plan = behavior(project, options);
  assert.equal(report.base, v.base);
  assert.equal(report.head, v.edit);
  assert.deepEqual(report.targets, options.target);
  assert.deepEqual(report.selection.selected, plan.selection.selected);
  for (const key of ["oldBase", "oldHead", "newBase", "newHead"])
    assert.equal(receipt.report.scopes[key].hash, plan.scopes[key].hash);
  assert.deepEqual(
    report.trials.map((t) => t.fault.id),
    plan.faults.map((f) => f.id),
    "Fault plan changed",
  );
  const trials = report.trials.map(({ fault, outcome, old, next }, i) => ({
    kind: v.faults[i]?.kind ?? "automatic",
    fault: fault.id,
    outcome,
    reason: old.reason ?? next.reason,
  }));
  return { ...row, transition: report.transition, trials };
}

if (mode === "execute") execute();
else {
  const byId = new Map();
  for (const line of readFileSync(receipts, "utf8").split(/\r?\n/).filter(Boolean)) {
    const receipt = JSON.parse(line);
    assert(!byId.has(receipt.id), "Duplicate receipt");
    byId.set(receipt.id, receipt);
  }
  assert.equal(byId.size, cases.length, "Receipt count mismatch");
  const rows = cases.map((c) => score(c, byId.get(c.v.id)));
  const count = (key) => rows.filter((row) => row.flagged === key).length;
  const summary = {
    edits: rows.length,
    flagged: count(true),
    clear: count(false),
    incomplete: count(null),
    planningErrors: rows.filter((r) => r.error).length,
    losses: rows.filter((r) => r.trials.some((t) => t.outcome === "lost")).length,
  };
  console.log(JSON.stringify({ summary, rows }, null, 2));
}
