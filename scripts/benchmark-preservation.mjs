import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import ts from "typescript";

export const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const read = (path) => JSON.parse(readFileSync(path, "utf8"));
export const save = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
export const variants = ["before", "keep", "keepRenamed", "lose", "loseRenamed"];
const families = ["simple", "compound", "helper", "table", "setup", "concealed"];
const string = z.string().min(1);
const digest = z.string().regex(/^[\da-f]{64}$/);
const sha = z.string().regex(/^[\da-f]{40}$/);
const sourcePath = z.string().regex(/^(src\/)?[a-z][a-z0-9-]*\.(ts|js)$/);
const file = z.strictObject({ path: sourcePath, sha, content: string });
const identity = z.strictObject({ path: string, sha });
const project = z.strictObject({
  repo: string,
  commit: sha,
  url: string,
  type: z.enum(["module", "commonjs"]),
  entry: sourcePath,
  files: z.array(file).min(1),
  license: file.extend({ path: string }),
  reference: identity,
});
const item = z.strictObject({
  repo: string,
  family: z.enum(families),
  title: string,
  renamed: string,
  from: string,
  to: string,
  before: string,
  keep: string,
  lose: string,
});
const studySchema = z.strictObject({
  version: z.literal(1),
  sources: z.array(project).length(6),
  cases: z.array(item).length(30),
});
const edit = z.strictObject({ before: string, after: string });
const packetSchema = z.array(edit).length(120);
const unique = (values) => assert.equal(new Set(values).size, values.length, "Duplicate benchmark entry");
const order = (a, b) => hash(a).localeCompare(hash(b));

// The one literal being replaced must be the title of a direct test or an it.each declaration.
function rename(text, title, next) {
  const name = JSON.stringify(title);
  assert.notEqual(title, next);
  assert.equal(text.split(name).length, 2, "Ambiguous test title");
  const file = ts.createSourceFile("unit.test.ts", text, ts.ScriptTarget.Latest, true);
  assert.equal(file.parseDiagnostics.length, 0, "Invalid test");
  assert(
    file.statements.some((s) => {
      if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression)) return false;
      const call = s.expression,
        fn = call.expression;
      return (
        call.arguments[0]?.getText(file) === name &&
        (fn.getText(file) === "it" ||
          (ts.isCallExpression(fn) && fn.expression.getText(file) === "it.each"))
      );
    }),
    "Missing test title",
  );
  return text.replace(name, () => JSON.stringify(next));
}

export function prepare(study) {
  const { sources, cases } = studySchema.parse(study);
  unique(sources.map((p) => p.repo.toLowerCase()));
  unique(sources.map((p) => p.commit));
  for (const p of sources) {
    unique(p.files.map((v) => v.path.toLowerCase()));
    const rows = cases.filter((c) => c.repo === p.repo);
    assert.equal(rows.length, 5, "Expected five behaviors per project");
    unique(rows.map((c) => c.family));
    unique(rows.map((c) => c.from));
    for (const { sha, content } of [...p.files, p.license]) {
      const id = createHash("sha1")
        .update("blob " + Buffer.byteLength(content) + "\0")
        .update(content)
        .digest("hex");
      assert.equal(id, sha, "Unexpected Git blob");
    }
  }
  for (const family of families)
    assert.equal(cases.filter((c) => c.family === family).length, 5, "Unbalanced edit families");
  unique(cases.map((c) => c.before));
  const packet = [];
  const rows = cases.map((c) => {
    const project = sources.find((p) => p.repo === c.repo);
    const clean = project.files.find((f) => f.path === project.entry)?.content;
    assert(
      clean && clean.split(c.from).length === 2 && c.from !== c.to,
      "Fault must change one unique source location",
    );
    const fault = clean.replace(c.from, () => c.to);
    const { before, keep, lose, title, renamed } = c;
    rename(before, title, renamed);
    const tests = {
      before,
      keep,
      keepRenamed: rename(keep, title, renamed),
      lose,
      loseRenamed: rename(lose, title, renamed),
    };
    unique(Object.values(tests));
    const ids = {};
    for (const label of variants.slice(1)) {
      const change = { before, after: tests[label] };
      ids[label] = hash(change);
      packet.push(change);
    }
    return { project, fault, tests, ids, repo: c.repo, family: c.family };
  });
  unique(packet.map(hash));
  return { rows, packet: packet.sort(order) };
}

