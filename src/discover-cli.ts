import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { distinct, LineError, requireThat } from "./core.js";
import { annotate, llmMode, readNotes, type Notes } from "./discovery/assist.js";
import { engine, engines, readReceipt, settings } from "./discovery/model.js";
import { discover } from "./discovery/scan.js";
import { verifyModules } from "./discovery/verify.js";
import { html, summary } from "./discovery/report.js";

const usage = `unslop discover [--repo DIR] [--head REV] [--scope PATH ...] [--engine NAME ...]
  [--execute] [--cases 40] [--max-functions 5000] [--seed 42] [--timeout-ms 500] [--no-examples]
  [--mutations 12] [--cross-scope] [--full-modules]
  [--out NEW.json] [--html NEW.html] [--top 5] [--json] [--llm off]
unslop discover --input REPORT [--read-notes FILE] [--html NEW.html] [--top 5] [--json]
unslop discover --replay --input REPORT [--repo DIR] [--execute]
unslop discover --check-modules NEW.json --execute [--repo DIR] [--deps DIR] [--scratch DIR]
  Check up to ten prioritized exported pairs and routes against complete trusted modules with Vitest 4.
  Supply either --out NEW.json for a fresh run or --input REPORT for an existing scan.
  Engines: invariant, flow, differential, property, metamorphic, state.
  Only committed production JS/TS at HEAD by default. Repeat --scope for repo-relative files or directories.
  Static analysis runs by default. --execute runs generated examples on trusted local code.
  --no-examples skips reading literal examples from committed tests. No test modules are executed.
  --mutations 0..128 extra cases per property target guided by coverage. Use 0 for measurement only.
  --cross-scope resolves bounded local dependencies outside --scope without adding scan targets.
  --full-modules enables fallback to complete local modules including trusted initialization code.
  The child limits resources. Use an isolated machine for untrusted repositories.
  --cases 4..256, --max-functions 1..10000, --timeout-ms 50..5000 per job.
  Results are review leads. Missed coverage is reported separately.

Optional LLM notes (off by default, requires a trusted Node adapter):
  --llm assist --adapter FILE.mjs --model NAME --notes NEW.json [--top 1..20]
    Annotate the top findings after saving --out, or supply a saved --input.
  --llm follow-up --input REPORT --id ID ... --adapter FILE.mjs --model NAME --notes NEW.json
    Annotate specific saved findings by unique ID prefix of at least eight digits.
  Only selected findings go to the adapter. Notes never change the report or its ranking.`;
