import { z } from "zod";
import { digest, gitSha, id, LineError, requireThat, sha256, type Tree } from "../core.js";
import { compiledSurface } from "../analysis/emitted.js";
import { analyze } from "../analysis/diff.js";
import { symbolIndex } from "../analysis/syntax.js";
import { fetchMain } from "./incidents.js";
import { parseJSON } from "../transport.js";
import type { InventoryReport } from "../inspection/drift.js";
import { routeEvidence } from "../analysis/evidence.js";
import { titleFor } from "../broker.js";
import { authenticateWebhook, GitHub, type Pull } from "../github.js";
import { evidenceSchema, type Evidence } from "../line/behavior.js";
import { checkGate, pause, reconcilePolicy, requestGate } from "../line/governance.js";
import { attachExecution, bounce, freeze, landed, recordApproval, released } from "../line/lifecycle.js";
import { requestImprovements } from "../line/advice.js";
import { canEnforce } from "../line/phases.js";
import { changeById, currentDecision, pendingControls, type Change } from "../line/state.js";
import { dueFor } from "../line/controls.js";
import {
  approver,
  bundle,
  decide,
  releasePacket,
  reviewPacket,
  type Context,
  type Decision,
} from "../line/verdict.js";
import type { Policy } from "../policy.js";
import {
  reserve,
  registerDispatch,
  verifyRecords,
  type Binding,
  type Records,
} from "../records/contract.js";
import { checkoutPair, fetchExact } from "../source.js";
import { checkSelectionAtLanding } from "../trim/supervised.js";
import { loadJob, stream, type Job, type Work } from "./records.js";
import { Transactions, type Transaction } from "./transactions.js";

