import { createPublicKey } from "node:crypto";
import { z } from "zod";
import { parse } from "yaml";
import {
  classification,
  deletionClasses,
  distinct,
  filePath,
  githubId,
  gitSha,
  hash,
  id,
  nonemptyIds,
  reason,
  requireThat,
} from "./core.js";

export const roleSchema = z.enum(["build", "verify"]);
export type Role = z.infer<typeof roleSchema>;
const repo = z.strictObject({
  id: githubId,
  name: z.string().regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
  installation: githubId,
});
const labels = z.array(reason).nonempty().refine(distinct);
const observer = repo
  .extend({
    workflow: z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/),
    ref: z.string().regex(/^refs\/(heads|tags)\/[a-zA-Z0-9_./-]+$/),
    revision: gitSha,
    job: reason,
    steps: labels,
    otherJobs: z.record(reason, labels).default({}),
  })
  .refine((o) => !Object.hasOwn(o.otherJobs, o.job), "repeated job");
export type Observer = z.infer<typeof observer>;
const counts = z.int().nonnegative();
export const surfaceSchema = z.strictObject({
  exports: counts,
  public_members: counts.default(0),
  endpoints: counts,
  schema_fields: counts,
  dependencies: counts,
});
export type Surface = z.infer<typeof surfaceSchema>;
export const editSchema = z.strictObject({ kind: id, path: filePath, output: reason });
export const specSchema = z
  .strictObject({
    id,
    goal: reason,
    acceptance: z
      .array(z.strictObject({ id, expect: reason, check: id }))
      .min(1)
      .refine((a) => distinct(a.map((c) => c.id))),
    hard_surface: surfaceSchema,
    soft_surface: z.strictObject({ internal_files: counts }),
    declared_class: classification,
    expected_evidence_changes: z
      .array(editSchema)
      .default([])
      .refine((edits) => edits.every((e) => !/[?*\[\]{}]/.test(e.output))),
    decisions: z.array(z.strictObject({ choice: reason, rejected: z.array(reason) })).default([]),
    bug: z.strictObject({ symptom: id, check: id, fixture: hash, interface: reason }).optional(),
    standing: z
      .strictObject({
        version: id,
        kind: z.enum(deletionClasses),
        purpose: reason,
        preserve: reason,
        allowed: labels,
        maxLines: z.int().positive().max(400).default(400),
      })
      .optional(),
  })
  .superRefine((s, ctx) => {
    if (
      (s.declared_class === "fix" && !s.bug) ||
      (s.standing &&
        (s.declared_class !== s.standing.kind ||
          Object.values(s.hard_surface).some((n) => n !== 0) ||
          s.soft_surface.internal_files))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "fix needs a symptom, trim needs a matching zero-surface standing spec",
      });
    }
  });
export type Spec = z.infer<typeof specSchema>;
export const parseSpec = (text: string) =>
  specSchema.parse(parse(text, { maxAliasCount: 0, uniqueKeys: true }));
export const indexSchema = z.strictObject({
  version: id,
  entryPoints: z.array(filePath),
  names: z.record(filePath, z.array(reason)),
  exclusions: z.record(reason, reason),
  dynamic: z.record(reason, filePath),
  scripts: z.array(filePath),
  external: z.array(reason),
  tools: z.array(reason),
  flagEnvironments: z.array(id).refine(distinct).default([]),
  flagReaders: z.array(reason).default([]),
  plugins: z.array(id).default([]),
});
export type Inventory = z.infer<typeof indexSchema>;
function separateKeys(keys: string[]) {
  try {
    const fingerprints = keys.map((value) => {
      if (!value.startsWith("-----BEGIN PUBLIC KEY-----")) return "";
      const key = createPublicKey(value);
      return key.asymmetricKeyType === "ed25519"
        ? key.export({ format: "der", type: "spki" }).toString("base64")
        : "";
    });
    return fingerprints.every(Boolean) && distinct(fingerprints);
  } catch {
    return false;
  }
}
// The maintainer can register a baseline before the GitHub App, observers and
// independent signers exist. A measurement profile grants no line authority.
const rehearsalRepo = repo.omit({ installation: true }).extend({ revision: gitSha });
export const measurementSchema = z
  .strictObject({
    kind: z.literal("measurement"),
    product: repo
      .omit({ installation: true })
      .extend({ branch: id, private: z.literal(true) })
      .optional(),
    maintainer: githubId,
    publicKey: reason.refine((key) => separateKeys([key]), "Ed25519 public key"),
    observers: z
      .strictObject({
        audience: z.url({ protocol: /^https$/ }),
        build: rehearsalRepo,
        verify: rehearsalRepo,
      })
      .optional(),
  })
  .refine((p) => {
    if (!p.observers) return true;
    if (!p.product) return false;
    const all = [p.product, p.observers.build, p.observers.verify];
    return distinct(all.map((r) => r.id)) && distinct(all.map((r) => r.name.toLowerCase()));
  }, "separate private rehearsal repositories required");
