import { lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { hash, LineError, requireThat } from "./core.js";
import { project } from "./review/project.js";
import { behavior, type RunOptions } from "./review/behavior.js";
import { contracts } from "./review/contracts.js";
import { faultInput } from "./review/faults.js";
import { gaps } from "./review/gaps.js";
import { queue } from "./review/queue.js";
import { failureText, runtime, vitestRunner } from "./review/runner.js";
import { compare, worksheet } from "./study/compare.js";
import { assignments, prepare, readTrial } from "./study/trial.js";
import { runAdapter } from "./study/adapter.js";
import { blind, scoreTrial } from "./study/score.js";

const shared = [
  "  [--repo DIR] [--base REV] [--head REV] [--file TEST ...] [--target SOURCE ...]",
  "  [--faults FILE] [--limit 0..32] [--fault-id SHA256] [--json] [--out FILE]",
  "  [--execute [--deps DIR] [--scratch DIR] [--timeout-ms 20000] [--time-budget-ms N]]",
  "The default compares HEAD with the working tree and only plans tests.",
  "--execute runs trusted code locally with installed Vitest 4. It is not a sandbox.",
  "Repeated --file limits execution to the named test files. Paths are repository relative.",
];
const help: Record<string, string[]> = {
  behavior: ["unslop behavior", ...shared],
  gaps: ["unslop gaps [--contracts FILE] [--case GENERATED_ID ...] [--write-tests DIR]", ...shared],
  review: [
    "unslop review [--input AUDIT_OR_EVIDENCE.json] [--repo DIR] [--base REV] [--head REV]",
    "  [--behavior FILE] [--gaps FILE] [--top 3..5] [--json] [--out FILE]",
    "Omit saved reports to review the working tree. Supply --repo to inspect saved audit lines.",
    "Use review --execute [--contracts FILE] for one trusted local pass with embedded reports.",
    ...shared,
  ],
  compare: [
    "unslop compare --input LEDGER.json [--behavior FILE ...] [--out FILE]",
    "unslop compare template --input AUDIT.json --repository NAME --as-of TIMESTAMP [--out FILE]",
    "Use --json for full details. A template requires independent outcome and cost records.",
  ],
  experiment: [
    "unslop experiment prepare --input MANIFEST --behavior FILE ... --out PRIVATE_PLAN",
    "unslop experiment packets --plan PRIVATE_PLAN --out NEW_DIRECTORY",
    "unslop experiment run --plan PRIVATE_PLAN --adapter TRUSTED.mjs --execute --out REVIEWS",
    "unslop experiment blind --plan PRIVATE_PLAN --reviews REVIEWS --out JUDGMENTS",
    "unslop experiment score --plan PRIVATE_PLAN --reviews REVIEWS --judgments FILE [--judgments FILE] [--out FILE] [--json]",
    "Send reviewers only their individual packets. Keep the plan and review mapping private.",
  ],
};
const string = { type: "string" } as const;
const many = { type: "string", multiple: true } as const;
const flag = { type: "boolean" } as const;
const options = {
  help: { ...flag, short: "h" } as const,
  repo: string,
  base: string,
  head: string,
  file: many,
  target: many,
  faults: string,
  limit: string,
  "fault-id": string,
  json: flag,
  out: string,
  execute: flag,
  deps: string,
  scratch: string,
  "timeout-ms": string,
  "time-budget-ms": string,
  contracts: string,
  case: many,
  "write-tests": string,
  input: string,
  behavior: many,
  gaps: string,
  top: string,
  repository: string,
  "as-of": string,
  plan: string,
  reviews: string,
  judgments: many,
  adapter: string,
};
function needed(value: string | undefined, name: string) {
  requireThat(value, "missing-" + name);
  return value;
}
function read(path: string): unknown {
  const stat = statSync(path);
  requireThat(stat.isFile() && stat.size <= 128 * 1024 * 1024, "invalid-or-large-input-file");
  return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
}
const output = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const write = (path: string, value: string) => writeFileSync(path, value, { flag: "wx", mode: 0o600 });
const fresh = (path: string) => mkdirSync(path, { mode: 0o700 });
function clean(text: string) {
  return text.replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, " ").slice(0, 500);
}

