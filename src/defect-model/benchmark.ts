import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { samples } from "./cache.js";
import { horizon, project } from "./cohort.js";
import type { Sample } from "./evaluate.js";
import { development, temporal, second, third, fourth, fifth, testProject, type Run } from "./studies.js";
import { prepareIntent } from "./rank-intent.js";
import { prepare } from "./prepare.js";
import { traceProject, locationReport } from "./localization.js";
import { repairReport, type Links } from "./secondary.js";
import { summaries } from "./summary.js";

export const studies = [
  "development",
  "chronological",
  "openclaw",
  "ocWeeks",
  "openclaw2",
  "independent",
  "independent2",
  "validation",
  "validation2026",
  "confirmation",
  "confirmation2026",
  "panel",
  "panel2026",
  "replication",
  "replication2026",
] as const;
export type Study = (typeof studies)[number];
export type Options = {
  repos: string;
  cache: string;
  out: string;
  study: Study | "all";
  repairs?: boolean;
};

function read(path: string | URL): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function fixtures(suffix: string) {
  const pins = z
    .array(project)
    .nonempty()
    .parse(read(new URL("../../../benchmarks/defects" + suffix + ".json", import.meta.url)));
  if (new Set(pins.map((p) => p.repo)).size !== pins.length) throw new Error("Repeated fixture project");
  return pins;
}

export function experiment(
  name: Study,
  dev: Sample[],
  reserve: Sample[],
  test: Sample[],
  extra: Sample[] = [],
): Iterable<Run> {
  switch (name) {
    case "development":
      return development(dev, reserve);
    case "chronological":
      return temporal(dev, dev);
    case "ocWeeks":
      return temporal(dev, test);
    case "openclaw":
    case "independent":
      return [testProject(dev, test, name)];
    case "openclaw2":
    case "independent2":
      return [testProject(dev.concat(reserve), test, name, second)];
    case "validation":
    case "validation2026":
    case "confirmation":
    case "confirmation2026":
    case "replication":
    case "replication2026":
    case "panel":
    case "panel2026": {
      const inputs = dev.concat(reserve, extra);
      const cutoff = Date.parse("2026-01-01T00:00:00Z");
      const dated = name.endsWith("2026");
      return [
        testProject(
          dated ? inputs.filter((r) => r.label.time + horizon < cutoff) : inputs,
          dated ? test.filter((r) => r.label.time >= cutoff) : test,
          name,
          name.startsWith("panel") || name.startsWith("replication")
            ? fifth
            : name.startsWith("confirmation")
              ? fourth
              : third,
        ),
      ];
    }
  }
}