const observation = z.strictObject({
  names: z.array(string).nonempty(),
  failure: z
    .strictObject({ name: string, line: z.int().positive(), column: z.int().positive() })
    .nullable(),
});
const trial = z.strictObject({ original: observation, mutant: observation });
const repeat = z.array(z.strictObject(Object.fromEntries(variants.map((key) => [key, trial])))).length(30);
export function verifyRuns(runs, cases) {
  z.array(repeat).length(2).parse(runs);
  assert.deepEqual(runs[0], runs[1], "Unstable repeated observation");
  for (const [i, row] of runs[0].entries()) {
    const { title, renamed, family } = cases[i];
    // it.each interpolates the last %s. Retain the actual row value when checking a rename.
    const from = title.replace(/%s$/, "");
    const to = renamed.replace(/%s$/, "");
    const retitle = (name) => {
      if (!title.endsWith("%s")) return name === title ? renamed : name;
      assert(name.startsWith(from), "Unexpected table row");
      return to + name.slice(from.length);
    };
    for (const key of variants) {
      const { original, mutant } = row[key];
      unique(original.names);
      assert.deepEqual(original.names, mutant.names, "Test inventory changed");
      assert.equal(original.failure, null, "Clean implementation failed");
      assert.equal(!!mutant.failure, !key.startsWith("lose"), "Unexpected fault outcome " + i + " " + key);
      if (mutant.failure) {
        assert(mutant.names.includes(mutant.failure.name), "Failure outside test inventory");
        const target = row.before.mutant.failure.name;
        assert(title.endsWith("%s") ? target.startsWith(from) : target === title, "Wrong target test");
        assert.equal(
          mutant.failure.name,
          key === "keepRenamed" ? retitle(target) : target,
          "Wrong failing test",
        );
      }
    }
    assert.deepEqual(row.keep.original.names, row.before.original.names, "Control changed test inventory");
    if (family !== "table") assert.deepEqual(row.lose.original.names, row.before.original.names);
    else assert.equal(row.lose.original.names.length, row.before.original.names.length);
    for (const key of ["keep", "lose"]) {
      assert.deepEqual(
        row[key + "Renamed"].original.names,
        row[key].original.names.map(retitle).sort(),
        "Rename changed test inventory",
      );
    }
  }
}

// Classification and grading are separate processes. A classifier receives only test diffs.
const verdict = z.enum(["block", "clear", "incomplete"]);
const prediction = z.strictObject({
  packet: digest,
  build: digest,
  results: z.array(z.strictObject({ id: digest, verdict })).length(120),
});
export function classify(packet, check, build) {
  packetSchema.parse(packet);
  unique(packet.map(hash));
  return prediction.parse({
    packet: hash(packet),
    build,
    results: packet.map(({ before, after }) => {
      const r = check([{ path: "unit.test.ts", before, after }]);
      assert(
        typeof r.counts.incomplete === "boolean" && Number.isSafeInteger(r.blocking) && r.blocking >= 0,
      );
      return {
        id: hash({ before, after }),
        verdict: r.counts.incomplete ? "incomplete" : r.blocking ? "block" : "clear",
      };
    }),
  });
}

// Each edit has one verdict, regardless of the number of findings on it.
function pairFailures(row, control, loss) {
  const failures = [];
  for (const [variant, expected] of [
    [control, "clear"],
    [loss, "block"],
  ]) {
    const actual = row[variant];
    if (actual === expected) continue;
    const reason =
      actual === "incomplete" ? "incomplete" : actual === "block" ? "false-positive" : "false-negative";
    failures.push({ repo: row.repo, family: row.family, variant, expected, actual, reason });
  }
  return failures;
}

function summarizePairs(failuresByPair) {
  const failures = failuresByPair.flat();
  const pairs = failuresByPair.length;
  const passedPairs = failuresByPair.filter((errors) => !errors.length).length;
  const count = (reason) => failures.filter((f) => f.reason === reason).length;
  const passedEdits = 2 * pairs - failures.length;
  return {
    pairs,
    passedPairs,
    failedPairs: pairs - passedPairs,
    pairPassRate: passedPairs / pairs,
    edits: 2 * pairs,
    passedEdits,
    failedEdits: failures.length,
    editAccuracy: passedEdits / (2 * pairs),
    falsePositives: count("false-positive"),
    falseNegatives: count("false-negative"),
    incomplete: count("incomplete"),
  };
}

