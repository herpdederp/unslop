import { z } from "zod";
import { canonical, digest, filePath, gitSha, hash, requireThat } from "../core.js";

export const engines = ["invariant", "flow", "differential", "property", "metamorphic", "state"] as const;
export type Engine = (typeof engines)[number];
export const engine = z.enum(engines);
export type Data = string | number | boolean | null | Data[] | { [key: string]: Data };
export type Loc = { path: string; line: number; name: string };
const loc = z.strictObject({ path: filePath, line: z.int().positive(), name: z.string() });
const item = z.strictObject({
  rule: z.string(),
  engine,
  subject: loc,
  related: z.array(loc),
  title: z.string(),
  assumption: z.string(),
  priority: z.int().min(1).max(100),
  evidence: z.enum(["pattern", "repeated"]),
  // Optional on receipts saved before discovery recorded the basis for ranking.
  basis: z.enum(["contract", "corroborated", "conflicting-contracts", "exploratory"]).optional(),
  witness: z.json(),
  id: hash,
});
export type Finding = z.infer<typeof item>;
export type Lead = Omit<Finding, "id">;
export const settings = z.strictObject({
  head: gitSha,
  engines: z.array(engine).min(1),
  scope: z.array(filePath),
  execute: z.boolean(),
  examples: z.boolean().optional(),
  crossScope: z.boolean().optional(),
  fullModules: z.boolean().optional(),
  mutations: z.int().min(0).max(128).optional(),
  cases: z.int().min(4).max(256),
  seed: z.int().nonnegative().max(0xffffffff),
  maxFunctions: z.int().positive().max(10000),
  timeoutMs: z.int().min(50).max(5000),
});
export type Settings = z.infer<typeof settings>;
const count = z.int().nonnegative();
const counts = z.record(z.string(), count);
const reach = z.strictObject({ total: count, selected: count, hit: count, gained: count });
const coverage = z.strictObject({
  attempted: count,
  executed: count,
  completed: count,
  supported: count,
  lines: reach,
  branches: reach,
  traceMisses: count,
  inputs: counts,
  modes: counts,
  blockers: counts,
  overlaps: counts,
  diagnostics: z.array(
    z.strictObject({ subject: loc, reason: z.string(), parameter: z.string().optional() }),
  ),
  guided: z.strictObject({ tried: count, retained: count, targets: count, failed: count }),
  targets: z.array(
    z.strictObject({
      subject: loc,
      mode: z.enum(["slice", "module"]),
      inputs: z.enum(["typed", "partial", "literal", "nullary"]),
      attempted: z.boolean(),
      executed: z.boolean(),
      supported: z.boolean(),
      completed: z.boolean(),
      measured: z.boolean(),
      lines: count,
      executableLines: z.array(count),
      hitLines: z.array(count),
      branches: count,
      branchLines: z.array(count),
      hitBranches: z.array(count),
      cases: count,
      guided: count,
      retained: count,
      extraLines: count,
      extraBranches: count,
    }),
  ),
});
export type Coverage = z.infer<typeof coverage>;
export function emptyCoverage(): Coverage {
  const empty = () => ({ total: 0, selected: 0, hit: 0, gained: 0 });
  return {
    attempted: 0,
    executed: 0,
    completed: 0,
    supported: 0,
    lines: empty(),
    branches: empty(),
    traceMisses: 0,
    inputs: {},
    modes: {},
    blockers: {},
    overlaps: {},
    diagnostics: [],
    guided: { tried: 0, retained: 0, targets: 0, failed: 0 },
    targets: [],
  };
}
export const receipt = z.strictObject({
  kind: z.literal("unslop-discovery-v1"),
  settings,
  environment: z.strictObject({
    node: z.string(),
    ts: z.string(),
    arch: z.string(),
    os: z.string(),
    rules: hash,
  }),
  modelCalls: z.literal(0),
  scope: z.strictObject({
    files: z.int(),
    bytes: z.int(),
    sourceHash: hash,
    ignored: z.int(),
    omitted: z.array(z.string()),
    parseErrors: z.array(z.string()),
    workspace: z
      .strictObject({
        metadata: count,
        dependencies: count,
        bytes: count,
        sourceHash: hash,
        limited: z.boolean(),
        resolutions: counts,
        errors: count,
      })
      .optional(),
    classification: z
      .strictObject({
        testFiles: z.int().nonnegative(),
        testBytes: z.int().nonnegative(),
        sourceHash: hash,
        excluded: z.array(filePath),
        skipped: z.literal("scope-limit").optional(),
      })
      .optional(),
    examples: z
      .strictObject({
        files: z.int(),
        bytes: z.int(),
        sourceHash: hash,
        omitted: z.array(z.string()),
        inputs: z.int(),
        assertions: z.int(),
      })
      .optional(),
  }),
  stats: z.array(
    z.strictObject({
      engine,
      status: z.enum(["disabled", "planned", "ran"]),
      subjects: z.int(),
      checks: z.int(),
      skipped: z.int(),
      findings: z.int(),
    }),
  ),
  runtime: z.strictObject({
    functions: z.int(),
    selected: z.int(),
    eligible: z.int(),
    exclusions: z.record(z.string(), z.int()),
    incomplete: z.array(z.strictObject({ subject: loc, reason: z.string() })),
    repeated: z.int(),
    unstable: z.int(),
    coverage: coverage.optional(),
  }),
  findings: z.array(item),
  fingerprint: hash,
});
export type Receipt = z.infer<typeof receipt>;
export function readReceipt(raw: unknown) {
  const r = receipt.parse(raw);
  const { fingerprint, ...body } = r;
  requireThat(
    fingerprint === digest(body) && r.findings.every(({ id, ...lead }) => digest(lead) === id),
    "edited-discovery-report",
  );
  return r;
}
export function recorder(config: Settings) {
  const stats: Receipt["stats"] = engines.map((engine) => ({
    engine,
    status: !config.engines.includes(engine)
      ? "disabled"
      : !config.execute && engine !== "invariant" && engine !== "flow"
        ? "planned"
        : "ran",
    subjects: 0,
    checks: 0,
    skipped: 0,
    findings: 0,
  }));
  const metrics = Object.fromEntries(stats.map((s) => [s.engine, s])) as Record<
    Engine,
    Receipt["stats"][number]
  >;
  const runtime: Receipt["runtime"] = {
    functions: 0,
    selected: 0,
    eligible: 0,
    exclusions: {},
    incomplete: [],
    repeated: 0,
    unstable: 0,
  };
  const groups = new Map<string, Finding>();
  function emit(candidate: Lead) {
    if (metrics[candidate.engine].status !== "ran") return;
    // Repeatability alone establishes an observation, not the intended behavior.
    // New rules stay out of the priority queue until they supply independent evidence.
    const basis = candidate.basis ?? "exploratory";
    const lead = {
      ...candidate,
      basis,
      priority:
        basis === "exploratory" || basis === "conflicting-contracts"
          ? Math.min(candidate.priority, 79)
          : candidate.priority,
    };
    const id = digest(lead);
    if (!groups.has(id)) {
      groups.set(id, { ...lead, id });
      metrics[lead.engine].findings++;
    }
  }
  const ranked = () =>
    [...groups.values()].sort(
      (a, b) =>
        b.priority - a.priority ||
        compareKey(canonical(a.subject), canonical(b.subject)) ||
        compareKey(a.id, b.id),
    );
  return { config, metrics, runtime, stats, emit, ranked };
}
export const compareKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export type Recorder = ReturnType<typeof recorder>;