// Never check out the benchmark projects or run any of their package scripts.
// Pin and validate every first-parent cohort even on a warm feature cache.
export async function benchmark(options: Options) {
  const repos = z.record(z.string(), z.string().min(1)).parse(read(options.repos));
  const main = fixtures("");
  const todo = options.study === "all" ? [...studies] : [options.study];
  const repairStudies = new Set(["independent2", "validation", "confirmation", "panel", "replication"]);
  if (options.repairs && !todo.some((n) => repairStudies.has(n)))
    throw new Error("--repairs requires independent2, validation, confirmation, panel, replication or all");
  mkdirSync(options.out, { recursive: true });
  // Later studies have no TF-IDF models. Keep the measured scalars,
  // without keeping tens of thousands of sparse documents in memory.
  function releaseGrams(rows: Sample[]) {
    for (const { tokens } of rows) tokens.bpe = tokens.syntax = new Uint32Array();
  }
  const confirmation = todo.filter((n) => n.startsWith("confirmation"));
  const panel = todo.filter((n) => n.startsWith("panel"));
  const replication = todo.filter((n) => n.startsWith("replication"));
  const needContext = !!(panel.length || replication.length);
  async function load(pins: typeof main, compact = false, context = needContext, withIntent = false) {
    const result: Sample[] = [];
    for (const pin of pins) {
      const repo = repos[pin.repo];
      if (!repo) throw new Error("Repository location required for " + pin.repo);
      const rows = await samples(repo, pin, options.cache);
      if (compact) releaseGrams(rows);
      if ((confirmation.length || context) && !pin.selection.openclaw)
        prepare(repo, pin, options.cache, rows, context);
      if (withIntent) prepareIntent(repo, rows);
      const partial = rows.filter((r) => r.evidence.partialImports || r.evidence.incomplete).length;
      console.error(pin.repo, rows.length, "landings,", partial, "incomplete detector analyses");
      result.push(...rows);
    }
    return result;
  }
  const compact = todo.every((n) => /^(validation|confirmation|panel|replication)/.test(n));
  const dev = await load(
    main.filter((p) => !p.selection.openclaw),
    compact,
  );
  const reserve =
    confirmation.length ||
    needContext ||
    todo.some((n) => n === "development" || n.endsWith("2") || n.startsWith("validation"))
      ? await load(fixtures("-reserve"), compact)
      : [];
  async function run(name: Study, test: Sample[], extra: Sample[] = []) {
    const runs: Run[] = [];
    for (const r of experiment(name, dev, reserve, test, extra)) {
      console.error(
        name,
        r.name,
        r.training,
        "train,",
        r.rows.length,
        "test,",
        r.duplicatePatches,
        "duplicate patches removed",
      );
      runs.push(r);
    }
    const reports = summaries(name, runs);
    if (runs.length === 1 && runs[0]!.model)
      writeFileSync(
        join(options.out, name + "-model.json"),
        JSON.stringify(runs[0]!.model, null, 2) + "\n",
      );
    writeFileSync(join(options.out, name + ".json.gz"), gzipSync(JSON.stringify(runs) + "\n"));
    if (options.repairs && repairStudies.has(name)) {
      const cohortName = name === "independent2" ? "independent" : name;
      const links: Links = { exposed: [], events: [] };
      const traces = [];
      for (const pin of fixtures("-" + cohortName)) {
        const { links: part, ...trace } = traceProject(repos[pin.repo]!, pin);
        links.exposed.push(...part.exposed);
        links.events.push(...part.events);
        traces.push(trace);
      }
      const lineReport = locationReport(traces.flatMap((t) => t.trials));
      writeFileSync(
        join(options.out, name + "-locations.json.gz"),
        gzipSync(JSON.stringify(traces) + "\n"),
      );
      writeFileSync(
        join(options.out, name + "-locations-summary.json"),
        JSON.stringify({ ...lineReport, flow: traces.map((t) => t.flow) }, null, 2) + "\n",
      );
      const report = repairReport(
        runs.flatMap((r) => r.rows),
        links,
        reports[name]!.overall.reference,
      );
      writeFileSync(join(options.out, cohortName + "-repairs.json"), JSON.stringify(links) + "\n");
      writeFileSync(
        join(options.out, name + "-repairs-summary.json"),
        JSON.stringify(report, null, 2) + "\n",
      );
    }
    for (const [part, report] of Object.entries(reports)) {
      writeFileSync(join(options.out, part + "-summary.json"), JSON.stringify(report, null, 2) + "\n");
      const { cases, methods, total } = report.overall;
      console.log(
        part,
        total,
        "landings,",
        cases,
        "documented cases,",
        methods.lines!.budgets["10"]!.n,
        "reviews",
      );
      for (const key of [
        "lines",
        "codeAdded",
        "primaryCharacters",
        "scope",
        "mass",
        "baseline",
        "addGrams",
        "detailed",
        "withLength",
        "withSymbols",
        "patterns",
        "areaTokens",
        "areaCharacters",
        "patternBase",
        "patternVolume",
        "patternModel",
        "activity",
        "activityChars",
        "changeBase",
        "changeTokens",
        "changeContext",
        "changeVolume",
        "changeModel",
        "changeFull",
        "editPriority",
        "editCharacters",
        "contextBase",
        "contextVolume",
        "contextEdits",
        "contextOnly",
        "intent",
        "intentChars",
        "intentCount",
        "intentSize",
        "intentPlain",
        "combined",
        "combinedChars",
        "contextModel",
        "contextFull",
      ]) {
        const m = methods[key];
        if (m) console.log(" ", key, m.budgets["10"]!.hits, "found, AP", m.ap?.toFixed(4));
      }
    }
  }
  const seen = new Set<string>();
  function disjoint(rows: Sample[]) {
    for (const { label } of rows) {
      if (seen.has(label.commit)) throw new Error("Cohorts overlap");
      seen.add(label.commit);
    }
  }
  disjoint(dev);
  disjoint(reserve);
  for (const name of todo.filter((n) => n === "development" || n === "chronological")) await run(name, []);
  const oc = todo.filter((n) => n.startsWith("openclaw") || n === "ocWeeks");
  if (oc.length) {
    const test = await load(main.filter((p) => p.selection.openclaw));
    disjoint(test);
    for (const name of oc) await run(name, test);
  }
  const independent = todo.filter((n) => n.startsWith("independent"));
  const validation = todo.filter((n) => n.startsWith("validation"));
  if (!independent.length && !validation.length && !confirmation.length && !needContext) return;
  const six = await load(fixtures("-independent"), !independent.length);
  disjoint(six);
  for (const name of independent) await run(name, six);
  if (!validation.length && !confirmation.length && !needContext) return;
  for (const rows of [dev, reserve, six]) releaseGrams(rows);
  const test = await load(fixtures("-validation"), true);
  disjoint(test);
  for (const name of validation) await run(name, test, six);
  // Later studies train on the same 27 projects. Never include a
  // confirmation row in the training set for the panel.
  if (confirmation.length) {
    const last = await load(fixtures("-confirmation"), true, false);
    disjoint(last);
    for (const name of confirmation) await run(name, last, six.concat(test));
  }
  if (panel.length) {
    const fresh = await load(fixtures("-panel"), true);
    disjoint(fresh);
    for (const name of panel) await run(name, fresh, six.concat(test));
  }
  if (replication.length) {
    const fresh = await load(fixtures("-replication"), true, true, true);
    disjoint(fresh);
    for (const name of replication) await run(name, fresh, six.concat(test));
  }
}