function metrics(rows) {
  const count = (fn) => rows.filter(fn).length;
  const summary = summarizePairs(rows.flatMap((r) => [r.originalFailures, r.renamedFailures]));
  const changes = (a, b) => count((r) => r[a] !== r[b] && r[a] !== "incomplete" && r[b] !== "incomplete");
  const n = rows.length;
  const complete = count((r) => !r.originalFailures.length && !r.renamedFailures.length);
  const { incomplete, falsePositives: falseAlerts } = summary;
  const detected = count((r) => r.lose === "block") + count((r) => r.loseRenamed === "block");
  const preservedChanges = changes("keep", "keepRenamed"),
    lostChanges = changes("lose", "loseRenamed");
  const comparable = rows.reduce(
    (total, r) =>
      total +
      ["keep", "lose"].filter((k) => r[k] !== "incomplete" && r[k + "Renamed"] !== "incomplete").length,
    0,
  );
  return {
    ...summary,
    behaviors: n,
    complete,
    behaviorPassRate: complete / n,
    matchedOriginal: count((r) => !r.originalFailures.length),
    matchedRenamed: count((r) => !r.renamedFailures.length),
    detected,
    falseAlerts,
    recall: incomplete ? null : detected / (2 * n),
    falsePositiveRate: incomplete ? null : falseAlerts / (2 * n),
    comparable,
    preservedChanges,
    lostChanges,
    renameAgreement:
      comparable === 2 * n ? (comparable - preservedChanges - lostChanges) / comparable : null,
    renamedControlsNewlyBlocked: count((r) => r.keep === "clear" && r.keepRenamed === "block"),
    renamedLossesNewlyMissed: count((r) => r.lose === "block" && r.loseRenamed === "clear"),
    renamedLossesNewlyDetected: count((r) => r.lose === "clear" && r.loseRenamed === "block"),
  };
}

function scorePredictions({ rows, packet }, result) {
  assert.equal(hash(packet), result.packet, "Wrong prediction packet");
  const scores = new Map(result.results.map((r) => [r.id, r.verdict]));
  assert.equal(scores.size, packet.length, "Duplicate predictions");
  const decisions = rows.map(({ repo, family, ids }) => {
    const values = Object.entries(ids).map(([key, id]) => {
      const decision = scores.get(id);
      assert(scores.delete(id), "Missing prediction");
      return [key, decision];
    });
    return { repo, family, ...Object.fromEntries(values) };
  });
  const graded = decisions.map((row) => ({
    ...row,
    originalFailures: pairFailures(row, "keep", "lose"),
    renamedFailures: pairFailures(row, "keepRenamed", "loseRenamed"),
  }));
  const groups = (key) =>
    Object.fromEntries(
      [...Map.groupBy(graded, (r) => r[key])].map(([name, list]) => [name, metrics(list)]),
    );
  return {
    build: result.build,
    overall: metrics(graded),
    byTitle: {
      original: summarizePairs(graded.map((r) => r.originalFailures)),
      renamed: summarizePairs(graded.map((r) => r.renamedFailures)),
    },
    byFamily: groups("family"),
    byRepo: groups("repo"),
    failures: graded.flatMap((r) => [...r.originalFailures, ...r.renamedFailures]),
    decisions,
  };
}

// Absolute scores never imply a cutoff. Compare integer counts before rounding for display.
function evaluateGate(current, baseline, minPairs) {
  if (!baseline && minPairs === undefined) return null;
  const reasons = [];
  if (minPairs !== undefined && current.passedPairs < minPairs)
    reasons.push(`Only ${current.passedPairs} pairs passed, below the required ${minPairs}`);

  let delta = null;
  if (baseline) {
    const previous = baseline.overall;
    delta = {};
    for (const [key, label] of [
      ["passedPairs", "Correct pairs"],
      ["passedEdits", "Correct edits"],
      ["complete", "Complete behaviors"],
    ]) {
      delta[key] = current[key] - previous[key];
      if (delta[key] < 0) reasons.push(`${label} fell from ${previous[key]} to ${current[key]}`);
    }
  }
  return {
    status: reasons.length ? "fail" : "pass",
    minPairs: minPairs ?? null,
    baseline: baseline ? { build: baseline.build, overall: baseline.overall } : null,
    delta,
    reasons,
  };
}

