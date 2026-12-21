import { createPublicKey, sign } from "node:crypto";
import { z } from "zod";
import {
  canonical,
  classification,
  deletionClasses,
  digest,
  distinct,
  filePath,
  gitSha,
  githubId,
  hash,
  id,
  instant,
  nonce,
  reason,
  requireThat,
  signed,
} from "../core.js";
import { accessReport, verifiedAccess } from "../builder.js";
import { sandboxProfile } from "../sandbox.js";
import { brokerSession, relay, verificationInputs } from "../broker.js";
import { Reservation, reserveSession, readOutput, withDirectory, persistSession } from "./sessions.js";
import { testHistory } from "../inspection/cleanup.js";
import { checkPrepared, prepared, targetSchema } from "../inspection/controls.js";
import {
  ablation,
  compareReplays,
  compareSteps,
  environment,
  replay,
  seedCase,
  type Replay,
  type SeedCase,
} from "../inspection/replay.js";
import { advisoryResult, project, promptHash } from "../inspection/advisors.js";
import {
  copied,
  issueProbes,
  probeResult,
  taskSchema,
  week,
  type Benchmark,
} from "../inspection/probes.js";
import { drift, inventoryReport, type InventoryReport } from "../inspection/drift.js";
import { evidenceSchema } from "../line/behavior.js";
import { addressObjection, endRequest, enroll, pause, recover, unpause } from "../line/governance.js";
import {
  closeAttempt,
  begin,
  approveRelease,
  approveSolo,
  approveSpec,
  audit,
  cost,
  bounce,
} from "../line/lifecycle.js";
import { registerCohort, registerCalibration, judge } from "../line/graduation.js";
import {
  authors,
  changeById,
  humans,
  currentDecision,
  pendingControls,
  materialChange,
} from "../line/state.js";
import { absence } from "../line/schedule.js";
import {
  assign,
  dueFor,
  clearHold,
  prepare,
  reassign,
  remediate,
  reviewInbox,
  reviewView,
  score,
  submitReview,
} from "../line/controls.js";
import { recordDefect } from "../line/incidents.js";
import {
  advance,
  authorizeAccess,
  buildRule,
  canEnforce,
  evidenceOfExit,
  recordThreshold,
} from "../line/phases.js";
import { probeTrend, type Probe } from "../line/metrics.js";
import { observation } from "../line/baseline.js";
import { measurements, recordObservation, verifyMeasurements } from "./measurements.js";
import { lineReport, retainedBundle } from "./reports.js";
import { evidencePurpose, reviewPacket, soloPacket } from "../line/verdict.js";
import { advisorStep, policySchema, specSchema } from "../policy.js";
import { selectionSchema, type Proof } from "../trim/selector.js";
import { inventoryGap, recordDecoys, resumeTrims, scoreDecoys, shadowReport } from "../trim/decoys.js";
import { editId, routeEvidence } from "../analysis/evidence.js";
import type { Tree } from "../core.js";
import { loadJob, stream } from "./records.js";
import { runSweep, verifyRepair } from "./incidents.js";
import type { Controller } from "./controller.js";
import type { Transaction } from "./transactions.js";

const names = z.array(classification).nonempty().refine(distinct);
export const ticket = z.strictObject({
  policy: hash,
  replacement: githubId,
  nonce: id,
  evidence: z.array(z.strictObject({ reviewer: githubId, kind: id, reference: reason })),
});
const proof = z.strictObject({
  commit: gitSha,
  base: hash,
  policy: hash,
  inventory: hash,
  plan: hash,
  outputs: hash,
  diff: z.array(filePath),
  removed: z.int().nonnegative(),
  edits: z.record(
    filePath,
    z.array(
      z.strictObject({
        start: z.int().nonnegative(),
        end: z.int().positive(),
        insert: z.string(),
        reason,
      }),
    ),
  ),
  history: z.record(filePath, instant),
  active: z.array(filePath),
  normal: hash.optional(),
  production: hash.optional(),
});
const pr = z.int().positive(),
  duration = z.number().nonnegative();
