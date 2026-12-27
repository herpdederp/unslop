#!/usr/bin/env node
import { sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { schemaSQL, migrations } from "./records/schema.js";
import { authorizePart, encodeHeader, limits, partBytes, sendParts } from "./transport.js";
import { spawnSync } from "node:child_process";
import { Client } from "pg";
import { parse } from "yaml";
import { z } from "zod";
import { analyze } from "./analysis/diff.js";
import { routeEvidence } from "./analysis/evidence.js";
import { symbolIndex } from "./analysis/syntax.js";
import { builderOptions, probeBuilder } from "./builder.js";
import { sandboxCanary, sandboxProfile, VercelBuilder } from "./sandbox.js";
import { canonical, digest, gitSha, LineError, requireThat, sha256, signed } from "./core.js";
import { GitHub } from "./github.js";
import { ablation, compareSteps, replay, seedCase } from "./inspection/replay.js";
import { assignment, runAdvisor } from "./inspection/advisors.js";
import { startProbes, taskSchema } from "./inspection/probes.js";
import { flagState, inspectBase } from "./inspection/drift.js";
import { confirmTest } from "./inspection/cleanup.js";
import { prepareOffline, preparation } from "./inspection/controls.js";
import { regressionFixture } from "./worker/suite.js";
import { scenarioSchema } from "./worker/verify.js";
import { evidenceSchema } from "./line/behavior.js";
import { evidenceOfExit } from "./line/phases.js";
import { tables } from "./line/statistics.js";
import {
  measurementSchema,
  parseMeasurement,
  parsePolicy,
  parseSpec,
  policySchema,
  specSchema,
} from "./policy.js";
import { commandSchema, signCommand, ticket } from "./service/operations.js";
import { fetchExact, git, readTree, temporary } from "./source.js";
import { exerciseSelector } from "./trim/decoys.js";
import { selectionSchema } from "./trim/selector.js";
import { proposals, supervisedBase } from "./trim/supervised.js";
import { DockerGuest } from "./worker/docker.js";
import { editFeedback } from "./feedback.js";

const kinds: Record<string, z.ZodType> = {
  command: commandSchema,
  measurement: measurementSchema,
  policy: policySchema,
  spec: specSchema,
  phase: evidenceOfExit,
  evidence: evidenceSchema,
  recovery: ticket,
  benchmark: taskSchema,
  control: preparation,
  advisor: assignment,
  scenario: scenarioSchema.array(),
  regression: regressionFixture,
  selection: selectionSchema.array(),
  flags: z.record(z.string(), flagState),
  replay: seedCase.array(),
  ablation,
};
const help = `Anti-slop line v0.4.9
  check [--repo DIR] [--base REV] [--head REV] [--typed]   check new code and test evidence before merge
  stats                                  reproduce §§5.1–5.2
  behavior [--execute]                compare original and changed tests against the same faults
  gaps [--contracts FILE] [--execute] generate independent checks and test surviving faults
  review [--input FILE]               show up to five priority findings with a full audit trail
  discover [--execute] [--llm off]    find patterns and generate counterexamples at a commit
  risk [--since 7d | --after SHA]     list recent changes most likely to need a follow-up
  compare [template] --input FILE     compare measured outcomes on comparable tasks
  experiment prepare | packets | run | blind | score     evaluate incremental review value
  replay --policy FILE [--input FILE]    run the seeded set and any extra regression cases
  probes --policy FILE --repo DIR --base SHA --input FILE --destination DIR
  ablate --input FILE                    compare individual and combined agent replays
  advisor --image DIGEST --input FILE    run a verify-side projection in a fresh offline adapter
  advisor --image DIGEST --spec FILE     ask about ambiguity before approving intent
  control --policy FILE --input FILE     prepare a private, unmergeable variant
  policy --policy FILE                   validate policy and print its digest
  spec --spec FILE                       validate YAML or JSON intent
  index --repo DIR [--base SHA]           list symbols on a Git tree
  confirm-test --repo DIR --base SHA --policy FILE --input FILE
  inventory --repo DIR --base SHA --policy FILE [--input FLAGS] [--file EVIDENCE]
  diff --policy FILE --spec FILE --repo DIR --base SHA --head SHA
  evidence --repo DIR --base REV [--file PATH ...] [--profile FILE] [--protect GLOB ...] [--unprotect GLOB ...]  see evidence --help
  audit [--repo DIR] [--since 2d | --from DATE] [--to DATE] [--head REV] [--protect GLOB ...] [--unprotect GLOB ...] [--json | --html]
        [--flow] [--progress | --no-progress] [--summary] [--cache DIR | --cache-dir DIR] [--hostname HOST]
        [--profile FILE] [--after SHA] [--review [--top 10] [--net-loss-only] [--previous-after SHA]]
        [--factories] [--known-agents] [--factory-map FILE] [--compare-from DATE] [--github-prs FILE] [--ci-records FILE]
        [--attribution-only] [--outcomes FILE] [--git-outcomes [--same-test-fixes]] [--github-outcomes FILE] [--follow-up-days 30]  see audit --help
  evaluate targets | sample | score | trends     compare a saved review with labels or external measurements
  edit [--policy FILE --base SHA] [--repo DIR] [--file PATH]  local feedback only
  select --policy FILE [--input FILE]    inspect latest product main in protected CI
  decoys --policy FILE --kind D1|D2|D3|D4   exercise a private shadow tree
  builder-probe --image DIGEST --repo SESSION
  sandbox-probe --image VCR_DIGEST --input ENVIRONMENT   check a fresh VM with a synthetic fixture
  builder --image DIGEST --repo SESSION -- COMMAND ARGS...
  schema [--kind KIND]                   print a JSON schema (default command)
  validate --kind KIND --input FILE      check input and digest the parsed value
  digest --input FILE                    canonical JSON and raw file SHA-256 digests
  sign-recovery --input FILE --policy FILE   sign the recovery ticket with the independent key
  Kinds: ${Object.keys(kinds).join(", ")}
  sign --policy FILE --input FILE [--kind measurement]   sign an operator command offline
  send --policy FILE --input FILE [--kind measurement]   sign and send an operator command
  migrate                                create a new PostgreSQL schema
See README.md for trust boundaries and environment configuration.`;
const {
  positionals: [command, ...args],
  values: v,
} = parseArgs({
  args: [
    "check",
    "evidence",
    "audit",
    "evaluate",
    "behavior",
    "gaps",
    "review",
    "compare",
    "experiment",
    "discover",
    "risk",
  ].includes(process.argv[2] ?? "")
    ? process.argv.slice(2, 3)
    : process.argv.slice(2),
  allowPositionals: true,
  options: {
    help: { type: "boolean", short: "h" },
    policy: { type: "string" },
    spec: { type: "string" },
    repo: { type: "string" },
    file: { type: "string" },
    input: { type: "string" },
    base: { type: "string" },
    head: { type: "string" },
    image: { type: "string" },
    kind: { type: "string" },
    compact: { type: "boolean" },
    destination: { type: "string" },
  },
});
function needed(value: string | undefined, key: string) {
  requireThat(value, "missing-" + key);
  return value;
}
const read = (path: string) => readFileSync(path, "utf8");
const input = () => parse(read(needed(v.input, "input")), { maxAliasCount: 0 });

async function main() {
  const root = resolve(v.repo ?? ".");
  if (!command || command === "help" || v.help) return console.log(help);
  if (command === "check") return (await import("./check-cli.js")).checkMain(process.argv.slice(3));
  if (command === "discover")
    return (await import("./discover-cli.js")).discoverMain(process.argv.slice(3));
  if (["behavior", "gaps", "review", "compare", "experiment"].includes(command))
    return (await import("./review-cli.js")).reviewMain(command, process.argv.slice(3));
  if (command === "evidence")
    return (await import("./evidence-cli.js")).evidenceMain(process.argv.slice(3));
  if (command === "audit") return (await import("./audit-cli.js")).auditMain(process.argv.slice(3));
  if (command === "risk") return (await import("./risk-cli.js")).riskMain(process.argv.slice(3));
  if (command === "evaluate")
    return (await import("./evaluation-cli.js")).evaluationMain(process.argv.slice(3));
  if (command === "stats") return tables();
  if (command === "ablate") return compareSteps(ablation.parse(input()));
  if (command === "advisor")
    return runAdvisor(
      needed(v.image, "image"),
      v.spec ? { step: "ambiguity", input: { spec: parseSpec(read(v.spec)) } } : input(),
    );
  if (command === "schema" || command === "validate") {
    const kind = v.kind ?? "command",
      schema = kinds[kind];
    requireThat(Object.hasOwn(kinds, kind) && schema, "unknown-schema");
    if (command === "schema") return z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
    return { kind, digest: digest(schema.parse(input())) };
  }
  if (command === "digest")
    return { digest: digest(input()), bytes: sha256(readFileSync(needed(v.input, "input"))) };
  if (command === "spec") {
    const spec = parseSpec(read(needed(v.spec, "spec")));
    return { digest: digest(spec), spec };
  }
  if (command === "index") {
    const base = v.base ?? git(root, ["rev-parse", "HEAD"]).toString().trim();
    return symbolIndex(readTree(root, gitSha.parse(base)).files);
  }
  if (command === "builder-probe") return probeBuilder(needed(v.image, "image"), root);
  if (command === "sandbox-probe") {
    const builder = new VercelBuilder(needed(v.image, "image"));
    const environment = digest(z.record(z.string(), z.unknown()).parse(input()));
    const profile = sandboxProfile(builder.image, environment);
    return { action: "access", environment, profile, probe: await builder.probe(sandboxCanary()) };
  }
  if (command === "builder") {
    requireThat(args.length, "supply-offline-builder-command");
    const result = spawnSync(
      "docker",
      [...builderOptions(needed(v.image, "image"), root), "node", "/opt/line/dist/src/session.js", ...args],
      { stdio: "inherit", windowsHide: true },
    );
    requireThat(result.status === 0, "isolated-builder-failed");
    return;
  }
  if (command === "migrate") {
    const db = new Client({
      connectionString: needed(process.env.LINE_MIGRATION_DATABASE, "migration-database"),
    });
    await db.connect();
    try {
      await db.query(schemaSQL());
    } finally {
      await db.end();
    }
    return { migrated: migrations };
  }
  if (command === "edit") {
    const local = v.policy ? parsePolicy(read(v.policy)).risk : undefined;
    const report = await editFeedback(root, v.file, local, v.base);
    if (report.findings.length || report.edits.length) process.exitCode = 1;
    return report;
  }
  const document = read(needed(v.policy ?? process.env.LINE_POLICY, "policy"));
  if (command === "sign" || command === "send") {
    const policy = v.kind === "measurement" ? parseMeasurement(document) : parsePolicy(document);
    const key = read(needed(process.env.LINE_OPERATOR_KEY_FILE, "operator-key"));
    const signed = signCommand(needed(process.env.LINE_ACTOR, "actor"), digest(policy), input(), key);
    if (command === "sign") return signed;
    const url = new URL("/v1/commands", needed(process.env.LINE_URL, "line-url"));
    requireThat(url.protocol === "https:" || url.hostname === "127.0.0.1", "https-required");
    const content = Buffer.from(canonical(signed));
    const res =
      content.length > partBytes
        ? await sendParts(content, limits.commands, (part, bytes) =>
            fetch(url, {
              method: "POST",
              redirect: "error",
              signal: AbortSignal.timeout(120000),
              headers: {
                "content-type": "application/octet-stream",
                "x-line-part": encodeHeader(part),
                "x-line-operator": authorizePart(part, bytes, signed, key),
              },
              body: Uint8Array.from(bytes),
            }),
          )
        : await fetch(url, {
            method: "POST",
            redirect: "error",
            headers: { "content-type": "application/json" },
            body: Uint8Array.from(content),
          });
    if (!res.ok) process.exitCode = 1;
    return res.json();
  }
  const policy = parsePolicy(document);
  if (command === "policy")
    return {
      digest: digest(policy),
      history: policy.history,
      inventory: digest(policy.risk.inventory),
      ciIdentities: digest(policy.observers),
    };
  if (command === "sign-recovery") {
    const data = ticket.parse(input()),
      r = policy.authority.recovery;
    requireThat(r && data.policy === digest(policy) && data.nonce.length >= 16, "recovery-not-registered");
    const key = read(needed(process.env.LINE_RECOVERY_KEY_FILE, "recovery-key"));
    const signature = sign(null, Buffer.from(canonical(data)), key).toString("base64");
    requireThat(signed(r.publicKey, data, signature), "recovery-key-mismatch");
    return { action: "recovery", ticket: data, signature };
  }
  if (command === "control") {
    const token = process.env.PRODUCT_READ_TOKEN;
    return prepareOffline(
      policy,
      input(),
      new DockerGuest(policy.worker),
      token ? new GitHub({ token: async () => token }) : undefined,
    );
  }
  if (command === "confirm-test") {
    const source = readTree(root, gitSha.parse(v.base));
    return confirmTest(input(), policy, source.files, source.tree, new DockerGuest(policy.worker));
  }
  if (command === "inventory") {
    const base = gitSha.parse(v.base),
      files = readTree(root, base).files;
    const result = await inspectBase(
      policy,
      files,
      base,
      new DockerGuest(policy.worker),
      Date.now(),
      v.input ? z.record(z.string(), flagState).parse(input()) : {},
    );
    if (v.file) writeFileSync(v.file, canonical(result.evidence), { flag: "wx", mode: 0o600 });
    return result.command;
  }
  if (command === "replay") {
    const result = replay(policy, v.input ? seedCase.array().parse(input()) : []);
    if (!result.passed) process.exitCode = 1;
    return result;
  }
  if (command === "probes")
    return startProbes(
      root,
      gitSha.parse(v.base),
      resolve(needed(v.destination, "destination")),
      policy,
      taskSchema.parse(input()),
      Date.now(),
    );
  if (command === "diff") {
    const before = readTree(root, gitSha.parse(v.base)).files,
      after = readTree(root, gitSha.parse(v.head)).files;
    const spec = parseSpec(read(needed(v.spec, "spec"))),
      analysis = analyze(before, after, spec, policy);
    return { analysis, route: routeEvidence(analysis.edits, spec, []), authoritative: false };
  }
  if (command === "select" || command === "decoys") {
    const token = needed(process.env.PRODUCT_READ_TOKEN, "read-only-product-token");
    const api = new GitHub({ token: async () => token });
    const repo = policy.product,
      commit = await api.ref(repo, "heads/" + repo.branch);
    const temp = temporary("selector");
    const guest = new DockerGuest(policy.worker);
    try {
      git(temp.path, ["init", "--bare", "--quiet", "."]);
      fetchExact(temp.path, repo, commit, token);
      const tree = readTree(temp.path, commit).files;
      const b = await supervisedBase(api, guest, policy, tree, commit, Date.now());
      if (command === "select") return proposals(b, v.input ? z.array(selectionSchema).parse(input()) : []);
      const { score, ...report } = await exerciseSelector(
        b,
        z.enum(["D1", "D2", "D3", "D4"]).parse(v.kind),
        guest,
      );
      if (!score.pass) process.exitCode = 1;
      console.error(canonical(score));
      return { action: "decoys", report };
    } finally {
      temp.close();
    }
  }
  throw new LineError("unknown-subcommand");
}
main()
  .then((result) => {
    if (result !== undefined) console.log(v.compact ? canonical(result) : JSON.stringify(result, null, 2));
  })
  .catch((error) => {
    if (error instanceof z.ZodError)
      console.error(JSON.stringify(error.issues.map((e) => ({ path: e.path, code: e.code }))));
    else
      console.error(
        error instanceof LineError
          ? error.code
          : "Command failed. Verify inputs and the configured service.",
      );
    process.exitCode = 1;
  });
