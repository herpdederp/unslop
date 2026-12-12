import { DAY, digest, nonce, type Class, type Level } from "../src/core.js";
import { prepare, score, submitReview } from "../src/line/controls.js";
import { registerCohort } from "../src/line/graduation.js";
import { freeze, landed, recordApproval } from "../src/line/lifecycle.js";
import { restart } from "../src/line/schedule.js";
import { type State } from "../src/line/state.js";
import { decide } from "../src/line/verdict.js";
import { approve, candidate, doc, enrolled, t0 } from "./decisions.js";
import { key } from "./fixtures.js";
export function cohort(s: State, n = 1, every = 1, reviewer = "20", at = t0, classes: Class[] = ["docs"]) {
  return registerCohort(
    s,
    {
      reviewer,
      classes,
      from: at,
      until: at + 300 * DAY,
      every,
      n,
      floor: 0.8,
      uncertainty: n === 1 ? "point" : "exact",
      retest: "none",
      voids: "replace",
      placement: "random-per-block",
    },
    key,
    at,
  );
}
export function active(level: Level = 2) {
  const s = enrolled();
  s.policy.authority.reviewers.push("23");
  s.approved = digest(s.policy);
  cohort(s, 1, 10);
  s.tracks.docs!.earned = level;
  if (level) restart(s, "docs", "20", key, t0);
  return s;
}
export function feedback(
  s: State,
  id: string,
  at: number,
  choice: "fix" | "approve" | "reject" = "fix",
  reason = "Handle a missing timezone",
  by = "20",
) {
  submitReview(s, id, by, { choice, reason }, at);
  return score(s, id, "21", key, at);
}
export async function ready(s: State, at: number, draw = 0.99, reviewer = "20", tag: Class = "docs") {
  const item = await candidate(s, {}, { "guide.md": nonce() }, doc, at);
  const { b, c, ctx } = item;
  c.draw = draw;
  prepare(
    s,
    {
      class: tag,
      reviewer,
      host: c.id,
      tree: b.tree,
      source: "mutant",
      fault: "Wrong day when zone absent",
      key: "missing timezone",
      variant: digest(c.id).slice(0, 40),
      checked: ["suite", "types", "format", "lint", "boundaries", "build"],
      privateTest: { tree: digest(c.id).slice(0, 40), failed: true, ref: "proof" },
    },
    s.policy.owners.controls,
    at,
  );
  const f = freeze(s, ctx, key);
  return { ...item, f, control: () => s.controls.find((control) => control.host === c.id) };
}
export async function clean(s: State, at: number, draw = 0.99) {
  const item = await ready(s, at, draw);
  const { ctx, b, f, control } = item;
  if (control()) feedback(s, control()!.id, at + 10);
  ctx.now += 1000;
  ctx.stage = "merge";
  if (f.level === 0 || f.sample === "pre-merge" || control()) {
    ctx.reviews = [approve(s, b, "20", "merge", ctx.now)];
    recordApproval(s, b, ctx.reviews, ctx.now);
  }
  const verdict = decide(s, ctx, key);
  if (!verdict.success) throw new Error("not clean " + verdict.actual.join(","));
  landed(s, verdict, digest(b).slice(0, 40), key, ctx.now);
  return item;
}
export async function qualified() {
  const s = enrolled();
  cohort(s);
  await clean(s, t0 + 1);
  return s;
}
