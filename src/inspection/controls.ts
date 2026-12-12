import { z } from "zod";
import {
  classification,
  digest,
  distinct,
  filePath,
  gitSha,
  githubId,
  hash,
  id,
  nonce,
  paths,
  reason,
  requireThat,
  sameSet,
  sha256,
  validTree,
  type Tree,
} from "../core.js";
import { compiledSurface } from "../analysis/emitted.js";
import { analyze } from "../analysis/diff.js";
import { editId } from "../analysis/evidence.js";
import { specSchema, type Policy } from "../policy.js";
import { bindingSchema, checkSchema, completeSuite, type JobPlan } from "../records/contract.js";
import { gitTreeId } from "../source.js";
import type { Guest } from "../worker/docker.js";
import { runInspection, supervise } from "../worker/supervisor.js";
import { artifact, scenarioSchema, verifyArtifact } from "../worker/verify.js";
import { regressionFixture } from "../worker/suite.js";
import { activePaths, modifiedAt, supervisedBase } from "../trim/supervised.js";
import { selectionSchema, select, verifyTrim } from "../trim/selector.js";
import type { GitHub } from "../github.js";

const files = z.record(filePath, z.string());
export const targetSchema = z.strictObject({
  execution: id,
  binding: bindingSchema,
  spec: specSchema,
  pr: z.int().positive(),
  before: files,
  after: files,
  modes: z.record(filePath, z.enum(["100644", "100755"])),
  required: z.array(id),
  scenarios: z.array(id),
});
export type Target = z.infer<typeof targetSchema>;
const defect = z.strictObject({
  class: classification,
  reviewer: githubId,
  source: z.enum(["escape", "mutant"]),
  fault: reason,
  key: reason,
  patch: z.record(filePath, z.string().nullable()),
});
export const preparation = z.strictObject({
  target: targetSchema,
  seed: defect,
  privateCase: z.union([
    scenarioSchema,
    z.strictObject({ id, path: filePath, expectedText: reason, present: z.boolean() }),
  ]),
  ordinary: z.array(scenarioSchema).default([]),
  regression: regressionFixture.optional(),
  selection: selectionSchema.optional(),
});
export const prepared = defect.extend({
  action: z.literal("prepare"),
  host: id,
  tree: gitSha,
  variant: gitSha,
  execution: id,
  checked: z.array(id).refine(distinct),
  privateTest: z.strictObject({ ref: hash, failed: z.literal(true), tree: gitSha }),
  normal: z.array(checkSchema),
  contrast: z.strictObject({ real: checkSchema, variant: checkSchema }),
  proof: hash,
});
export function variantTree(p: Policy, t: Target, patch: z.infer<typeof defect>["patch"]) {
  requireThat(
    t.binding.policy === digest(p) &&
      t.binding.spec === digest(t.spec) &&
      gitTreeId(t.after, t.modes) === t.binding.tree,
    "wrong-host",
  );
  const candidate = analyze(t.before, t.after, t.spec, p);
  const files: Tree = { ...t.after };
  for (const [path, content] of Object.entries(patch))
    if (content === null) delete files[path];
    else files[path] = content;
  const variant = gitTreeId(validTree(files), t.modes);
  requireThat(variant !== t.binding.tree && candidate.hash === t.binding.diff, "identical-or-invalid-host");
  const changes = analyze(t.before, files, t.spec, p);
  const old = new Set(candidate.edits.map(editId));
  requireThat(
    sameSet(candidate.classes, changes.classes) &&
      !changes.regressions.length &&
      !changes.over.length &&
      changes.edits.every((e) => old.has(editId(e))) &&
      sameSet(t.scenarios, changes.scenarios) &&
      !changes.soft,
    "variant-gate",
  );
  return { files, variant, changes };
}
export function checkPrepared(p: Policy, t: Target, data: z.infer<typeof prepared>) {
  const { proof, action, ...body } = prepared.parse(data);
  const { variant, files, changes } = variantTree(p, t, body.patch);
  requireThat(
    action === "prepare" &&
      body.execution === t.execution &&
      body.host === t.binding.change &&
      body.tree === t.binding.tree &&
      body.variant === variant &&
      changes.classes.includes(body.class) &&
      proof === digest({ body, target: digest(t) }),
    "variant-proof",
  );
  const checks = body.normal;
  const observed = compiledSurface(changes, checks, t.spec, p);
  requireThat(
    !observed.missing &&
      !observed.analysis.over.length &&
      sameSet(changes.classes, observed.analysis.classes) &&
      sameSet(observed.analysis.scenarios, t.scenarios),
    "variant-surface",
  );
  requireThat(
    sameSet(
      [...t.required, ...(t.scenarios.length ? ["holdout"] : [])],
      checks.map((c) => c.check),
    ) &&
      sameSet(
        body.checked,
        checks.filter((c) => c.status === "pass").map((c) => c.check),
      ) &&
      checks.every((c) => c.status === "pass" || ["mutation", "duplicates"].includes(c.check)),
    "incomplete-control-checks",
  );
  const build = checks.find((c) => c.check === "build"),
    suite = checks.find((c) => c.check === "suite");
  requireThat(build?.artifact && completeSuite(p.suite, suite?.suite), "control-suite");
  if (t.scenarios.length) {
    const holdout = checks.find((c) => c.check === "holdout");
    requireThat(
      holdout?.artifact === build.artifact &&
        sameSet(t.scenarios, holdout.scenarios?.filter((r) => r.passed).map((r) => r.id) ?? []),
      "control-holdout",
    );
  }
  if (t.spec.bug) {
    const report = checks.find((c) => c.check === "regression")?.detail;
    requireThat(
      z
        .object({
          before: z.literal("symptom"),
          after: z.literal("pass"),
          fixture: z.literal(t.spec.bug.fixture),
          tree: z.literal(variant),
          base: z.literal(t.binding.base),
        })
        .safeParse(report).success,
      "control-regression",
    );
  }
  const { real, variant: seed } = body.contrast;
  const source =
    seed.check === "source" &&
    real.check === "source" &&
    ["D1", "docs", "test-addition"].includes(body.class);
  requireThat(
    body.privateTest.tree === variant &&
      body.privateTest.ref === digest(body.contrast) &&
      (source
        ? seed.artifact === digest(files) && real.artifact === digest(t.after)
        : seed.artifact === build.artifact && seed.check === "holdout" && real.check === "holdout") &&
      seed.status === "fail" &&
      seed.scenarios?.length === 1 &&
      seed.scenarios[0]?.passed === false &&
      real.artifact &&
      real.artifact !== seed.artifact &&
      real.status === "pass" &&
      real.scenarios?.length === 1 &&
      real.scenarios[0]?.passed &&
      real.scenarios[0]?.id === seed.scenarios[0]?.id,
    "unproven-private-control",
  );
  return files;
}

