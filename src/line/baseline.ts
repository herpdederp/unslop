import { z } from "zod";
import {
  DAY,
  classification,
  distinct,
  gitSha,
  hash,
  id,
  instant,
  reason,
  requireThat,
  unique,
} from "../core.js";
import { percentile } from "./metrics.js";

// These are signed observations of the repository's existing process. They
// never mint Change records, authority, review controls or graduation credit.
export const observation = z.strictObject({
  id,
  spec: id,
  created: instant,
  classes: z.array(classification).nonempty().refine(distinct),
  modules: z.array(id).nonempty().refine(distinct),
  evidence: hash,
  surfaceGrowth: z.int().optional(),
  attempts: z
    .array(
      z.strictObject({
        id,
        model: reason,
        prompt: reason,
        tokens: z.int().nonnegative(),
        human: z.number().nonnegative(),
        ci: z.number().nonnegative(),
        bounced: z.boolean(),
      }),
    )
    .nonempty()
    .refine((rows) => distinct(rows.map((r) => r.id))),
  reviewed: z.boolean(),
  intervention: z.boolean(),
  escaped: z.boolean(),
  resolution: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("open") }),
    z.strictObject({ kind: z.literal("abandoned"), at: instant }),
    z.strictObject({ kind: z.literal("released"), at: instant, sha: gitSha }),
  ]),
  rework: z
    .array(
      z.strictObject({
        at: instant,
        minutes: z.number().nonnegative(),
        kind: z.enum(["fix", "revert", "planned-trim"]),
      }),
    )
    .nullable(),
});
export type Observation = z.infer<typeof observation>;
export function validateObservation(o: Observation, now: number, previous?: Observation) {
  const end = o.resolution;
  requireThat(
    o.created <= now &&
      (end.kind === "open" || (o.created <= end.at && end.at <= now)) &&
      (!o.intervention || o.reviewed) &&
      (!o.escaped || end.kind === "released") &&
      (!o.rework?.length ||
        (end.kind === "released" && o.rework.every((r) => r.at >= end.at && r.at <= now))),
    "inconsistent-observation",
  );
  if (previous) {
    requireThat(
      previous.created === o.created &&
        previous.spec === o.spec &&
        (previous.surfaceGrowth === undefined || previous.surfaceGrowth === o.surfaceGrowth) &&
        (!previous.reviewed || o.reviewed) &&
        (!previous.rework ||
          (o.rework &&
            previous.rework.every(
              (r, i) =>
                o.rework?.[i]?.at === r.at &&
                o.rework[i]?.kind === r.kind &&
                o.rework[i]!.minutes >= r.minutes,
            ))) &&
        previous.attempts.every((old) =>
          o.attempts.some(
            (next) =>
              next.id === old.id &&
              old.model === next.model &&
              old.prompt === next.prompt &&
              next.tokens >= old.tokens &&
              next.human >= old.human &&
              next.ci >= old.ci &&
              (!old.bounced || next.bounced),
          ),
        ) &&
        (previous.resolution.kind === "open" ||
          (end.kind === previous.resolution.kind &&
            end.at === previous.resolution.at &&
            (end.kind === "abandoned" ||
              (previous.resolution.kind === "released" && end.sha === previous.resolution.sha)))) &&
        (!previous.escaped || o.escaped) &&
        (!previous.intervention || o.intervention),
      "history-cannot-be-dropped",
    );
  }
}
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
export function summarizeBaseline(all: Observation[], from: number, now: number) {
  const current = all.filter((o) => o.created >= from && o.created <= now);
  const released = current.filter((o) => o.resolution.kind === "released");
  const attempts = current.flatMap((o) => o.attempts);
  const exposure = all.filter((o) => o.resolution.kind === "released" && o.resolution.at + 30 * DAY <= now);
  const mature = exposure.filter((o) => o.rework !== null);
  const rework = mature.map((o) =>
    o.rework!.filter(
      (r) =>
        o.resolution.kind === "released" && r.kind !== "planned-trim" && r.at < o.resolution.at + 30 * DAY,
    ),
  );
  const human =
    sum(attempts.map((a) => a.human)) +
    sum(
      current.flatMap((o) =>
        (o.rework ?? []).filter((r) => r.kind !== "planned-trim").map((r) => r.minutes),
      ),
    );
  const specs = unique(released.map((o) => o.spec)).length;
  return {
    from,
    now,
    changes: current.length,
    attempts: attempts.length,
    shippedSpecs: specs,
    shipped: released.length,
    abandoned: current.filter((o) => o.resolution.kind === "abandoned").length,
    surfaceGrowth:
      released.length && released.every((o) => o.surfaceGrowth !== undefined)
        ? sum(released.map((o) => o.surfaceGrowth!))
        : null,
    humanMinutes: human,
    humanMinutesPerSpec: specs ? human / specs : null,
    ciMinutes: sum(attempts.map((a) => a.ci)),
    tokens: sum(attempts.map((a) => a.tokens)),
    p95CI: percentile(
      attempts.map((a) => a.ci),
      0.95,
    ),
    bounced: current.filter((o) => o.attempts.some((a) => a.bounced)).length,
    reviewed: current.filter((o) => o.reviewed).length,
    interventions: current.filter((o) => o.intervention).length,
    escapes: current.filter((o) => o.escaped).length,
    reworkRate: mature.length ? rework.filter((r) => r.length).length / mature.length : null,
    reworkCohort: mature.length,
    missingHistory: exposure.length - mature.length,
    gap: mature.length === 0 ? "Await 30 released days and a confirmed rework history" : null,
  };
}