export type Measurement = z.infer<typeof measurementSchema>;
export function parseMeasurement(text: string) {
  return measurementSchema.parse(parse(text, { maxAliasCount: 0, uniqueKeys: true }));
}
const authoritySchema = z
  .strictObject({
    maintainer: githubId,
    reviewers: z.array(githubId).min(1).refine(distinct),
    recovery: z
      .strictObject({
        id: githubId,
        publicKey: reason,
        evidence: nonemptyIds,
        method: z.literal("Ed25519"),
      })
      .nullable(),
    operators: z.record(githubId, reason).default({}),
  })
  .refine(
    (a) => separateKeys([...Object.values(a.operators), ...(a.recovery ? [a.recovery.publicKey] : [])]),
    "unique Ed25519 public keys",
  )
  .refine(
    (a) =>
      !a.reviewers.includes(a.maintainer) &&
      (!a.recovery || (a.recovery.id !== a.maintainer && !a.reviewers.includes(a.recovery.id))),
    "independence",
  );
export type Authority = z.infer<typeof authoritySchema>;
export function configuredOperators(p: Policy) {
  const a = p.authority;
  return [a.maintainer, ...a.reviewers, ...Object.values(p.owners)].every((actor) => !!a.operators[actor]);
}
export const builtinProtected = [
  ".github/**",
  ".unslop/**",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/.claude/**",
  "**/.cursor/**",
  "**/.codex/**",
  "**/.agents/**",
  "**/.github/**",
  "**/.npmrc",
  "**/.yarnrc*",
  "**/.gitattributes",
  "**/.gitmodules",
  "**/{eslint,prettier,vitest,vite,jest,playwright,stryker,knip,tsup,babel}.config.*",
  "**/{.eslint*,.prettier*,tsconfig*.json,knip*.json*,.dependency-cruiser*,.jscpd*,.mocharc*,.nycrc*}",
  "**/{.c8rc,.c8rc.json,nyc.config.js,nyc.config.cjs,nyc.config.mjs}",
  "**/{test,tests}/setup*",
  "**/.husky/**",
];
const riskMap = z.strictObject({
  paths: z.array(z.strictObject({ glob: reason, tag: classification })),
  protected: z.array(reason),
  internalEndpoints: z.array(reason),
  dependencies: z.record(reason, classification),
  packages: z.array(filePath),
  routes: z.array(reason),
  schemas: z.array(reason),
  snapshots: z.array(reason),
  ui: z.array(reason),
  growth: counts,
  complexity: z.int().positive(),
  boundaries: z.array(z.strictObject({ from: reason, to: reason })),
  baseline: z.array(hash).refine(distinct),
  inventory: indexSchema,
});
export const editRules = riskMap
  .pick({ complexity: true, baseline: true, boundaries: true, protected: true, snapshots: true })
  .strip();
export type RiskMap = z.infer<typeof riskMap>;
export const suiteSchema = z
  .strictObject({
    expected: labels,
    quarantine: z.record(reason, reason).default({}),
    authors: z.record(reason, githubId).default({}),
    criteria: z.record(id, reason).default({}),
  })
  .refine((s) => s.expected.every((t) => !Object.hasOwn(s.quarantine, t)), "quarantined required test");