type Result = ReturnType<typeof behavior> | ReturnType<typeof gaps>;
function runText(r: Result) {
  const lines = [
    r.base + " → " + r.head,
    "Test files selected  " +
      r.selection.selected.length +
      "   Production targets  " +
      r.targets.length +
      "   Additional tests outside selection  " +
      r.selection.unselected.length,
    ...r.selection.selected.map((path) => "  " + clean(path)),
  ];
  if (r.omitted.length || r.selection.unscanned.length)
    lines.push(
      "Incomplete scope. " +
        r.omitted.length +
        " files omitted and " +
        r.selection.unscanned.length +
        " test files unscanned.",
    );
  if (r.kind === "unslop-behavior-v1") {
    if (r.mixedSupport?.length)
      lines.push(
        "Cannot separate test data or assertions from production code in " +
          r.mixedSupport.map(clean).join(", ") +
          ".",
      );
    const findings = r.evidence.findings.filter(
      (f) => f.severity === "blocking" || f.kind === "setup-exits-zero" || f.kind === "snapshot",
    );
    if (findings.length) lines.push("Static evidence");
    for (const f of findings.slice(0, 10))
      lines.push(
        "  " +
          clean(f.kind) +
          " · " +
          clean(f.path) +
          (f.line ? ":" + f.line : "") +
          " · " +
          clean(f.review?.reason ?? f.instruction),
      );
    if (findings.length > 10) lines.push("  " + (findings.length - 10) + " more signals in --json.");
    if (r.evidence.counts.partialImportTargets?.length)
      lines.push(
        "  Test dependencies could not be resolved completely. Check the affected files manually.",
      );
    if (!r.selection.selected.length && r.evidence.findings.some((f) => f.kind === "snapshot"))
      lines.push("No owning test selected. Snapshot replay is unavailable.");
  }
  if (r.kind === "unslop-gaps-v1") {
    const questions = new Set<string>();
    const distinct = r.hints.filter((h) => {
      if (questions.has(h.question)) return false;
      questions.add(h.question);
      return true;
    });
    lines.push(r.probes.length + " generated cases and " + distinct.length + " questions for review.");
    for (const h of distinct.slice(0, 5))
      lines.push(clean(h.path) + ":" + h.line + "  " + clean(h.question));
  }
  const m = r.completion;
  lines.push(
    "Mutation analysis  " +
      m.status +
      " · " +
      m.eligible +
      " eligible · " +
      m.selected +
      " selected · " +
      m.omitted +
      " omitted · " +
      m.attempted +
      " attempted · " +
      m.conclusive +
      " conclusive · " +
      m.pending +
      " pending",
  );
  if (m.reasons.length) lines.push("  " + m.reasons.join(", "));
  if (r.state === "plan") {
    lines.push("Plan only. Use --execute for trusted local code.");
    for (const f of r.faults)
      lines.push(clean(f.path) + ":" + f.line + "  " + clean(f.from) + " → " + clean(f.to) + "  " + f.id);
    return lines.join("\n");
  }
  if (r.kind === "unslop-behavior-v1") {
    lines.push("Old and new tests against both implementations  " + r.transition);
    for (const [key, value] of Object.entries(r.matrix)) {
      lines.push("  " + key + "  " + value.status + "  " + (value.reason ?? value.count));
      for (const witness of value.failures.slice(0, 2))
        lines.push("    " + clean(witness.name) + "  " + clean(failureText(witness)));
    }
  } else {
    lines.push("Existing suite  " + r.existing.status + "  " + (r.existing.reason ?? r.existing.count));
    for (const c of r.checks)
      lines.push(c.id + "  " + c.result + "  " + clean(c.after ? failureText(c.after) : ""));
    if (r.headRun.status === "unknown") lines.push("Generated suite  " + r.headRun.reason);
  }
  for (const trial of r.trials) {
    const f = trial.fault;
    lines.push(
      trial.outcome +
        "  " +
        clean(f.path) +
        ":" +
        f.line +
        "  " +
        clean(f.from) +
        " → " +
        clean(f.to) +
        "  --fault-id " +
        f.id,
    );
    const run =
      "old" in trial
        ? trial.outcome === "gained"
          ? trial.next
          : trial.old
        : trial.outcome === "caught"
          ? trial.mutated
          : trial.challenged;
    for (const w of run.failures.slice(0, 2))
      lines.push("  " + clean(w.path) + ":" + w.line + "  " + clean(w.name) + "  " + clean(failureText(w)));
    if (trial.outcome === "inconclusive") {
      const why =
        "old" in trial
          ? (trial.old.reason ?? trial.next.reason)
          : (trial.mutated.reason ?? trial.challenged.reason);
      lines.push("  " + (why ?? "Different tests ran under the challenge."));
    }
  }
  return lines.join("\n");
}
function reviewText(q: ReturnType<typeof queue>) {
  const lines = [
    "Review priorities  " +
      q.items.length +
      "   Open static signals  " +
      q.counts.open +
      "   Uncertain  " +
      q.counts.uncertain +
      "   Omitted  " +
      q.counts.omitted,
  ];
  for (const warning of q.warnings) lines.push(clean(warning));
  if (q.items.some((item) => item.priority < 100))
    lines.push("Static leads need verification. Plan commands are relative to the reviewed repository.");
  for (const [i, item] of q.items.entries()) {
    lines.push(
      "",
      i + 1 + ". " + clean(item.title) + "  [" + clean(item.category) + "]",
      "   " + clean(item.path) + (item.line ? ":" + item.line : "") + "  " + item.commit.slice(0, 12),
      "   " + clean(item.why),
      "   " + clean(item.action),
    );
    if (item.evidence) lines.push("   " + clean(item.evidence));
    if (item.category === "coverage" && item.kinds.length) lines.push("   " + clean(item.kinds.join(", ")));
    if (item.assertion)
      lines.push(
        "   " + clean(item.assertion.path) + ":" + item.assertion.line + "  " + clean(item.assertion.text),
      );
    if (item.caseIds?.length) lines.push("   Generated cases  " + clean(item.caseIds.join(", ")));
    if (item.otherTests?.length)
      lines.push("   Possible replacement tests outside scope  " + clean(item.otherTests.join(", ")));
    if (item.faultIds.length) lines.push("   --fault-id " + item.faultIds[0]);
    if (item.plan?.every((arg) => /^[A-Za-z0-9._/-]+$/.test(arg)))
      lines.push("   unslop " + item.plan.join(" "));
  }
  lines.push("", "Use --json for all groups and the source report fingerprint.");
  return lines.join("\n");
}
function integer(value: string | undefined) {
  if (value === undefined) return;
  requireThat(/^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)), "expected-integer");
  return Number(value);
}