const str = { type: "string" } as const;
const many = { type: "string", multiple: true } as const;
const flag = { type: "boolean" } as const;
const options = {
  help: { ...flag, short: "h" } as const,
  repo: str,
  head: str,
  scope: many,
  engine: many,
  execute: flag,
  "no-examples": flag,
  "cross-scope": flag,
  "full-modules": flag,
  mutations: str,
  "check-modules": str,
  deps: str,
  scratch: str,
  cases: str,
  "max-functions": str,
  seed: str,
  "timeout-ms": str,
  out: str,
  html: str,
  top: str,
  json: flag,
  llm: str,
  adapter: str,
  model: str,
  notes: str,
  "read-notes": str,
  input: str,
  replay: flag,
  id: many,
};
function read(path: string): unknown {
  const s = statSync(path);
  requireThat(s.isFile() && s.size <= 128 * 1024 * 1024, "invalid-or-large-input-file");
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
function write(file: string, text: string) {
  writeFileSync(file, text, { flag: "wx", mode: 0o600 });
}
const serialize = (o: unknown) => JSON.stringify(o, null, 2) + "\n";
export function discoverMain(args: string[]) {
  try {
    const { values: v, tokens } = parseArgs({ args, options, tokens: true });
    if (v.help) return console.log(usage);
    const flags = tokens.flatMap((t) =>
      t.kind === "option" && !["scope", "engine", "id"].includes(t.name) ? [t.name] : [],
    );
    requireThat(distinct(flags), "repeated-option");
    const mode = llmMode.parse(v.llm ?? "off");
    const top = z
      .int()
      .min(1)
      .max(mode === "assist" ? 20 : 1000)
      .parse(Number(v.top ?? 5));
    if (mode === "off")
      requireThat(
        !(v.adapter !== undefined || v.model !== undefined || v.notes !== undefined || v.id),
        "llm-disabled",
      );
    else {
      requireThat(
        v.adapter && v.model && v.notes && !v["read-notes"] && (v.out || v.input),
        "model-needs-adapter-model-notes-and-report",
      );
      if (mode === "assist") requireThat(!v.id, "use-follow-up-to-select-ids");
      else requireThat(v.input && v.id?.length, "follow-up-needs-input-and-id");
    }
    requireThat(!v["read-notes"] || v.input, "notes-need-report");
    requireThat(!v.replay || (v.input && mode === "off"), "replay-needs-input-and-llm-off");
    requireThat(
      !v["check-modules"] || ((v.input || v.out) && v.execute && mode === "off"),
      "module-check-needs-report-execute-and-llm-off",
    );
    requireThat(v["check-modules"] || (!v.deps && !v.scratch), "deps-and-scratch-require-module-check");
    if (v.input) {
      requireThat(
        !v.out &&
          !v.scope &&
          !v.engine &&
          [
            v.head,
            v.seed,
            v.cases,
            v["max-functions"],
            v["timeout-ms"],
            v["no-examples"],
            v["full-modules"],
            v["cross-scope"],
            v.mutations,
          ].every((x) => x === undefined) &&
          (v.replay || v["check-modules"] || (!v.repo && !v.execute)),
        "saved-report-options",
      );
    }
    const paths = [v.out, v.html, v.notes, v["check-modules"]].filter((p): p is string => p !== undefined);
    requireThat(
      distinct(paths.map((p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p)))),
      "distinct-output-files-required",
    );
    for (const path of paths)
      requireThat(path && !lstatSync(path, { throwIfNoEntry: false }), "output-exists");
    const dir = resolve(v.repo ?? ".");
    const config = settings.omit({ head: true }).parse({
      scope: v.scope ?? [],
      engines: v.engine?.map((e) => engine.parse(e)) ?? [...engines],
      execute: v.execute ?? false,
      examples: !v["no-examples"],
      fullModules: !!v["full-modules"],
      crossScope: !!v["cross-scope"],
      mutations: Number(v.mutations ?? 12),
      cases: Number(v.cases ?? 40),
      seed: Number(v.seed ?? 42),
      maxFunctions: Number(v["max-functions"] ?? 5000),
      timeoutMs: Number(v["timeout-ms"] ?? 500),
    });
    requireThat(distinct(config.engines) && distinct(config.scope), "repeated-scope-or-engine");
    const report = v.input ? readReceipt(read(v.input)) : discover(dir, v.head ?? "HEAD", config);
    if (v.replay) {
      requireThat(report.settings.execute === !!v.execute, "match-original-execute-flag");
      const { head, ...original } = report.settings;
      const rerun = discover(dir, head, original);
      requireThat(rerun.fingerprint === report.fingerprint, "discovery-replay-mismatch");
    }
    // Persist first. An adapter failure must never lose or edit the run.
    if (v.out) write(v.out, serialize(report));
    let checks: ReturnType<typeof verifyModules> | undefined;
    if (v["check-modules"]) {
      checks = verifyModules(report, dir, v.deps, v.scratch);
      write(v["check-modules"], serialize(checks));
      if (!v.json)
        console.log(
          "Full modules reproduced " +
            checks.checks.filter((c) => c.verdict !== "inconclusive").length +
            " of " +
            checks.checks.length +
            " checked findings · " +
            checks.eligible +
            " eligible findings.",
        );
    }
    let notes: Notes | undefined;
    if (mode === "assist" && !report.findings.length) {
      if (!v.json) console.log("No findings to annotate. The LLM adapter did not run.");
    } else if (mode !== "off") {
      notes = annotate(report, { mode, top, ids: v.id ?? [], model: v.model!, adapter: v.adapter! });
      write(v.notes!, serialize(notes));
    } else if (v["read-notes"]) notes = readNotes(read(v["read-notes"]), report);
    if (v.html) write(v.html, html(report, notes, checks));
    if (v.json) return console.log(JSON.stringify(report));
    if (v.replay) console.log("Exact discovery replay matched.");
    console.log(summary(report, top, notes));
  } catch (error) {
    const code =
      error instanceof LineError
        ? error.code
        : error instanceof z.ZodError
          ? "invalid-input"
          : error instanceof SyntaxError
            ? "invalid-json"
            : ((error as NodeJS.ErrnoException).code ?? "discovery-failed");
    const issues =
      error instanceof z.ZodError
        ? error.issues.slice(0, 6).map((i) => ({ path: i.path, code: i.code }))
        : undefined;
    console.error(JSON.stringify({ error: code, issues, help: "unslop discover --help" }));
    process.exitCode = 2;
  }
}
if (import.meta.main) discoverMain(process.argv.slice(2));
