import { execFileSync, spawn } from "node:child_process";
import { z } from "zod";
import { agentInput } from "../broker.js";
import { canonical, digest, hash, id, nonce, reason, requireThat, type Tree } from "../core.js";
import { advisorStep, specSchema, type Step } from "../policy.js";
import { options } from "../worker/docker.js";
import { loadJob } from "../service/records.js";
import type { Transaction } from "../service/transactions.js";
import { changeById } from "../line/state.js";
import { runSchema } from "../analysis/mutation.js";

const survivor = z.strictObject({ path: reason, line: z.int().positive(), mutation: reason });
const files = z.array(
  z.strictObject({ path: reason, before: z.string().optional(), after: z.string().optional() }),
);
const spec = z.strictObject({ spec: specSchema });
export const assignment = z.discriminatedUnion("step", [
  z.strictObject({ step: z.literal("ambiguity"), input: spec }),
  z.strictObject({ step: z.literal("test-writer"), input: spec.extend({ survivors: z.array(survivor) }) }),
  z.strictObject({
    step: z.enum(["scope", "debug", "unrelated", "trim", "summary"]),
    input: spec.extend({ diff: files }),
  }),
]);
const prompts: Record<Step, string> = {
  ambiguity: "Identify ambiguous goals and acceptance criteria. Ask for decisions before implementation.",
  scope: "Compare the changed surface with the approved scope and rejected alternatives.",
  debug: "Identify leftover diagnostics, fixture data, debugging flags and accidental output.",
  unrelated: "Identify edits unrelated to the requested behavior.",
  trim: "Check that the removal set is exact and preserves behavior, including initialization and owned tests.",
  "test-writer": "Propose independent tests for the supplied survivors using only the approved spec.",
  summary: "Summarize this human-authored change. Identify evidence changes and unresolved risks.",
};
const output = z.strictObject({
  model: reason,
  tokens: z.int().nonnegative(),
  findings: z.array(z.strictObject({ rule: id, finding: reason, raise: z.boolean() })).max(100),
  text: z.string().max(64000),
});
export const advisoryResult = output.extend({
  input: hash,
  step: advisorStep,
  prompt: hash,
  image: reason,
  ms: z.int().nonnegative(),
});
export type Advice = z.infer<typeof advisoryResult>;
export async function project(t: Transaction, execution: string, step: Step) {
  const job = await loadJob(t.j, execution),
    c = changeById(t.s, job.execution.binding.change);
  requireThat(
    t.s.policy.advisors.includes(step) &&
      job.execution.binding.spec === c.intent.hash &&
      c.pending === execution &&
      (!["trim"].includes(step) || c.spec.standing),
    "unavailable-advisory-step",
  );
  const pair = await t.j.latest<{ before: Tree; after: Tree }>("candidate/" + execution);
  requireThat(pair, "missing-candidate");
  const survivors =
    step === "test-writer"
      ? runSchema
          .parse((await t.j.records(execution)).build?.checks.find((k) => k.check === "mutation")?.detail)
          .mutants.filter((m) => m.status === "survived")
      : [];
  return assignment.parse({ step, input: agentInput(step, c.spec, pair.before, pair.after, survivors) });
}
export function promptHash(step: Step) {
  return digest(prompts[step]);
}
// The advisor is a preinstalled, digest-pinned, offline model adapter.
// It receives one projection on stdin, with no repository or session mounts.
export async function runAdvisor(image: string, data: unknown, timeout = 300000) {
  const request = assignment.parse(data),
    { step, input } = request;
  const name = "advisor-" + nonce(),
    start = Date.now();
  const answer = await new Promise<unknown>((resolve, reject) => {
    const child = spawn("docker", options(name, image), { stdio: "pipe", windowsHide: true });
    let interrupted = false;
    const stop = () => {
      if (interrupted) return;
      interrupted = true;
      try {
        execFileSync("docker", ["kill", name], { stdio: "ignore", timeout: 8000, windowsHide: true });
      } catch {
        /* already closed */
      }
      child.kill();
    };
    const timer = setTimeout(stop, timeout),
      chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (bytes: Buffer) => {
      size += bytes.length;
      if (size > 2 ** 20) stop();
      else chunks.push(bytes);
    });
    child.stderr.resume();
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        requireThat(!interrupted && code === 0, "advisor-unavailable");
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(canonical({ step, instruction: prompts[step], input }));
  });
  return advisoryResult.parse({
    ...output.parse(answer),
    image,
    input: digest(request),
    step,
    prompt: promptHash(step),
    ms: Date.now() - start,
  });
}