export type Suite = z.infer<typeof suiteSchema>;
export const regressionRule = z.strictObject({
  id,
  paths: labels,
  literal: z
    .string()
    .min(1)
    .max(16000)
    .refine((v) => !!v.trim()),
});
export type RegressionRule = z.infer<typeof regressionRule>;
export const advisorSteps = [
  "ambiguity",
  "scope",
  "debug",
  "unrelated",
  "trim",
  "test-writer",
  "summary",
] as const;
export const advisorStep = z.enum(advisorSteps);
export type Step = z.infer<typeof advisorStep>;
export const policySchema = z
  .strictObject({
    version: id,
    product: repo.extend({ branch: id, private: z.literal(true) }),
    app: githubId,
    observers: z.strictObject({ build: observer, verify: observer }),
    audience: z.string().url(),
    ttlMinutes: z.int().min(2).max(1440),
    history: z.enum(["snapshot", "full"]).default("snapshot"),
    authority: authoritySchema,
    risk: riskMap,
    suite: suiteSchema,
    scenarios: z
      .array(
        z.strictObject({ id, author: githubId, paths: z.array(reason), classes: z.array(classification) }),
      )
      .refine((s) => distinct(s.map((i) => i.id))),
    tools: z.record(reason, reason).refine((t) => Object.keys(t).length > 0),
    worker: z.string().regex(/^.+@sha256:[0-9a-f]{64}$/),
    release: z.enum(["merge", "separate"]),
    sample: z.enum(["pre-merge", "pre-release"]),
    capReviews: z.int().min(2).max(200),
    ciBudgetMinutes: z.number().positive(),
    standing: z.array(hash).default([]),
    exceptions: z
      .array(z.strictObject({ id, reason, expires: z.int().nonnegative() }))
      .default([])
      .refine((items) => distinct(items.map((i) => i.id))),
    regressions: z
      .array(regressionRule)
      .default([])
      .refine((rules) => distinct(rules.map((r) => r.id))),
    advisors: z
      .array(advisorStep)
      .refine(distinct)
      .default([...advisorSteps]),
    retirement: hash.optional(),
    blocking: z
      .array(
        z.strictObject({
          rule: z.enum(["zero-kill", "mutation-below-reference"]),
          risk: z.enum(["Low", "Medium", "High"]),
          attempt: id,
        }),
      )
      .default([])
      .refine((r) => distinct(r.map((i) => i.rule + "/" + i.risk))),
    owners: z.strictObject({
      holdouts: githubId,
      controls: githubId,
      overdue: githubId,
      defects: githubId,
    }),
  })
  .superRefine((p, ctx) => {
    const all = [p.product, p.observers.build, p.observers.verify];
    if (
      !distinct(all.map((o) => o.id)) ||
      !distinct(all.map((o) => o.name.toLowerCase())) ||
      (p.release === "merge" && p.sample === "pre-release")
    )
      ctx.addIssue({ code: "custom", message: "invalid repository separation or release path" });
  });
export type Policy = z.infer<typeof policySchema>;
export function assertPolicyEvolution(old: Policy, next: Policy) {
  requireThat(
    old.product.id === next.product.id && old.product.name === next.product.name,
    "product-changed",
  );
  requireThat(old.history !== "snapshot" || next.history === "snapshot", "snapshot-is-permanent");
  requireThat(
    next.risk.baseline.every((item) => old.risk.baseline.includes(item)),
    "baseline-growth",
  );
  for (const rule of old.regressions)
    requireThat(
      next.regressions.some(
        (r) =>
          r.id === rule.id &&
          r.literal === rule.literal &&
          r.paths.length === rule.paths.length &&
          r.paths.every((path, i) => path === rule.paths[i]),
      ),
      "permanent-regression-removed",
    );
}
export const parsePolicy = (text: string) =>
  policySchema.parse(parse(text, { maxAliasCount: 0, uniqueKeys: true }));
