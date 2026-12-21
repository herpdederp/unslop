// Retrospective replay of the frozen public follow-up study. Inputs to the
// CLI are reviewed PR rows, never the larger unreviewed matching pool.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { holdout } from "../dist/src/audit/holdout.js";

const day = 86400;
const horizon = 30 * day;
const end = Date.parse("2026-11-16T00:00:00Z") / 1000;
const outcomes = ["product", "defect"];
const rows = z.array(
  z
    .object({
      repo: z.string().trim().min(1).toLowerCase(),
      commit: z.string().regex(/^[a-f0-9]{40}$/),
      pr: z.int().positive(),
      at: z.iso.datetime(),
      files: z.int().positive(),
      testFiles: z.int().nonnegative(),
      blocking: z.enum(["weakening", "noBlocking", "otherBlocking"]),
      observed: z.array(z.enum(["product", "buildTest", "defect"])),
    })
    .refine(
      (r) =>
        r.testFiles <= r.files &&
        Date.parse(r.at) >= Date.parse("2026-07-01T00:00:00Z") &&
        Date.parse(r.at) < end * 1000 &&
        r.observed.includes("defect") ===
          (r.observed.includes("product") || r.observed.includes("buildTest")),
    ),
);

function compare(sample, days) {
  const split = end - days * day;
  const h = holdout(sample, split, horizon, outcomes, ["weakening"]);
  const result = h.endpoints.product.sizeOnly.signals[0];
  return {
    split: new Date(split * 1000).toISOString(),
    days,
    train: h.train.total,
    trainSelectedByMatching: sample.filter((r) => r.selected && r.time + horizon < split).length,
    purged: h.purged,
    test: h.test.total,
    testSelectedByMatching: sample.filter((r) => r.selected && r.time >= split).length,
    status: result.status,
    flagged: result.flagged,
    unflagged: result.unflagged,
    scores: Object.fromEntries(
      outcomes.map((id) => {
        const { trainPositive, testPositive, sizeOnly } = h.endpoints[id];
        const { withSignal, gain } = sizeOnly.signals[0];
        return [
          id,
          { trainPositive, testPositive, sizeOnly: sizeOnly.brier, withWeakening: withSignal, gain },
        ];
      }),
    ),
  };
}

function byProject(sample) {
  // Try every midnight within the archive for sensitivity. No outcome
  // selects the main cutoff, and overlapping windows are never pooled.
  const earliest = Math.min(...sample.map((r) => r.time));
  const supported = [];
  const withheld = { insufficient: 0, incomparable: 0 };
  for (let days = 1; end - days * day >= earliest; days++) {
    const r = compare(sample, days);
    if (r.status === "estimated") supported.push(r);
    else withheld[r.status]++;
  }
  return {
    total: sample.length,
    selectedByMatching: sample.filter((r) => r.selected).length,
    lastWeek: compare(sample, 7),
    originalOnly: compare(
      sample.filter((r) => !r.selected),
      7,
    ),
    testEditsWithoutOtherBlockers: compare(
      sample.filter((r) => r.testEdit && r.blocking !== "otherBlocking"),
      7,
    ),
    sensitivity: { supported, withheld },
  };
}

export function retrospective(original, selected) {
  const projects = new Map(),
    seen = new Set(),
    prs = new Set();
  for (const [input, matched] of [
    [original, false],
    [selected, true],
  ]) {
    for (const r of rows.parse(input)) {
      const pr = r.repo + "#" + r.pr;
      if (seen.has(r.commit) || prs.has(pr)) throw new Error("Duplicate PR or commit");
      prs.add(pr);
      seen.add(r.commit);
      if (!projects.has(r.repo)) projects.set(r.repo, []);
      projects.get(r.repo).push({
        time: Date.parse(r.at) / 1000,
        paths: r.files,
        selected: matched,
        testEdit: r.testFiles > 0,
        blocking: r.blocking,
        signals: r.blocking === "weakening" ? ["weakening"] : [],
        validation: "unknown",
        observed: r.observed,
        known: r.observed.includes("defect"),
      });
    }
  }
  return {
    original: original.length,
    selectedByMatching: selected.length,
    followUpDays: horizon / day,
    validation: "unknown",
    endpoint: "Documented events only. Silence leaves actual defect status unknown.",
    projects: Object.fromEntries(
      [...projects.keys()]
        .sort()
        .map((repo) => [repo, byProject(projects.get(repo).sort((a, b) => a.time - b.time))]),
    ),
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { input: { type: "string" } } });
    if (!values.input) throw new Error("Supply --input DIR with the frozen study archive.");
    function read(name, digest) {
      const raw = readFileSync(join(values.input, name));
      if (createHash("sha256").update(raw).digest("hex") !== digest)
        throw new Error("Wrong study input for " + name);
      return JSON.parse(raw);
    }
    const original = read(
      "original-rows.json",
      "71ece748196a88602fd746b8106c842fd0c67fe6db0c1313a4315b4a0ac68f6d",
    );
    const selected = read(
      "reviewed.json",
      "1919b07a10e303318eb0d01334e81b5466bb1c2bc53bf33f7b5795d4b80bfa79",
    );
    console.log(JSON.stringify(retrospective(original, selected), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