// Execute only on the private preparation host. Nothing from this path goes to
// a PR, public check, ordinary record role or landing workflow.
export async function prepareOffline(p: Policy, raw: unknown, guest: Guest, api?: GitHub) {
  const { seed, target: t, ordinary, privateCase, regression, selection } = preparation.parse(raw);
  const { variant, files, changes } = variantTree(p, t, seed.patch);
  const now = Date.now();
  const plan: JobPlan = {
    execution: "private-" + nonce(),
    binding: { ...t.binding, tree: variant, diff: changes.hash },
    role: "build",
    created: now,
    expires: now + p.ttlMinutes * 60000,
    run: "1",
    attempt: 1,
    required: t.required,
    tools: p.tools,
    worker: p.worker,
    suite: p.suite,
    regression: t.spec.bug,
  };
  requireThat(guest.image === p.worker, "unregistered-worker");
  const ranges = paths(t.before, files)
    .filter((path) => Object.hasOwn(files, path))
    .map((path) => ({
      path,
      first: 1,
      last: files[path]!.split("\n").length,
    }));
  const normal = await supervise(
    plan,
    {
      before: t.before,
      after: files,
      ranges,
      map: p.risk,
      regression,
      trim: async (outputs) => {
        requireThat(api && selection && t.spec.standing, "trim-evidence-required");
        const b = await supervisedBase(api, guest, p, t.before, t.binding.base, Date.now());
        b.active = await activePaths(api, p, t.binding.base, t.pr);
        b.modified = await modifiedAt(api, p.product, t.binding.base, Object.keys(t.before));
        const { proof } = select(b, selection);
        requireThat(proof, "not-a-valid-removal");
        return verifyTrim(b, selection, t.spec, files, proof, outputs);
      },
    },
    guest,
  );
  const bytes = normal.bytes;
  requireThat(bytes, "control-not-built");
  const verify = { ...plan, role: "verify" as const, required: ["holdout"], artifact: sha256(bytes) };
  if (t.scenarios.length)
    normal.checks.push(await verifyArtifact({ ...verify, scenarios: t.scenarios }, bytes, ordinary, guest));
  const inspect = await runInspection(guest, t.after, p.tools, p.risk, t.before["tsconfig.json"]);
  requireThat(!inspect.skipped && !t.scenarios.includes(privateCase.id), "missing-private-case");
  const actual = artifact(inspect.emitted, t.after);
  const compare = async (body: Buffer, tree: Tree) => {
    if ("cases" in privateCase)
      return verifyArtifact(
        { ...verify, artifact: sha256(body), scenarios: [privateCase.id] },
        body,
        [privateCase],
        guest,
      );
    const passed =
      (tree[privateCase.path]?.includes(privateCase.expectedText) ?? false) === privateCase.present;
    return {
      check: "source",
      artifact: digest(tree),
      status: passed ? "pass" : "fail",
      start: now,
      end: Date.now(),
      scenarios: [{ id: privateCase.id, passed }],
      ref: digest(privateCase),
    };
  };
  const contrast = { real: await compare(actual, t.after), variant: await compare(bytes, files) };
  const body = {
    ...seed,
    execution: t.execution,
    host: t.binding.change,
    tree: t.binding.tree,
    variant,
    normal: normal.checks,
    contrast,
    privateTest: { ref: digest(contrast), failed: true, tree: variant },
    checked: normal.checks.filter((c) => c.status === "pass").map((c) => c.check),
  };
  const result = prepared.parse({ action: "prepare", ...body, proof: digest({ body, target: digest(t) }) });
  checkPrepared(p, t, result);
  return result;
}