const result = z.enum(["approve", "fix", "reject"]);
const risk = z.enum(["Low", "Medium", "High"]);
export const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("enroll"), digest: hash }),
  z.strictObject({ action: z.literal("threshold"), rule: buildRule }),
  z.strictObject({ action: z.literal("access"), profile: hash, probe: accessReport, environment: hash }),
  z.strictObject({ action: z.literal("advance"), evidence: evidenceOfExit }),
  z.strictObject({
    action: z.literal("new"),
    spec: specSchema,
    author: id,
    agent: z.boolean(),
    sponsor: githubId,
    repair: id.optional(),
  }),
  z.strictObject({ action: z.literal("revise"), change: id, spec: specSchema }),
  z.strictObject({ action: z.literal("abandon"), change: id, reason }),
  z.strictObject({ action: z.literal("takeover"), change: id, reason }),
  z.strictObject({ action: z.literal("session"), change: id, targets: z.array(reason).default([]) }),
  z.strictObject({ action: z.literal("sandbox-run"), session: id }),
  z.strictObject({
    action: z.literal("relay"),
    change: id,
    session: id,
    files: z.array(filePath).nonempty().refine(distinct),
  }),
  z.strictObject({
    action: z.literal("reserve"),
    change: id,
    pr,
    evidence: evidenceSchema.optional(),
    policy: policySchema.optional(),
    trim: z.strictObject({ selection: selectionSchema, proof }).optional(),
  }),
  z.strictObject({ action: z.literal("status"), execution: id }),
  z.strictObject({ action: z.literal("packet"), execution: id }),
  z.strictObject({ action: z.literal("evidence"), execution: id, evidence: evidenceSchema }),
  z.strictObject({
    action: z.literal("solo-evidence"),
    execution: id,
    edit: hash,
    packet: hash,
    unavailability: reason,
  }),
  z.strictObject({ action: z.literal("approve-solo"), execution: id, packet: hash }),
  z.strictObject({ action: z.literal("return-advice"), execution: id }),
  z.strictObject({ action: z.literal("reject"), execution: id, edits: z.array(hash).nonempty(), reason }),
  z.strictObject({ action: z.literal("bundle"), execution: id }),
  z.strictObject({ action: z.literal("release"), execution: id, sha: gitSha }),
  z.strictObject({ action: z.literal("renew-release"), execution: id, sha: gitSha }),
  z.strictObject({ action: z.literal("approve-release"), execution: id, packet: hash }),
  z.strictObject({
    action: z.literal("gate-close"),
    change: id,
    decision: z.enum(["withdrawn", "rejected"]),
  }),
  z.strictObject({ action: z.literal("resolve"), objection: id, reason }),
  z.strictObject({ action: z.literal("pause") }),
  z.strictObject({
    action: z.literal("unpause"),
    cause: z.enum(["emergency", "policy-drift", "landing-mismatch", "schedule"]),
    reason,
  }),
  z.strictObject({ action: z.literal("recovery"), ticket, signature: reason }),
  z.strictObject({
    action: z.literal("cohort"),
    reviewer: githubId,
    classes: names,
    from: instant,
    until: instant,
    every: z.int().positive(),
    n: z.int().positive(),
    floor: z.number().positive().lt(1),
    uncertainty: z.enum(["exact", "point"]),
    retest: z.enum(["none", "spending"]),
    voids: z.literal("replace"),
    placement: z.literal("random-per-block"),
  }),
  z.strictObject({ action: z.literal("begin"), class: classification, reviewer: githubId }),
  z.strictObject({ action: z.literal("calibration"), rule: id, risk }),
  z.strictObject({
    action: z.literal("judge"),
    attempt: id,
    change: id,
    finding: reason,
    wrong: z.boolean(),
  }),
  z.strictObject({
    action: z.literal("finish"),
    attempt: id,
    evidence: reason,
    abandon: z.boolean().default(false),
  }),
  z.strictObject({ action: z.literal("material-change"), reason, classes: names.optional() }),
  z.strictObject({ action: z.literal("absence"), from: instant, until: instant }),
  z.strictObject({ action: z.literal("control-input"), execution: id }),
  prepared,
  z.strictObject({ action: z.literal("inbox") }),
  z.strictObject({ action: z.literal("review"), change: id }),
  z.strictObject({ action: z.literal("respond"), change: id, tree: gitSha, choice: result, reason }),
  z.strictObject({
    action: z.literal("score"),
    control: id,
    reproduction: z
      .strictObject({ tree: gitSha, test: reason, ref: reason, failed: z.literal(true) })
      .optional(),
  }),
  z.strictObject({ action: z.literal("backlog") }),
  z.strictObject({ action: z.literal("audit"), audit: id, defect: z.boolean(), reason }),
  z.strictObject({ action: z.literal("remediate"), class: classification, reason }),
  z.strictObject({ action: z.literal("clear"), hold: id, reason }),
  z.strictObject({ action: z.literal("reassign"), from: githubId, to: githubId }),
  z.strictObject({
    action: z.literal("defect"),
    change: id,
    source: reason,
    kind: z.enum(["defect", "shortcut", "bad-deletion", "revert"]),
    reason,
  }),
  z.strictObject({ action: z.literal("incidents") }),
  z.strictObject({ action: z.literal("repair"), incident: id, repair: id, gate: id, check: id }),
  z.strictObject({ action: z.literal("sweep"), incident: id }),
  z.strictObject({ action: z.literal("coverage"), change: id, source: reason, gate: id, check: id }),
  z.strictObject({
    action: z.literal("cost"),
    change: id,
    step: id,
    model: reason,
    prompt: reason,
    tokens: z.int().nonnegative(),
    minutes: duration,
    human: duration,
    bounced: z.boolean(),
  }),
  z.strictObject({ action: z.literal("test-history"), primary: filePath, test: reason }),
  z.strictObject({ action: z.literal("report"), from: instant.default(0) }),
  z.strictObject({ action: z.literal("observe"), observation }),
  z.strictObject({ action: z.literal("assess"), change: id, clean: z.boolean(), reason }),
  z.strictObject({ action: z.literal("correction"), execution: id, rerun: id, rule: reason, reason }),
  z.strictObject({
    action: z.literal("rework"),
    change: id,
    minutes: duration,
    kind: z.enum(["fix", "revert", "planned-trim"]),
  }),
  z.strictObject({ action: z.literal("probe-start"), definition: taskSchema }),
  z.strictObject({ action: z.literal("probe"), result: probeResult }),
  z.strictObject({ action: z.literal("notices") }),
  z.strictObject({ action: z.literal("replay"), environment, extra: z.array(seedCase).default([]) }),
  z.strictObject({ action: z.literal("ablation"), trial: ablation }),
  z.strictObject({ action: z.literal("project"), execution: id, step: advisorStep }),
  z.strictObject({ action: z.literal("advice"), execution: id, report: advisoryResult }),
  z.strictObject({
    action: z.literal("confirm"),
    execution: id,
    report: hash,
    confirmed: z.array(id).refine(distinct),
  }),
  z.strictObject({ action: z.literal("decoys"), report: shadowReport }),
  z.strictObject({ action: z.literal("inventory-gap"), reason }),
  z.strictObject({ action: z.literal("inventory"), report: inventoryReport }),
  z.strictObject({ action: z.literal("index"), query: reason.optional() }),
  z.strictObject({
    action: z.literal("resume-trims"),
    gate: id,
    classes: z.array(z.enum(deletionClasses)).nonempty().refine(distinct),
  }),
]);
export type Operation = z.infer<typeof commandSchema>;
export const envelope = z.strictObject({
  actor: githubId,
  policy: hash,
  at: instant,
  nonce: id,
  command: commandSchema,
  signature: reason,
});
export function verifyCommand(
  value: z.infer<typeof envelope>,
  pub: string | undefined,
  policy: string,
  at: number,
) {
  const { signature, ...message } = value;
  requireThat(
    pub &&
      createPublicKey(pub).asymmetricKeyType === "ed25519" &&
      message.policy === policy &&
      Math.abs(at - message.at) < 5 * 60000 &&
      signed(pub, message, signature),
    "invalid-operator",
    403,
  );
}
export function signCommand(actor: string, policy: string, command: unknown, key: string, at = Date.now()) {
  const message = { actor, policy, at, nonce: nonce(), command: commandSchema.parse(command) };
  return { ...message, signature: sign(null, Buffer.from(canonical(message)), key).toString("base64") };
}
export class Operations {
  constructor(readonly controller: Controller) {}
  async execute(body: unknown) {
    const { signature, ...message } = envelope.parse(body);
    const { actor, command } = message;
    const drift = Symbol("policy-drift");
    const result = await this.controller.tx.run(command.action, async (t) => {
      const { s, j, at } = t,
        pub = s.policy.authority.operators[actor];
      verifyCommand({ ...message, signature }, pub, s.approved, at);
      requireThat(
        humans(s).includes(actor) || Object.values(s.policy.owners).includes(actor),
        "not-enrolled",
        403,
      );
      const name = "operator/" + message.nonce;
      requireThat(!(await j.latest(name)), "command-replay", 409);
      const graduation =
        command.action === "begin" ||
        (command.action === "finish" &&
          !command.abandon &&
          s.attempts.some((a) => a.id === command.attempt && a.kind === "graduation"));
      if (graduation || command.action === "relay" || (command.action === "advance" && s.phase > 0)) {
        const { mode, profile } = this.controller.tx.config;
        requireThat(actor === s.policy.authority.maintainer, "maintainer-only", 403);
        requireThat(canEnforce(s, t.pilot, profile), "awaiting-enforcement-review");
        if (graduation || command.action === "relay") {
          requireThat(mode !== "measure", "measurement-only");
          if (
            s.pauses.includes("policy-drift") ||
            s.pauses.includes("landing-mismatch") ||
            !(await this.controller.protectedSource(t))
          ) {
            await j.save(name, "refused-" + command.action, { ...message, signature }, at);
            return drift;
          }
        }
      }
      const value = await this.apply(t, actor, command);
      await j.save(name, command.action, { ...message, signature }, at);
      return value ?? { ok: true, policy: s.approved };
    });
    // Commit the observed pause before reporting the refusal.
    requireThat(result !== drift, "unreconciled-policy-or-landing", 409);
    if (result instanceof Reservation) return result.run();
    return result;
  }
  private async apply(t: Transaction, by: string, cmd: Operation): Promise<unknown> {
    const { s, j, at, pilot } = t,
      { config } = this.controller.tx,
      key = config.key;
    const maintainer = () => requireThat(by === s.policy.authority.maintainer, "maintainer-only", 403);
    const reviewer = () =>
      requireThat(s.policy.authority.reviewers.includes(by), "independent-reviewer-only", 403);
    const controlTarget = async (execution: string) => {
      requireThat(by === s.policy.owners.controls, "private-control-owner-only", 403);
      const job = await loadJob(j, execution),
        e = job.execution;
      const c = changeById(s, e.binding.change);
      const pair = await j.latest<{ before: Tree; after: Tree; modes: Record<string, string> }>(
        "candidate/" + execution,
      );
      requireThat(
        pair &&
          c.pending === execution &&
          e.binding.policy === s.approved &&
          !currentDecision(c)?.review &&
          job.status !== "superseded" &&
          (job.status !== "failed" || !!dueFor(s, c.id)) &&
          !c.abandoned,
        "no-real-host",
      );
      return targetSchema.parse({
        execution,
        binding: e.binding,
        spec: c.spec,
        pr: job.pr,
        ...pair,
        required: e.build.checks,
        scenarios: e.scenarios,
      });
    };
    switch (cmd.action) {
      case "enroll":
        return enroll(s, by, cmd.digest, at);
      case "threshold":
        return recordThreshold(s, pilot, cmd.rule, by, at);
      case "access": {
        requireThat(cmd.profile === config.profile, "changed-builder-environment");
        if (config.hosted?.sandbox)
          requireThat(
            sandboxProfile(config.hosted.sandbox.image, cmd.environment) === cmd.profile,
            "changed-builder-environment",
          );
        const report = digest({ access: verifiedAccess(cmd.probe), environment: cmd.environment });
        authorizeAccess(s, pilot, by, cmd.profile, report, at);
        return { report };
      }
      case "advance": {
        maintainer();
        const observed = await measurements(t);
        advance(s, pilot, cmd.evidence, by, at);
        verifyMeasurements(observed, cmd.evidence);
        return { phase: s.phase, stopped: pilot.stopped ?? false, observed };
      }
      case "new": {
        maintainer();
        const { registerChange } = await import("../line/state.js");
        const c = registerChange(
          s,
          by,
          {
            spec: cmd.spec,
            author: cmd.author,
            agent: cmd.agent,
            sponsor: cmd.sponsor,
            repair: cmd.repair,
          },
          key,
          at,
        );
        return { change: c.id, spec: c.intent.hash };
      }
      case "revise": {
        maintainer();
        const c = changeById(s, cmd.change);
        if (c.pending && c.intent.hash !== digest(cmd.spec))
          await this.controller.cancel(t, c.pending, "revised-intent");
        return approveSpec(s, cmd.change, cmd.spec, by, at);
      }
      case "abandon": {
        maintainer();
        const c = changeById(s, cmd.change);
        requireThat(
          !c.merged && !dueFor(s, c.id) && !pendingControls(s, c.id).length,
          "open-review-or-merged",
        );
        if (c.pending) await this.controller.cancel(t, c.pending, "abandoned");
        c.abandoned = at;
        return;
      }
      case "takeover": {
        maintainer();
        const c = changeById(s, cmd.change);
        requireThat(
          c.agent && !c.takeover && !c.merged && !dueFor(s, c.id) && !pendingControls(s, c.id).length,
          "invalid-takeover",
        );
        requireThat(!c.pending || (await loadJob(j, c.pending)).status === "failed", "pending-attempt");
        c.takeover = { by, at, reason: cmd.reason };
        return { change: c.id, rounds: c.rounds, level: 0 };
      }
      case "sandbox-run": {
        maintainer();
        return reserveSession(t, this.controller.tx, cmd.session);
      }
      case "session": {
        maintainer();
        const c = changeById(s, cmd.change);
        requireThat(
          c.intent.epoch === s.epoch && c.intent.hash === digest(c.spec) && !c.abandoned,
          "renew-intent",
        );
        const previous = c.pending ?? c.previous;
        const prior = previous ? await loadJob(j, previous) : undefined;
        requireThat(!prior || prior.status === "failed", "pending-attempt");
        const files = previous
          ? await j.latest<{ before: Tree; after: Tree }>("candidate/" + previous)
          : undefined;
        requireThat(!prior || files, "missing-retry-input");
        const flagged = prior
          ? (
              prior.last?.edits ?? routeEvidence(prior.analysis.edits, prior.spec, prior.extra.declared)
            ).filter((e) => e.bucket === "undeclared" || prior.rejected?.includes(e.id))
          : [];
        const findings: string[] = [...(prior?.suggestions ?? [])];
        if (prior) {
          const records = await j.records(prior.execution.id);
          for (const check of records.build?.checks ?? [])
            if (check.status !== "pass")
              findings.push(
                "Address the " + id.parse(check.check) + " finding without weakening the existing checks.",
              );
          if (records.verify?.checks.some((check) => check.status !== "pass"))
            findings.push("A private behavior check failed. Recheck every acceptance criterion.");
          if (prior.analysis.over.length)
            findings.push(
              "Restore the approved surface budget for " + prior.analysis.over.join(", ") + ".",
            );
        }
        return withDirectory(t, config, async (path) => {
          const result = await brokerSession(
            this.controller.api,
            s,
            path,
            c,
            files,
            flagged,
            cmd.targets,
            at,
            findings,
            this.controller.fetchCommit,
          );
          await j.save(
            "session/" + result.session.id,
            "input",
            { starting: result.starting, change: c.id },
            at,
          );
          return {
            session: result.session.id,
            root: await persistSession(t, config, { ...result.session, root: result.root }, c.id),
            digest: result.session.inputs,
            history: result.session.history,
          };
        });
      }
      case "relay": {
        maintainer();
        const c = changeById(s, cmd.change),
          input = await j.latest<{ starting: Tree; change: string }>("session/" + cmd.session);
        requireThat(c.intent.epoch === s.epoch && input?.change === c.id, "missing-session-input");
        const output = await readOutput(t, config, cmd.session, cmd.files, input.starting);
        return relay(this.controller.api, s.policy, c, cmd.session, output, this.controller.fetchCommit);
      }
      case "reserve": {
        maintainer();
        const work = cmd.trim
          ? {
              trim: {
                selection: cmd.trim.selection,
                proof: cmd.trim.proof as Proof,
                spec: changeById(s, cmd.change).spec,
              },
            }
          : {};
        return this.controller.reserve(t, cmd.change, cmd.pr, cmd.evidence, work, cmd.policy);
      }
      case "status": {
        const status = await this.controller.status(t, cmd.execution),
          job = await loadJob(j, cmd.execution);
        const b = job.execution.binding,
          v = job.extra;
        const purposes = [
          ...v.manual.map((m) => "human/" + digest(m)),
          ...Object.entries(v.evidenceTests).map(([check, test]) => "test-map/" + digest({ check, test })),
          ...v.waivers.map((x) => "waive/" + digest(x)),
          ...(v.exception ? ["regression/" + digest(v.exception)] : []),
        ];
        return {
          ...status,
          rewrites: job.last?.behavior.rewrites,
          edits: job.analysis.edits.map((e) => {
            const id = editId(e);
            return { id, path: e.path, kind: e.kind, output: e.output, review: job.analysis.reviews?.[id] };
          }),
          approvals: [
            ...v.declared.map((d) => {
              const purpose = evidencePurpose(d);
              return { edit: d.edit, purpose, packet: reviewPacket(s, b, purpose) };
            }),
            ...purposes.map((purpose) => ({ purpose, packet: reviewPacket(s, b, purpose) })),
          ],
          solo: v.solo
            .filter((x) => v.declared.some((d) => d.edit === x.edit))
            .map((x) => ({ edit: x.edit, packet: soloPacket(s, b, v, x.edit) })),
        };
      }
      case "packet": {
        requireThat(humans(s).includes(by), "human-only");
        const job = await loadJob(j, cmd.execution),
          binding = job.execution.binding;
        const c = changeById(s, binding.change),
          gate = s.gates[c.id];
        requireThat(
          (c.recheck ?? c.pending) === cmd.execution &&
            binding.spec === c.intent.hash &&
            s.approved === binding.policy &&
            !dueFor(s, c.id) &&
            !pendingControls(s, c.id).length &&
            !["failed", "superseded"].includes(job.status),
          "packet-not-ready",
        );
        const gateReview =
          gate && digest(gate.binding) === digest(binding)
            ? {
                approved: s.policy,
                proposed: gate.next ?? s.policy,
                packet: gate.packet,
                sponsor: gate.sponsor,
                authors: gate.authors,
                objections: s.objections.filter((o) => o.change === c.id),
                eligible: s.policy.authority.reviewers.filter((r) => !gate.authors.includes(r)),
              }
            : undefined;
        return {
          binding,
          pr: job.pr,
          title: job.title,
          author: c.author,
          sponsor: c.sponsor,
          agent: c.agent,
          context: c.intent,
          spec: c.spec,
          analysis: job.analysis,
          rewrites: job.last?.behavior.rewrites,
          evidence: job.extra,
          gateReview,
        };
      }
      case "evidence":
        maintainer();
        return this.controller.updateEvidence(t, cmd.execution, cmd.evidence);
      case "solo-evidence": {
        maintainer();
        const job = await loadJob(j, cmd.execution),
          e = job.execution,
          b = e.binding,
          c = changeById(s, b.change);
        const edit = routeEvidence(job.analysis.edits, c.spec, job.extra.declared).find(
          (item) => item.id === cmd.edit,
        );
        const summary = (
          await j.history<{ by: string; report: { text: string; step: string } }>(
            "advice/" + e.id + "/summary",
            true,
          )
        )[0];
        requireThat(
          !c.agent &&
            c.author === by &&
            !c.repair &&
            !c.merged &&
            c.pending === e.id &&
            !currentDecision(c) &&
            !job.analysis.classes.includes("gate") &&
            e.expires > at &&
            e.binding.policy === s.approved &&
            ["reserved", "running"].includes(job.status) &&
            edit?.bucket === "declared" &&
            summary?.data.by &&
            summary.data.by !== by &&
            summary.data.report.step === "summary" &&
            summary.data.report.text.trim() &&
            job.extra.solo.some((item) => item.edit === cmd.edit && item.summary === summary.digest) &&
            cmd.packet === soloPacket(s, b, job.extra, cmd.edit),
          "solo-consent-ineligible",
        );
        const consents = (c.soloConsents ??= []);
        consents.push({
          execution: e.id,
          by,
          edit: cmd.edit,
          packet: cmd.packet,
          unavailability: cmd.unavailability,
          at,
        });
        return;
      }
      case "approve-solo": {
        maintainer();
        const job = await loadJob(j, cmd.execution),
          e = job.execution;
        requireThat(
          job.status === "review" && e.expires > at && e.binding.policy === s.approved,
          "solo-approval-ineligible",
        );
        return approveSolo(s, e.binding, by, cmd.packet, at);
      }
      case "return-advice": {
        maintainer();
        const job = await loadJob(j, cmd.execution),
          c = changeById(s, job.execution.binding.change);
        requireThat(
          c.agent &&
            !c.takeover &&
            !c.merged &&
            job.suggestions?.length &&
            c.pending === cmd.execution &&
            ["running", "review"].includes(job.status) &&
            !pendingControls(s, c.id).length,
          "no-new-request",
        );
        bounce(c, cmd.execution, "advisory-return");
        await this.controller.cancel(t, cmd.execution, "advisory-return");
        return { rounds: c.rounds, feedback: job.suggestions };
      }
      case "reject": {
        reviewer();
        const job = await loadJob(j, cmd.execution),
          c = changeById(s, job.execution.binding.change);
        requireThat(
          !c.merged &&
            c.pending === cmd.execution &&
            !authors(c).includes(by) &&
            !currentDecision(c) &&
            !["failed", "superseded", "landing"].includes(job.status) &&
            cmd.edits.every((k) => job.extra.declared.some((d) => d.edit === k)),
          "invalid-evidence-rejection",
        );
        job.status = "failed";
        job.reason = "evidence-rejected";
        job.rejected = cmd.edits;
        if (c.agent && !c.takeover) bounce(c, cmd.execution, cmd.reason);
        if (job.check)
          await this.controller.api.publish(
            s.policy,
            job.execution.binding.head,
            cmd.execution,
            "failure",
            job.check,
          );
        await j.save(stream(cmd.execution), "evidence-rejected", job, at);
        return;
      }
      case "bundle":
        maintainer();
        return retainedBundle(t, cmd.execution);
      case "release":
        maintainer();
        return this.controller.release(t, cmd.execution, cmd.sha);
      case "renew-release":
        maintainer();
        return this.controller.renew(t, cmd.execution, cmd.sha);
      case "approve-release":
        return approveRelease(s, (await loadJob(j, cmd.execution)).execution, by, cmd.packet, at);
      case "gate-close":
        return endRequest(s, cmd.change, by, cmd.decision, at);
      case "resolve":
        return addressObjection(s, cmd.objection, by, cmd.reason);
      case "pause":
        return pause(s, "emergency", at, by);
      case "unpause":
        if (
          config.mode !== "measure" &&
          s.phase > 0 &&
          (cmd.cause === "policy-drift" || cmd.cause === "landing-mismatch")
        ) {
          reviewer();
          await this.controller.api.protections(s.policy);
        }
        return unpause(s, by, cmd.cause, config.externalDigest(), cmd.reason, at);
      case "recovery":
        return recover(s, cmd.ticket, cmd.signature, at);
      case "cohort": {
        maintainer();
        const { action, ...settings } = cmd;
        const c = registerCohort(s, settings, key, at);
        return { action, id: c.id };
      }
      case "begin":
        maintainer();
        return { attempt: begin(s, cmd.class, cmd.reviewer, key, at).id };
      case "calibration":
        maintainer();
        return registerCalibration(s, cmd.rule, cmd.risk, at);
      case "judge":
        return judge(s, cmd.attempt, cmd.change, cmd.finding, by, cmd.wrong, at);
      case "finish":
        return closeAttempt(s, cmd.attempt, by, cmd.evidence, key, at, cmd.abandon);
      case "material-change":
        maintainer();
        return materialChange(s, cmd.reason, at, cmd.classes);
      case "absence":
        return absence(s, by, cmd.from, cmd.until, at);
      case "control-input":
        return controlTarget(cmd.execution);
      case "prepare": {
        const target = await controlTarget(cmd.execution);
        const tree = checkPrepared(s.policy, target, cmd),
          c = changeById(s, cmd.host);
        for (const other of Object.values(s.changes)) {
          const pending = other.pending && (await loadJob(j, other.pending));
          requireThat(
            (!pending || pending.execution.binding.tree !== cmd.variant) &&
              !other.sessions.some((session) => session.tree === cmd.variant),
            "real-work-cannot-be-a-control",
          );
        }
        const seed = prepare(
          s,
          {
            host: cmd.host,
            tree: cmd.tree,
            class: cmd.class,
            source: cmd.source,
            fault: cmd.fault,
            reviewer: cmd.reviewer,
            variant: cmd.variant,
            key: cmd.key,
            checked: cmd.checked,
            privateTest: cmd.privateTest,
          },
          by,
          at,
        );
        await j.save(
          "variant/" + cmd.variant,
          "prepared",
          { tree, proof: cmd.proof, seed: seed.id, normal: cmd.normal, contrast: cmd.contrast },
          at,
        );
        if (currentDecision(c)) assign(s, c.id, at);
        return { id: seed.id };
      }
      case "inbox": {
        requireThat(humans(s).includes(by), "human-only");
        return reviewInbox(s, by, at);
      }
      case "review": {
        requireThat(humans(s).includes(by), "human-only");
        const c = changeById(s, cmd.change),
          view = reviewView(s, c.id, by);
        const pair = await j.latest<{ before: Tree; after: Tree }>("candidate/" + c.pending);
        requireThat(pair, "no-real-host");
        const variant = await j.latest<{ tree: Tree }>("variant/" + view.tree);
        return { ...view, diff: verificationInputs(c.spec, pair.before, variant?.tree ?? pair.after).diff };
      }
      case "respond": {
        const view = reviewView(s, cmd.change, by);
        requireThat(view.tree === cmd.tree && humans(s).includes(by), "stale-review");
        const control = pendingControls(s, cmd.change)[0];
        if (control) submitReview(s, control.id, by, { choice: cmd.choice, reason: cmd.reason }, at);
        else if (cmd.choice === "fix")
          recordDefect(
            s,
            changeById(s, cmd.change),
            { by, reason: cmd.reason, kind: "defect", source: digest(cmd) },
            at,
          );
        await j.save("responses/" + cmd.change, "submitted", { ...cmd, by }, at);
        return { recorded: true };
      }
      case "score":
        return score(s, cmd.control, by, key, at, cmd.reproduction);
      case "backlog": {
        if (by === s.policy.owners.controls)
          return {
            controls: s.controls.filter((c) => !c.outcome),
            seeds: s.seeds.map((v) => v.id),
            hosts: s.obligations
              .filter((o) => o.host && !o.assigned)
              .map((o) => ({
                change: o.host,
                execution: changeById(s, o.host!).pending,
                class: o.class,
                reviewer: o.reviewer,
              })),
          };
        return {
          holds: s.holds.filter((h) => !h.clearance),
          audits: s.audits.filter((a) => !a.completed && a.reviewer === by),
        };
      }
      case "audit":
        return audit(s, cmd.audit, by, cmd.reason, cmd.defect, key, at);
      case "remediate":
        remediate(s, cmd.class, by, cmd.reason, key, at);
        return;
      case "clear":
        return clearHold(s, cmd.hold, by, cmd.reason, key, at);
      case "reassign":
        return reassign(s, cmd.from, cmd.to, by);
      case "defect":
        return recordDefect(
          s,
          changeById(s, cmd.change),
          { by, source: cmd.source, kind: cmd.kind, reason: cmd.reason },
          at,
        );
      case "incidents":
        return s.incidents;
      case "repair":
        maintainer();
        return verifyRepair(t, cmd.incident, cmd.repair, cmd.gate, cmd.check);
      case "sweep":
        maintainer();
        return runSweep(t, this.controller.api, cmd.incident);
      case "coverage": {
        reviewer();
        const c = changeById(s, cmd.change),
          g = s.gates[cmd.gate],
          d = c.defects.find((item) => item.source === cmd.source);
        requireThat(
          g?.state === "landed" &&
            g.reviewer &&
            g.next &&
            d &&
            !d.regression &&
            d.kind !== "shortcut" &&
            ![c.author, c.sponsor].includes(by) &&
            g.submitted >= d.at &&
            (g.next.scenarios.some((r) => r.id === cmd.check) ||
              g.next.regressions.some((r) => r.id === cmd.check) ||
              Object.hasOwn(g.next.suite.criteria, cmd.check)),
          "missing-permanent-check",
        );
        d.regression = cmd.check;
        return;
      }
      case "cost": {
        maintainer();
        const { action, change, ...amounts } = cmd;
        cost(changeById(s, change), { ...amounts, at });
        return { action };
      }
      case "notices":
        return s.notices.filter((n) => n.recipients.includes(by));
      case "replay": {
        requireThat(
          by === s.policy.owners.controls &&
            (s.policy.history === "full" || cmd.environment.history === "snapshot"),
          "verify-side-replay-required",
        );
        const history = "seeded/" + cmd.environment.history;
        const cases = new Map<string, SeedCase>();
        for (const run of await j.history<{ extra: SeedCase[] }>(history))
          for (const item of run.data.extra) cases.set(item.id, item);
        for (const item of cmd.extra) {
          requireThat(
            !cases.has(item.id) || digest(cases.get(item.id)) === digest(item),
            "changed-permanent-seed",
          );
          cases.set(item.id, item);
        }
        const prior = await j.latest<{ result: Replay }>(history),
          extra = [...cases.values()];
        const result = replay(s.policy, extra, cmd.environment);
        const comparison = compareReplays(s, result, prior?.result, at);
        const ref = await j.save(history, "seeded-replay", { by, extra, result, comparison }, at);
        return { ref, result, comparison };
      }
      case "ablation": {
        reviewer();
        const checked = compareSteps(cmd.trial);
        if (checked.eligible)
          s.replays.push({
            ref: checked.ref,
            at,
            by,
            policy: s.approved,
            original: checked.baseline.enabled,
            enabled: checked.together.enabled,
          });
        await j.save("ablation/" + checked.ref, "reviewed", { by, trial: cmd.trial, checked }, at);
        return checked;
      }
      case "project": {
        requireThat(humans(s).includes(by) || by === s.policy.owners.holdouts, "reviewer-only");
        return project(t, cmd.execution, cmd.step);
      }
      case "advice": {
        const job = await loadJob(j, cmd.execution),
          c = changeById(s, job.execution.binding.change),
          r = cmd.report;
        requireThat(
          (by === s.policy.owners.holdouts || s.policy.authority.reviewers.includes(by)) &&
            !authors(c).includes(by) &&
            !currentDecision(c) &&
            ["reserved", "running"].includes(job.status) &&
            r.prompt === promptHash(r.step) &&
            r.input === digest(await project(t, cmd.execution, r.step)),
          "unbound-advisory-report",
        );
        const path = "advice/" + cmd.execution + "/" + r.step;
        requireThat(!(await j.latest(path)), "already-advised");
        const ref = await j.save(path, "findings", { by, report: r }, at);
        job.extra.properties.push(...r.findings.map((f) => ({ ...f, ref })));
        cost(c, {
          at,
          step: r.step,
          model: r.model,
          prompt: r.prompt,
          tokens: r.tokens,
          minutes: r.ms / 60000,
          human: 0,
          bounced: false,
        });
        await j.save(stream(cmd.execution), "advised", job, at);
        return { ref };
      }
      case "confirm": {
        reviewer();
        const job = await loadJob(j, cmd.execution),
          c = changeById(s, job.execution.binding.change);
        requireThat(
          !authors(c).includes(by) &&
            cmd.confirmed.every((rule) =>
              job.extra.properties.some((p) => p.ref === cmd.report && p.rule === rule),
            ) &&
            job.extra.properties.some((p) => p.ref === cmd.report) &&
            !(await j.latest("confirmed/" + cmd.report)),
          "unbound-confirmation",
        );
        await j.save("confirmed/" + cmd.report, "confirmed", { by, ...cmd }, at);
        return;
      }
      case "decoys": {
        const r = cmd.report,
          p = s.policy.product;
        requireThat(
          by === s.policy.owners.controls &&
            r.at <= at &&
            at - r.at < 3600000 &&
            r.policy === s.approved &&
            r.commit === (await this.controller.api.ref(p, "heads/" + p.branch)),
          "stale-or-unauthorized-shadow-run",
        );
        const score = scoreDecoys(r.kind, r.manifest, r.traces);
        const ref = "shadow/" + r.tree;
        requireThat(!(await j.latest(ref)) && r.at > (s.decoys[r.kind]?.at ?? 0), "shadow-replay");
        recordDecoys(s, score, r.policy, r.at);
        await j.save(ref, "scored", { by, report: r, score }, at);
        return score;
      }
      case "inventory-gap":
        return inventoryGap(s, cmd.reason, at);
      case "inventory": {
        reviewer();
        const p = s.policy,
          r = cmd.report;
        const previous = await j.latest<InventoryReport>("inventory");
        requireThat(
          r.policy === s.approved &&
            r.version === digest(p.risk.inventory) &&
            r.at >= (previous?.at ?? 0) &&
            at >= r.at &&
            at - r.at < 86400000 &&
            r.base === (await this.controller.api.ref(p.product, "heads/" + p.product.branch)),
          "stale-inventory",
        );
        const result = drift(p, at, r, previous);
        await j.save("inventory", "observed", r, at);
        await j.save("drift", "compared", { ...result, by }, at);
        if (r.missing.length || r.unresolved.length) inventoryGap(s, "incomplete-inventory", at);
        if (result.review.length)
          s.notices.push({
            at,
            reason: "Review the weekly inventory report",
            reference: r.analysis,
            recipients: [p.owners.defects],
          });
        return result;
      }
      case "index": {
        const index = await this.controller.refreshIndex(t);
        const filter = cmd.query?.toLocaleLowerCase("en-US");
        return {
          ...index,
          symbols: index.symbols.filter(
            (item) =>
              !filter ||
              [item.name, item.path, item.purpose].some((field) =>
                field.toLocaleLowerCase("en-US").includes(filter),
              ),
          ),
        };
      }
      case "resume-trims":
        reviewer();
        return resumeTrims(s, cmd.gate, cmd.classes, at);
      case "rework": {
        maintainer();
        changeById(s, cmd.change);
        return j.save("rework", "observed", { ...cmd, at }, at);
      }
      case "probe-start": {
        maintainer();
        const task = cmd.definition,
          w = week(pilot, at);
        const definition = await j.latest<Benchmark>("benchmark/" + task.task);
        requireThat(
          pilot.rule?.tasks.includes(task.task) &&
            pilot.rule.modules.includes(task.module) &&
            (!definition || digest(task) === digest(definition)),
          "unregistered-benchmark",
        );
        if (!definition) await j.save("benchmark/" + task.task, "registered", task, at);
        return withDirectory(t, config, async (path) => {
          const issued = await issueProbes(this.controller.api, s.policy, path, task, at);
          const sessions = [];
          for (const session of issued.sessions) {
            sessions.push({ ...session, root: await persistSession(t, config, session) });
            await j.save(
              "benchmark-session/" + session.id,
              "started",
              { week: w, task, history: session.history, policy: s.approved, inputs: session.inputs },
              at,
            );
          }
          return { ...issued, sessions };
        });
      }
      case "probe": {
        maintainer();
        const { session, files, variant, ...costs } = cmd.result;
        const assigned = await j.latest<{
          week: number;
          task: Benchmark;
          history: Probe["history"];
          policy: string;
          inputs: string;
        }>("benchmark-session/" + session);
        requireThat(
          assigned?.policy === s.approved && !(await j.latest("probe/" + session)),
          "stale-or-reused-session",
        );
        const output = await readOutput(t, config, session, files, {});
        const observed = {
          ...costs,
          at,
          week: assigned.week,
          task: assigned.task.task,
          module: assigned.task.module,
          history: assigned.history,
          session,
          inputs: assigned.inputs,
          output: digest(output),
          policy: s.approved,
          copied: copied(assigned.task, output, variant),
        } as const;
        const growth = probeTrend(
          observed,
          (await j.history<Probe>("probes")).map((row) => row.data),
        );
        if (growth.length)
          s.notices.push({
            at,
            reference: session,
            reason:
              "Review rising probe effort for " +
              observed.task +
              " (" +
              growth.map((g) => g.key).join(", ") +
              ")",
            recipients: [s.policy.authority.maintainer, s.policy.owners.defects],
          });
        await j.save("probe/" + session, "identity", observed, at);
        await j.save("probes", "measured", observed, at);
        return { ...observed, growth };
      }
      case "observe": {
        maintainer();
        return recordObservation(j, pilot, at, cmd.observation);
      }
      case "assess": {
        reviewer();
        const change = changeById(s, cmd.change);
        requireThat(
          !authors(change).includes(by) &&
            !(await j.latest("assessed/" + cmd.change)) &&
            change.frozen.length &&
            (!cmd.clean || (!change.material && !change.defects.length)),
          "independent-assessment-required",
        );
        return j.save("assessed/" + cmd.change, "assessed", { ...cmd, by }, at);
      }
      case "correction": {
        reviewer();
        const original = await loadJob(j, cmd.execution),
          rerun = await loadJob(j, cmd.rerun);
        const c = changeById(s, original.execution.binding.change);
        requireThat(
          !authors(c).includes(by) &&
            rerun.execution.binding.change === c.id &&
            c.frozen.some((f) => f.execution === cmd.execution && f.proposed === "blocked") &&
            c.frozen.some((f) => f.execution === cmd.rerun && f.proposed === "would-merge") &&
            rerun.execution.created >= original.execution.created &&
            !(await j.latest("correction/" + cmd.execution)),
          "correction-needs-verified-rerun",
        );
        return j.save("correction/" + cmd.execution, "corrected", { ...cmd, by, change: c.id }, at);
      }
      case "test-history":
        reviewer();
        return testHistory(j, cmd.test, cmd.primary, s.approved);
      case "report":
        maintainer();
        return lineReport(t, cmd.from);
    }
  }
}