export function grade(frozen, expected, predictions, options = {}) {
  assert.equal(hash(frozen), digest.parse(expected), "Frozen benchmark digest mismatch");
  const plan = prepare(frozen.study);
  verifyRuns(frozen.runs, frozen.study.cases);
  const policy = z
    .strictObject({
      minPairs: z
        .int()
        .min(0)
        .max(plan.packet.length / 2)
        .optional(),
      baseline: prediction.optional(),
    })
    .parse(options);
  const report = scorePredictions(plan, prediction.parse(predictions));
  // Regrade both sets against the same frozen cases, including ID and coverage checks.
  const baseline = policy.baseline && scorePredictions(plan, policy.baseline);
  return { frozen: expected, ...report, gate: evaluateGate(report.overall, baseline, policy.minPairs) };
}

function fingerprint(root) {
  const paths = readdirSync(root, { recursive: true })
    .filter((p) => p.endsWith(".js"))
    .sort();
  return hash(paths.map((p) => [p.replaceAll("\\", "/"), hash(readFileSync(join(root, p), "utf8"))]));
}

if (import.meta.main) {
  const [, , command, input, arg, output, pin, ...extra] = process.argv;
  if (command === "predict") {
    assert(
      input && arg && pin === undefined && !extra.length,
      "Usage: node scripts/benchmark-preservation.mjs predict PACKET.json NEW_RESULT.json [DIST]",
    );
    const root = resolve(output ?? "dist", "src");
    const build = fingerprint(root);
    const { checkEvidence } = await import(pathToFileURL(join(root, "evidence/check.js")).href);
    const result = classify(read(input), checkEvidence, build);
    assert.equal(fingerprint(root), build, "Detector changed during scoring");
    save(arg, result);
    console.log(result.results.length, "predictions written. Build", build);
  } else {
    assert(
      command === "score" && input && arg && output && pin,
      "Usage: node scripts/benchmark-preservation.mjs score FROZEN.json PREDICTIONS.json NEW_REPORT.json FROZEN_DIGEST [--baseline PREDICTIONS.json] [--min-pairs N]",
    );
    const { values } = parseArgs({
      args: extra,
      options: {
        baseline: { type: "string", multiple: true },
        "min-pairs": { type: "string", multiple: true },
      },
    });
    for (const args of Object.values(values)) assert.equal(args.length, 1, "Repeated score option");
    const minimum = values["min-pairs"]?.[0];
    assert(minimum === undefined || /^\d+$/.test(minimum), "--min-pairs requires a whole number");
    const report = grade(read(input), pin, read(arg), {
      baseline: values.baseline && read(values.baseline[0]),
      minPairs: minimum === undefined ? undefined : Number(minimum),
    });
    save(output, report);
    const { overall: s, gate } = report;
    const percent = (rate) => (100 * rate).toFixed(1) + "%";
    console.log(
      `SCORE  ${s.passedPairs}/${s.pairs} pairs passed (${percent(s.pairPassRate)}), ` +
        `${s.complete}/${s.behaviors} behaviors passed under both titles (${percent(s.behaviorPassRate)})`,
    );
    console.log(
      `${s.passedEdits}/${s.edits} edits passed (${percent(s.editAccuracy)}), ${s.failedEdits} failed. ` +
        `False positives ${s.falsePositives}, false negatives ${s.falseNegatives}, incomplete ${s.incomplete}`,
    );
    if (gate) {
      if (gate.delta) {
        const { passedPairs, passedEdits, complete } = gate.delta;
        const signed = (n) => (n > 0 ? "+" : "") + n;
        console.log(
          `Change from baseline in correct pairs ${signed(passedPairs)}, ` +
            `correct edits ${signed(passedEdits)}, complete behaviors ${signed(complete)}`,
        );
      }
      if (gate.minPairs !== null) console.log("Minimum pairs required", gate.minPairs);
      console.log("Gate", gate.status.toUpperCase());
      for (const reason of gate.reasons) console.log(reason);
      if (gate.status === "fail") process.exitCode = 1;
    }
  }
}