export type FetchPair = typeof checkoutPair;
export class Controller {
  constructor(
    readonly tx: Transactions,
    readonly api: GitHub,
    private read: FetchPair = checkoutPair,
    readonly fetchCommit = fetchExact,
  ) {}
  async webhook(delivery: string, event: string, signature: string, bytes: Buffer) {
    authenticateWebhook(bytes, signature, this.tx.config.webhookSecret);
    id.parse(delivery);
    const payload = z
      .object({
        repository: z.object({ id: z.int() }),
        number: z.int().optional(),
        pull_request: z.object({ number: z.int() }).optional(),
        action: z.string().optional(),
        ref: z.string().optional(),
        after: gitSha.optional(),
      })
      .parse(parseJSON(bytes));
    return this.tx.run("webhook", async ({ j, s, at }) => {
      requireThat(String(payload.repository.id) === s.policy.product.id, "unregistered-product", 403);
      if (!(await j.delivery(delivery, sha256(bytes)))) return { duplicate: true };
      const pr = payload.pull_request?.number ?? payload.number;
      if (event === "merge_group") {
        // The reference installation uses strict serialized PRs. An unexpected native queue must not reuse their authority.
        pause(s, "landing-mismatch", at);
        return { accepted: false, reason: "unregistered-native-queue" };
      }
      if (event === "push" && payload.ref === "refs/heads/" + s.policy.product.branch) {
        await j.save("main", "refresh-index", { delivery, at, head: payload.after }, at);
      }
      if (pr && ["pull_request", "pull_request_review"].includes(event)) {
        const c = Object.values(s.changes).find((v) => v.pulls.includes(pr));
        if (c?.pending) {
          const job = await loadJob(j, c.pending);
          if (job.pr === pr && !c.merged) {
            const gate = s.gates[c.id];
            if (gate?.state === "open") {
              delete gate.reviewer;
              delete gate.review;
            }
            await j.save("wake/" + job.execution.id, "reread-pr", { delivery, pr, at }, at);
          }
        }
      }
      return { accepted: true };
    });
  }
  async reserve(
    t: Transaction,
    change: string,
    pr: number,
    extra: Evidence = evidenceSchema.parse({}),
    work: Work = {},
    next?: Policy,
  ) {
    const { s, j, at } = t,
      c = changeById(s, change),
      p = s.policy;
    requireThat(
      c.intent.epoch === s.epoch &&
        c.intent.hash === digest(c.spec) &&
        !c.merged &&
        !dueFor(s, c.id) &&
        !pendingControls(s, c.id).length,
      "renew-intent",
    );
    const live = await this.api.candidate(p.product, pr);
    const session = c.sessions.findLast((x) => x.head === live.head && x.pull === pr);
    const agent = c.agent && !c.takeover;
    const title = agent ? titleFor(c) : live.pull.title;
    requireThat(live.pull.title === title && title.trim() && !/[\r\n]/.test(title), "untrusted-title");
    if (agent)
      requireThat(
        c.rounds < 2 &&
          c.pulls.includes(pr) &&
          session?.base === live.base &&
          session.tree === live.tree &&
          session.spec === c.intent.hash &&
          session.id === c.sessions.at(-1)?.id,
        "unbrokered-head",
      );
    else if (c.takeover)
      requireThat(
        live.pull.user.type === "User" && live.pull.user.id === c.takeover.by && !session,
        "unverified-takeover",
      );
    else
      requireThat(
        live.pull.user.type === "User" && live.pull.user.id === c.author && c.sponsor === c.author,
        "unverified-human-author",
      );
    const token = await this.api.tokens.token(p.product, { contents: "read" });
    const pair = this.read(p.product, live, token, this.fetchCommit);
    if (session) requireThat(session.output === digest(pair.after), "session-output-mismatch");
    const a = analyze(pair.before, pair.after, c.spec, p);
    routeEvidence(a.edits, c.spec, extra.declared);
    requireThat(a.hash === pair.diff, "diff-mismatch");
    requireThat(!next || a.classes.includes("gate"), "policy-requires-gate");
    requireThat(!!c.spec.standing === !!work.trim, "missing-or-unexpected-trim");
    if (work.trim) {
      const trim = work.trim;
      requireThat(
        trim.proof.commit === live.base &&
          trim.proof.outputs === digest(pair.after) &&
          trim.proof.base === digest(pair.before) &&
          trim.proof.policy === s.approved &&
          digest(trim.spec) === c.intent.hash &&
          trim.proof.plan === digest(trim.selection),
        "unbound-proof",
      );
      trim.pull = pr;
      if (trim.selection.kind === "D4") {
        const report = await j.latest<InventoryReport>("inventory"),
          flag = trim.selection.flag;
        requireThat(
          report?.policy === s.approved &&
            report.base === live.base &&
            report.tree === digest(pair.before) &&
            flag &&
            flag.validUntil > at &&
            trim.selection.targets.every(
              (target) =>
                target.name &&
                report.flags[target.name] &&
                digest(report.flags[target.name]) === digest(flag),
            ) &&
            a.scenarios.some((name) =>
              p.scenarios.some((item) => item.id === name && item.classes.includes("D4")),
            ),
          "unverified-provider-or-behavior",
        );
      }
    }
    const binding: Binding = {
      product: p.product.id,
      change: c.id,
      base: live.base,
      head: live.head,
      tree: live.tree,
      checkSha: live.head,
      spec: c.intent.hash,
      diff: a.hash,
      policy: s.approved,
    };
    const e = reserve(
      binding,
      p,
      {
        phase: s.phase,
        scenarios: a.scenarios,
        regression: c.spec.bug,
        trim: !!work.trim,
        inputs: digest(work),
      },
      this.tx.config.challengeKey,
      at,
    );
    const previous = c.pending ?? c.previous;
    const old = previous && (await loadJob(j, previous));
    if (old) {
      requireThat(!old.published, "reconcile-landing-first");
      if (agent && (c.advice.includes("bounce/" + old.execution.id) || old.reason === "revised-intent"))
        requireThat(pr !== old.pr && live.head !== old.execution.binding.head, "fresh-session-required");
      old.execution.superseded = e.id;
      if (old.check && old.status !== "failed" && old.status !== "superseded")
        await this.api.publish(
          s.policy,
          old.execution.binding.checkSha,
          old.execution.id,
          "failure",
          old.check,
        );
      old.status = "superseded";
      await j.save(stream(old.execution.id), "superseded", old, at);
    }
    attachExecution(s, e, pr, at);
    const job: Job = {
      pr,
      title,
      spec: c.spec,
      intent: c.intent,
      execution: e,
      analysis: a,
      work,
      extra,
      status: "reserved",
    };
    if (a.classes.includes("gate")) requestGate(s, p.authority.maintainer, binding, at, next);
    await j.save(stream(e.id), "reserved", job, at);
    await j.save(
      "candidate/" + e.id,
      "base-and-candidate",
      { before: pair.before, after: pair.after, modes: pair.modes },
      at,
    );
    return { execution: e.id, binding, analysis: a, gate: s.gates[c.id]?.packet };
  }
  async updateEvidence({ j, s, at }: Transaction, execution: string, evidence: Evidence) {
    const job = await loadJob(j, execution),
      c = changeById(s, job.execution.binding.change);
    requireThat(
      c.pending === execution && !currentDecision(c) && !["failed", "superseded"].includes(job.status),
      "frozen-evidence",
    );
    routeEvidence(job.analysis.edits, c.spec, evidence.declared);
    // A cached decision can describe approval of the previous rationale.
    // Recompute it on the next step, even if its waiting list is identical.
    if (digest(job.extra) !== digest(evidence)) delete job.last;
    job.extra = evidence;
    await j.save(stream(execution), "evidence", job, at);
  }
  async renew(t: Transaction, original: string, sha: string) {
    const { s, j, at } = t,
      p = s.policy,
      prior = await loadJob(j, original),
      b = prior.execution.binding;
    const c = changeById(s, b.change),
      f = currentDecision(c);
    requireThat(
      this.tx.config.mode === "land" &&
        p.release === "separate" &&
        canEnforce(s, t.pilot, this.tx.config.profile) &&
        c.merged?.sha === sha &&
        c.merged.execution === original &&
        prior.status === "landed" &&
        c.released === undefined &&
        f &&
        !f.invalid &&
        c.intent.hash === b.spec &&
        digest(c.spec) === b.spec &&
        !pendingControls(s, c.id).length,
      "not-renewable",
    );
    const commit = await this.api.commit(p.product, sha);
    requireThat(
      commit.tree.sha === b.tree && commit.parents.length === 1 && commit.parents[0]?.sha === b.base,
      "wrong-release-tree",
    );
    const pair = await j.latest<{ before: Tree; after: Tree; modes: Record<string, string> }>(
      "candidate/" + original,
    );
    requireThat(pair, "missing-candidate");
    const analysis = analyze(pair.before, pair.after, c.spec, p);
    requireThat(analysis.hash === b.diff, "release-diff-changed");
    const binding = { ...b, policy: s.approved };
    const work = { ...prior.work, releaseOf: sha };
    const e = reserve(
      binding,
      p,
      {
        phase: s.phase,
        scenarios: analysis.scenarios,
        regression: c.spec.bug,
        trim: !!work.trim,
        inputs: digest(work),
      },
      this.tx.config.challengeKey,
      at,
    );
    if (c.recheck) {
      const old = await loadJob(j, c.recheck);
      old.status = "superseded";
      old.execution.superseded = e.id;
      await j.save(stream(c.recheck), "release-superseded", old, at);
    }
    c.recheck = e.id;
    delete c.releaseReview;
    c.intent = { hash: b.spec, by: p.authority.maintainer, epoch: s.epoch, at };
    const job: Job = {
      pr: prior.pr,
      title: prior.title,
      spec: c.spec,
      intent: c.intent,
      execution: e,
      analysis,
      work,
      extra: prior.extra,
      status: "reserved",
    };
    await j.save(stream(e.id), "release-renewal", job, at);
    await j.save("candidate/" + e.id, "landed-inputs", pair, at);
    return { execution: e.id, original, sha, binding };
  }
  async cancel(t: Transaction, id: string, reason: string) {
    const job = await loadJob(t.j, id);
    requireThat(!job.published, "reconcile-landing-first");
    if (job.status !== "failed" && job.status !== "superseded")
      await this.fail(t, job, reason, await t.j.records(id));
  }
  async queue() {
    return this.tx.run("timer", async ({ s, j }) => {
      const ids: string[] = [];
      for (const c of Object.values(s.changes)) {
        const id = c.merged ? c.recheck : c.pending;
        if (!id || c.abandoned || c.released !== undefined) continue;
        const job = await loadJob(j, id);
        if (!["failed", "superseded", "checked", "landed", "released"].includes(job.status)) ids.push(id);
      }
      return ids;
    });
  }
  async refreshIndex({ s, j, at }: Transaction) {
    const product = s.policy.product;
    const head = await this.api.ref(product, "heads/" + product.branch);
    const existing = await j.latest<{ head: string; symbols: ReturnType<typeof symbolIndex> }>("symbols");
    if (existing?.head === head) return existing;
    const { files } = await fetchMain(this.api, s.policy, head);
    const value = { head, symbols: symbolIndex(files) };
    await j.save("symbols", "refreshed", value, at);
    return value;
  }
  async pump() {
    for (const id of await this.queue()) {
      try {
        await this.step(id);
      } catch (error) {
        // An unavailable API must never produce a positive decision. Keep other classes moving.
        const code = error instanceof LineError ? error.code : "controller-unavailable";
        await this.tx.run("controller-error", async ({ j, at }) => {
          const previous = await j.latest<{ code: string }>("alerts/" + id);
          if (previous?.code !== code) await j.save("alerts/" + id, "error", { code, at }, at);
        });
      }
    }
    await this.tx.run("index", async (t) => {
      const requested = await t.j.latest<{ head: string; delivery: string }>("main");
      if (!requested || (await t.j.latest("indexed/" + requested.delivery))) return;
      const current = await this.refreshIndex(t);
      await t.j.save("indexed/" + requested.delivery, "refreshed", { head: current.head }, t.at);
    });
  }
  private async publish(t: Transaction, job: Job, result: "pending" | "success" | "failure") {
    if (this.tx.config.mode === "measure" || t.s.phase === 0) return;
    if (result === "success")
      requireThat(canEnforce(t.s, t.pilot, this.tx.config.profile), "enforcement-not-approved");
    job.check = await this.api.publish(
      t.s.policy,
      job.execution.binding.checkSha,
      job.execution.id,
      result,
      job.check,
    );
  }
  async protectedSource(t: Transaction) {
    try {
      await this.api.protections(t.s.policy);
      return true;
    } catch (error) {
      // A changed policy or a missing protected branch needs independent
      // reconciliation. A transient provider failure can be retried.
      if (
        !(error instanceof z.ZodError) &&
        !(
          error instanceof LineError &&
          ["github-404", "repository-mismatch", "unprotected-source"].includes(error.code)
        )
      )
        throw error;
      pause(t.s, "policy-drift", this.tx.clock());
      return false;
    }
  }
  private policyCurrent(s: Transaction["s"], now: number) {
    try {
      return reconcilePolicy(s, this.tx.config.externalDigest(), now);
    } catch {
      pause(s, "policy-drift", now);
      return false;
    }
  }
  private async fail(t: Transaction, job: Job, reason: string, records: Records, decision?: Decision) {
    const { s, j } = t,
      at = this.tx.clock(),
      e = job.execution,
      c = changeById(s, e.binding.change);
    const ctx: Context = {
      execution: e,
      analysis: job.analysis,
      records,
      verification: { status: "failure", reason },
      extra: job.extra,
      reviews: [],
      now: at,
      stage: "freeze",
    };
    if (!c.frozen.some((f) => f.execution === e.id)) freeze(s, ctx, this.tx.config.key);
    job.status = "failed";
    job.reason = reason;
    job.blockedAt = at;
    job.last = decision ?? decide(s, ctx, this.tx.config.key);
    if (
      !c.merged &&
      c.rounds < 2 &&
      c.agent &&
      !c.takeover &&
      ["invalid-build", "invalid-verify", "policy-blocked", "evidence-rejected", "intervention"].includes(
        reason,
      )
    )
      bounce(c, e.id, reason);
    await j.save("bundle/" + e.id, "blocked", bundle(s, ctx, job.last), at);
    if (job.check) {
      try {
        await this.publish(t, job, "failure");
      } catch {
        await j.save(
          "alerts/" + e.id,
          "failed-publication",
          { code: "negative-verdict-unavailable", at },
          at,
        );
      }
    }
    await j.save(stream(e.id), "failed", job, at);
    return "failed";
  }
  async step(execution: string) {
    return this.tx.run("evaluate", async (t) => {
      const { s, j, at, pilot } = t,
        job = await loadJob(j, execution);
      if (["failed", "superseded", "checked", "released", "landed"].includes(job.status)) return job.status;
      const e = job.execution,
        b = e.binding,
        c = changeById(s, b.change),
        p = s.policy;
      const records = await j.records(e.id);
      if (job.status === "landing" && job.last?.success) {
        const recovery = await this.reconcileLanding(t, job);
        if (recovery) return recovery;
      }
      const frozen = currentDecision(c);
      if (!c.merged && frozen?.execution === execution && frozen.invalid)
        return this.fail(t, job, "intervention", records);
      if (at >= e.expires) return this.fail(t, job, "expired", records);
      if (
        (c.recheck ?? c.pending) !== execution ||
        p.product.id !== b.product ||
        s.approved !== b.policy ||
        c.intent.hash !== b.spec ||
        e.superseded
      )
        return this.fail(t, job, "stale", records);
      if (job.status === "reserved") {
        if (!job.work.releaseOf && this.tx.config.mode !== "measure" && s.phase > 0) {
          requireThat(canEnforce(s, pilot, this.tx.config.profile), "awaiting-enforcement-review");
          if (!(await this.protectedSource(t))) return this.fail(t, job, "policy-drift", records);
          await this.publish(t, job, "pending");
        }
        // A lost dispatch response may still have created a run. Never issue a second write for this role.
        const run = await this.api.dispatch(e.build.observer, e.id).catch(() => undefined);
        registerDispatch(e, "build", run, this.tx.clock());
        job.status = "running";
        await j.save(stream(e.id), "build-dispatched", job, at);
        return job.status;
      }
      const partial = !!e.verify && !e.verify.dispatched;
      const v = await verifyRecords(e, records, b, this.api, this.tx.clock(), partial);
      if (v.status === "failure") return this.fail(t, job, v.reason, records);
      if (v.status === "pending") return v.reason;
      if (partial) {
        const artifact = records.build!.checks.find((r) => r.check === "build")!.artifact!;
        await j.artifact(e.id, artifact);
        const run = await this.api.dispatch(e.verify!.observer, e.id).catch(() => undefined);
        registerDispatch(e, "verify", run, this.tx.clock(), records.build);
        await j.save(stream(e.id), "verify-dispatched", job, at);
        return "running";
      }
      job.analysis = compiledSurface(job.analysis, records.build?.checks ?? [], job.spec, p).analysis;
      const live = job.work.releaseOf ? undefined : await this.api.candidate(p.product, job.pr);
      if (
        live &&
        (live.head !== b.head ||
          live.base !== b.base ||
          live.tree !== b.tree ||
          live.pull.title !== job.title)
      )
        return this.fail(t, job, "landing-moved", records);
      const reviews = await this.api.reviews(p.product, job.pr);
      const ctx: Context = {
        analysis: job.analysis,
        execution: e,
        records,
        verification: v,
        extra: job.extra,
        reviews,
        stage: "freeze",
        now: this.tx.clock(),
      };
      const first = decide(s, ctx, this.tx.config.key);
      const advice = requestImprovements(s, c, first, records);
      if (advice.length) {
        job.suggestions = [...(job.suggestions ?? []), ...advice];
        await j.save(stream(e.id), "improvement-requested", job, ctx.now);
      }
      if (first.proposed === "blocked") return this.fail(t, job, "policy-blocked", records, first);
      if (first.proposed === "awaiting-evidence") {
        if (!job.last || digest(job.last.waiting) !== digest(first.waiting)) {
          job.last = first;
          await j.save("bundle/" + e.id, "awaiting-evidence", bundle(s, ctx, first), ctx.now);
          await j.save(stream(e.id), "awaiting-evidence", job, ctx.now);
        }
        return "awaiting-evidence";
      }
      if (job.work.releaseOf) {
        requireThat(c.merged?.sha === job.work.releaseOf && c.recheck === e.id, "wrong-release-recheck");
        freeze(s, ctx, this.tx.config.key);
        job.status = "landed";
        job.actual = job.work.releaseOf;
        job.last = first;
        await j.save("bundle/" + e.id, "release-ready", bundle(s, ctx, first), ctx.now);
        await j.save(stream(e.id), "release-ready", job, ctx.now);
        return "release-ready";
      }
      if (!currentDecision(c)) {
        freeze(s, ctx, this.tx.config.key);
        job.status = "review";
        job.last = first;
        await j.save("bundle/" + e.id, "frozen", bundle(s, ctx, first), ctx.now);
        await j.save(stream(e.id), "frozen", job, ctx.now);
        return "review";
      }
      if (!pendingControls(s, c.id).length && approver(s, b, c, reviews)("merge")) {
        try {
          recordApproval(s, b, reviews, ctx.now);
        } catch (error) {
          if (!(error instanceof LineError)) throw error;
        }
      }
      ctx.stage = "merge";
      const verdict = decide(s, ctx, this.tx.config.key);
      if (
        !verdict.success ||
        !canEnforce(s, pilot, this.tx.config.profile) ||
        this.tx.config.mode === "measure"
      ) {
        if (
          job.status === "landing" ||
          job.last?.stage !== "merge" ||
          digest(job.last.actual) !== digest(verdict.actual) ||
          digest(job.last.auth) !== digest(verdict.auth)
        ) {
          const event = job.status === "landing" ? "landing-revoked" : "review-required";
          job.status = "review";
          job.last = verdict;
          delete job.acceptedAt;
          await j.save(stream(e.id), event, job, ctx.now);
          await j.save("bundle/" + e.id, event, bundle(s, ctx, verdict), ctx.now);
        }
        return "review";
      }
      if (job.status !== "landing") {
        job.status = "landing";
        job.last = verdict;
        job.acceptedAt = ctx.now;
        await j.save(stream(e.id), "landing-intent", job, ctx.now);
        return "landing";
      }
      if (job.work.trim)
        await checkSelectionAtLanding(this.api, p, job.work.trim.proof, job.pr, this.tx.clock());
      if (
        job.work.trim?.selection.kind === "D4" &&
        !(job.work.trim.selection.flag!.validUntil > this.tx.clock())
      )
        return this.fail(t, job, "flag-state-expired", records);
      if (!(await this.protectedSource(t))) return this.fail(t, job, "policy-drift", records);
      requireThat(live, "missing-landing");
      return this.land(t, job, c, ctx, live.pull);
    });
  }
  private async land(t: Transaction, job: Job, c: Change, ctx: Context, pull: Pull) {
    const { s, j } = t,
      p = s.policy,
      e = job.execution,
      b = e.binding;
    const current = await this.api.candidate(p.product, job.pr);
    if (
      current.head !== b.head ||
      current.base !== b.base ||
      current.tree !== b.tree ||
      current.pull.title !== job.title
    )
      return this.fail(t, job, "landing-moved", ctx.records);
    ctx.reviews = await this.api.reviews(p.product, job.pr);
    ctx.records = await j.records(e.id);
    ctx.verification = await verifyRecords(e, ctx.records, b, this.api, this.tx.clock());
    ctx.now = this.tx.clock();
    if (!this.policyCurrent(s, ctx.now)) return this.fail(t, job, "policy-drift", ctx.records);
    if (ctx.now >= e.expires) return this.fail(t, job, "expired", ctx.records);
    const decision = decide(s, ctx, this.tx.config.key);
    if (!decision.success) return "review";
    requireThat(!c.merged, "already-landed");
    job.last = decision;
    if (this.tx.config.mode !== "land") {
      await this.publish(t, job, "failure");
      job.status = "checked";
      job.reason = "rehearsal-only";
      await j.save(stream(e.id), "rehearsal", job, ctx.now);
      await j.save("bundle/" + e.id, "rehearsal", bundle(s, ctx, decision), ctx.now);
      return "checked";
    }
    let sha: string;
    try {
      if (!job.check) await this.publish(t, job, "pending");
      await this.publish(t, job, "success");
      const publishedAt = this.tx.clock();
      sha = await this.api.squash(p.product, pull, job.title, () => {
        // Publishing the check and obtaining a scoped token both take time.
        // Recompute time-sensitive authority immediately before the PUT.
        ctx.now = this.tx.clock();
        requireThat(this.policyCurrent(s, ctx.now), "policy-drift");
        requireThat(ctx.now < e.expires, "expired");
        const selection = job.work.trim?.selection;
        if (selection?.kind === "D4")
          requireThat(selection.flag!.validUntil > ctx.now, "flag-state-expired");
        const final = decide(s, ctx, this.tx.config.key);
        requireThat(
          final.success && this.tx.config.mode === "land" && job.check,
          "landing-authorization-changed",
        );
        job.last = final;
        job.published = { at: publishedAt, check: job.check, decision: digest(final) };
      });
    } catch (error) {
      if (!job.published)
        return this.fail(
          t,
          job,
          error instanceof LineError ? error.code : "publication-unavailable",
          ctx.records,
        );
      // An ambiguous network write is reconciled against the actual PR on the next tick.
      await j.save(stream(e.id), "landing-uncertain", job, this.tx.clock());
      return "landing-uncertain";
    }
    // Local invariant failures must roll back. A lost read can be reconciled on the next pass.
    await j.save(stream(e.id), "squash-accepted", job, this.tx.clock());
    return this.verifyLanding(t, job, sha);
  }
  private async reconcileLanding(t: Transaction, job: Job) {
    const response = z
      .object({ merged: z.boolean(), merge_commit_sha: gitSha.nullable() })
      .parse(await this.api.call(t.s.policy.product, "/pulls/" + job.pr, { pull_requests: "read" }));
    if (response.merged) {
      if (
        !response.merge_commit_sha ||
        !job.published ||
        job.published.check !== job.check ||
        job.published.decision !== digest(job.last) ||
        this.tx.config.mode !== "land"
      ) {
        pause(t.s, "landing-mismatch", t.at);
        job.status = "failed";
        job.reason = "unconfirmed-landing";
        await t.j.save(stream(job.execution.id), "landing-mismatch", job, t.at);
        return "failed";
      }
      return this.verifyLanding(t, job, response.merge_commit_sha);
    }
    if (job.published) {
      await this.publish(t, job, "failure");
      delete job.published;
      delete job.check;
      delete job.acceptedAt;
      job.status = "review";
      await t.j.save(stream(job.execution.id), "unconfirmed-write-revoked", job, t.at);
      return "review";
    }
    return undefined;
  }
  private async verifyLanding(t: Transaction, job: Job, sha: string) {
    const { s, j } = t,
      b = job.execution.binding;
    const commit = await this.api.commit(s.policy.product, sha).catch(() => undefined);
    if (!commit) {
      await j.save(stream(job.execution.id), "awaiting-commit-verification", job, this.tx.clock());
      return "landing-uncertain";
    }
    const now = this.tx.clock();
    if (
      commit.parents.length !== 1 ||
      commit.parents[0]!.sha !== b.base ||
      commit.tree.sha !== b.tree ||
      commit.message.trim() !== job.title
    ) {
      pause(s, "landing-mismatch", now);
      job.status = "failed";
      job.actual = sha;
      job.reason = "landing-mismatch";
    } else {
      landed(s, job.last!, sha, this.tx.config.key, now);
      job.status = "landed";
      job.actual = sha;
      const pair = await j.latest<{ after: Tree }>("candidate/" + job.execution.id);
      if (pair) await j.save("symbols", "merged", { head: sha, symbols: symbolIndex(pair.after) }, now);
    }
    const stored = await j.latest<Record<string, unknown>>("bundle/" + job.execution.id);
    await j.save(
      "bundle/" + job.execution.id,
      job.status,
      {
        ...stored,
        decision: job.last,
        merge: { sha, at: now, verified: job.status === "landed" },
        release: s.changes[b.change]!.released,
      },
      now,
    );
    await j.save(stream(job.execution.id), job.status, job, now);
    return job.status;
  }
  async release(t: Transaction, execution: string, sha: string) {
    const { s, j } = t,
      job = await loadJob(j, execution),
      e = job.execution;
    requireThat(
      job.status === "landed" &&
        job.actual === sha &&
        this.tx.config.mode === "land" &&
        canEnforce(s, t.pilot, this.tx.config.profile),
      "release-closed",
    );
    if (!(await this.protectedSource(t))) return { release: false, limits: ["policy-drift"] };
    const exact = await this.api.commit(s.policy.product, sha);
    requireThat(
      exact.tree.sha === e.binding.tree && exact.parents[0]?.sha === e.binding.base,
      "release-tree",
    );
    const reviews = await this.api.reviews(s.policy.product, job.pr),
      records = await j.records(execution);
    const verification = await verifyRecords(e, records, e.binding, this.api, this.tx.clock());
    const now = this.tx.clock();
    this.policyCurrent(s, now);
    if (!job.work.releaseOf && approver(s, e.binding, changeById(s, e.binding.change), reviews)("merge"))
      recordApproval(s, e.binding, reviews, now);
    const ctx: Context = {
      execution: e,
      records,
      verification,
      extra: job.extra,
      reviews,
      now,
      analysis: job.analysis,
      stage: "release",
    };
    const d = decide(s, ctx, this.tx.config.key);
    if (!d.success) return { release: false, limits: d.actual };
    released(s, d, sha, now);
    job.last = d;
    job.status = "released";
    await j.save("bundle/" + e.id, "released", bundle(s, ctx, d), now);
    await j.save(stream(e.id), "released", job, now);
    return { release: true, sha, tree: e.binding.tree, at: now };
  }
  async status(t: Transaction, execution: string) {
    const job = await loadJob(t.j, execution),
      b = job.execution.binding;
    const gate = t.s.gates[b.change];
    const c = changeById(t.s, b.change);
    if (gate?.state === "open" && job.status === "review")
      checkGate(t.s, b, await this.api.reviews(t.s.policy.product, job.pr), t.at);
    const current = (c.recheck ?? c.pending) === execution;
    const ready =
      current && !pendingControls(t.s, c.id).length && !dueFor(t.s, c.id) && !currentDecision(c)?.invalid;
    return {
      execution,
      status: job.status,
      reason: job.reason,
      expires: job.execution.expires,
      current,
      reviewLimits: job.last?.stage === "merge" ? job.last.actual : undefined,
      pauses: t.s.pauses,
      mode: this.tx.config.mode,
      reviewer: current ? currentDecision(c)?.assigned : undefined,
      suggestions: job.suggestions,
      blocked: job.last?.blocked,
      waiting: job.last?.waiting,
      gate: current && gate?.state === "open" ? gate.packet : undefined,
      release:
        job.status === "landed" && t.s.policy.release === "separate" && c.released === undefined && ready
          ? releasePacket(t.s, b, execution)
          : undefined,
      merge: job.status === "review" && ready ? reviewPacket(t.s, b, "merge") : undefined,
    };
  }
}