export function reviewMain(command: string, args: string[]) {
  const usage = help[command]?.join("\n");
  try {
    const { values: v, positionals } = parseArgs({ args, options, allowPositionals: true });
    if (v.help) return console.log(usage);
    for (const path of [v.out, v["write-tests"]])
      if (path !== undefined) {
        requireThat(path && !lstatSync(path, { throwIfNoEntry: false }), "output-already-exists");
      }
    const [action] = positionals;
    const allow = (names: string, actionRequired = false) => {
      const permitted = new Set(["out", "json", ...names.split(" ")]);
      requireThat(
        positionals.length === Number(actionRequired) && Object.keys(v).every((k) => permitted.has(k)),
        "unexpected-argument",
      );
    };
    function emit(value: unknown, summary?: string) {
      if (v.out) write(v.out, output(value));
      if (v.json || (!v.out && summary === undefined)) process.stdout.write(output(value));
      else if (summary !== undefined) console.log(summary);
      else console.log("Saved " + clean(v.out!));
    }
    if (command === "behavior" || command === "gaps" || (command === "review" && v.execute)) {
      allow(
        "repo base head file target faults limit fault-id execute deps scratch timeout-ms time-budget-ms" +
          (command === "gaps"
            ? " contracts case write-tests"
            : command === "review"
              ? " contracts top"
              : ""),
      );
      const p = project(v.repo ?? ".", v.base ?? "HEAD", v.head);
      const opts: RunOptions = {
        file: v.file,
        target: v.target,
        limit: integer(v.limit),
        only: hash.optional().parse(v["fault-id"]),
      };
      if (v.faults) opts.faults = z.array(faultInput).max(32).parse(read(v.faults));
      if (v.execute) {
        const rt = runtime(resolve(v.deps ?? p.repo)),
          timeout = integer(v["timeout-ms"]) ?? 20_000;
        const budget = integer(v["time-budget-ms"]);
        opts.execution = {
          identity: rt.identity,
          run: vitestRunner(rt, timeout, v.scratch),
          timeout,
          deadline: budget === undefined ? undefined : performance.now() + budget,
        };
      } else
        requireThat(
          !v.deps && !v.scratch && !v["timeout-ms"] && v["time-budget-ms"] === undefined,
          "execution-options-require-execute",
        );
      if (command === "review") {
        const requirements = v.contracts ? contracts.parse(read(v.contracts)) : undefined;
        const top = integer(v.top);
        requireThat(top === undefined || (top >= 3 && top <= 5), "top-must-be-three-to-five");
        opts.execution!.cache = new Map();
        let measured;
        try {
          measured = behavior(p, opts);
        } catch (error) {
          if (
            !(error instanceof LineError) ||
            error.code !== "no-tests-found-use-file" ||
            (!requirements && (opts.only || opts.faults || opts.target))
          )
            throw error;
        }
        const coverage = requirements ? gaps(p, { ...opts, contracts: requirements }) : undefined;
        const summary = queue({
          project: p,
          behavior: measured,
          gaps: coverage,
          top,
          noTests: !measured && !coverage,
        });
        return emit(summary, reviewText(summary));
      }
      const r =
        command === "behavior"
          ? behavior(p, opts)
          : gaps(p, {
              ...opts,
              cases: v.case,
              contracts: v.contracts ? contracts.parse(read(v.contracts)) : undefined,
            });
      if (r.kind === "unslop-gaps-v1" && v["write-tests"]) {
        requireThat(Object.keys(r.generated).length, "no-generated-tests");
        fresh(v["write-tests"]);
        for (const [path, content] of Object.entries(r.generated))
          write(join(v["write-tests"], path), content);
      }
      return emit(r, runText(r));
    }
    if (command === "review") {
      allow("repo base head input behavior gaps top");
      const live = !v.input && !v.behavior && !v.gaps;
      requireThat(
        (live || (!v.base && !v.head)) && (v.behavior?.length ?? 0) <= 1,
        "ambiguous-review-input",
      );
      const result = queue({
        project: live ? project(v.repo ?? ".", v.base ?? "HEAD", v.head) : undefined,
        repo: v.repo,
        input: v.input ? read(v.input) : undefined,
        behavior: v.behavior ? read(v.behavior[0]!) : undefined,
        gaps: v.gaps ? read(v.gaps) : undefined,
        top: integer(v.top),
      });
      return emit(result, reviewText(result));
    }
    if (command === "compare") {
      if (action === "template") {
        allow("input repository as-of", true);
        return emit(
          worksheet(
            read(needed(v.input, "input")),
            needed(v.repository, "repository"),
            needed(v["as-of"], "as-of"),
          ),
        );
      }
      allow("input behavior");
      return emit(compare(read(needed(v.input, "input")), v.behavior?.map(read)));
    }
    requireThat(command === "experiment", "unknown-command");
    if (action === "prepare") {
      allow("input behavior", true);
      needed(v.out, "out");
      return emit(prepare(read(needed(v.input, "input")), v.behavior?.map(read) ?? []));
    }
    const t = readTrial(read(needed(v.plan, "plan")));
    if (action === "packets") {
      allow("plan", true);
      const dir = needed(v.out, "out");
      fresh(dir);
      const jobs = assignments(t);
      for (const { packet } of jobs) write(join(dir, packet.job + ".json"), output(packet));
      write(
        join(dir, "reviews.template.json"),
        output({
          study: t.fingerprint,
          reviews: jobs.map(({ packet: p }) => ({
            job: p.job,
            packet: p.fingerprint,
            reviewer: null,
            session: null,
            model: p.model,
            tools: p.tools,
            isolated: null,
            seconds: null,
            usd: null,
            tokens: null,
            status: null,
            claims: [],
          })),
        }),
      );
      return console.log("Saved " + jobs.length + " packets. Distribute them individually.");
    }
    if (action === "run") {
      allow("plan adapter execute", true);
      requireThat(v.execute && v.out, "adapter-requires-execute-and-out");
      return emit(runAdapter(t, needed(v.adapter, "adapter")));
    }
    if (action === "blind") {
      allow("plan reviews", true);
      return emit(blind(t, read(needed(v.reviews, "reviews"))));
    }
    if (action === "score") {
      allow("plan reviews judgments", true);
      return emit(scoreTrial(t, read(needed(v.reviews, "reviews")), v.judgments?.map(read) ?? []));
    }
    requireThat(false, "unknown-experiment-action");
  } catch (error) {
    const code =
      error instanceof LineError
        ? error.code
        : error instanceof SyntaxError
          ? "invalid-json"
          : error instanceof z.ZodError
            ? "invalid-input"
            : ((error as NodeJS.ErrnoException).code ?? "review-command-failed");
    const issues =
      error instanceof z.ZodError
        ? error.issues.slice(0, 8).map((i) => ({ path: i.path, code: i.code }))
        : undefined;
    console.error(JSON.stringify({ error: code, issues, usage }));
    process.exitCode = 2;
  }
}
if (import.meta.main) reviewMain(process.argv[2] ?? "", process.argv.slice(3));
