// Run an additional experiment without changing the earlier locked experiments.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { samples } from "../cache.js";
import { horizon, project } from "../cohort.js";
import type { Sample } from "../evaluate.js";
import { prepare } from "../prepare.js";
import { prepareIntent } from "../rank-intent.js";
import { fourth, testProject } from "../studies.js";
import { reportStudy } from "../summary.js";
import { workChecks } from "./effort.js";

const read = (p: string | URL): unknown => JSON.parse(readFileSync(p, "utf8"));
const pins = (suffix: string) =>
  z
    .array(project)
    .nonempty()
    .parse(read(new URL("../../../../benchmarks/defects" + suffix + ".json", import.meta.url)));

async function run(args: string[]) {
  const [paths, output = "reports/token-defects", cache = ".work/token-cache"] = args;
  if (!paths || args.length > 3)
    throw new Error("Use npm run workload:tokens -- repos.json [report-dir] [cache-dir]");
  const repos = z.record(z.string(), z.string().min(1)).parse(read(paths));
  const fixed = new Set<string>();
  const seen = new Set<string>();
  async function load(suffix: string, final = false) {
    const result: Sample[] = [];
    for (const pin of pins(suffix)) {
      if (pin.selection.openclaw) continue;
      const dir = repos[pin.repo];
      if (!dir) throw new Error("Repository location required for " + pin.repo);
      const data = await samples(dir, pin, cache);
      for (const { tokens, label } of data) {
        if (seen.has(label.commit)) throw new Error("Repeated commit " + label.commit);
        seen.add(label.commit);
        tokens.bpe = tokens.syntax = new Uint32Array();
        if (final && label.sources.some((x) => !x.startsWith("issues/"))) fixed.add(label.commit);
      }
      prepare(dir, pin, cache, data, false);
      if (final) prepareIntent(dir, data);
      console.error(pin.repo, data.length, final ? "test" : "train");
      result.push(...data);
    }
    return result;
  }
  const dev: Sample[] = [];
  for (const suffix of ["", "-reserve", "-independent", "-validation"]) dev.push(...(await load(suffix)));
  const test = await load("-overflow", true);
  const cutoff = Date.parse("2026-01-01T00:00:00Z");
  mkdirSync(output, { recursive: true });
  for (const dated of [false, true]) {
    const name = dated ? "overflow2026" : "overflow";
    const fold = testProject(
      dated ? dev.filter((r) => r.label.time + horizon < cutoff) : dev,
      dated ? test.filter((r) => r.label.time >= cutoff) : test,
      name,
      fourth,
    );
    const summary = reportStudy([fold], "intentChars", false);
    const costs = workChecks(fold.rows, fixed);
    const save = (part: string, payload: unknown) =>
      writeFileSync(join(output, name + part + ".json"), JSON.stringify(payload, null, 2) + "\n");
    writeFileSync(join(output, name + ".json.gz"), gzipSync(JSON.stringify([fold]) + "\n"));
    save("-summary", summary);
    save("-workload", costs);
    console.log(
      name,
      summary.overall.total,
      "changes,",
      summary.overall.cases,
      "linked,",
      costs.overall.methods.intentChars?.saved,
    );
  }
}
if (import.meta.main)
  run(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Workload analysis failed");
    process.exitCode = 1;
  });
