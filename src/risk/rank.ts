import { requireThat } from "../core.js";
import { gitOutcomeLinks } from "../audit/outcome-links.js";
import { history, iso, resolveHead, type Window } from "../audit/history.js";
import { git } from "../source.js";
import { measure } from "./measure.js";
import { followUps } from "./memory.js";
import model from "./model.json" with { type: "json" };
import { landings, type Landing } from "./patches.js";
import { lookBack, repeats, type Terms } from "./repeats.js";

// Rank a change among this many before it, but none older than a year. Habits
// and typical sizes differ between projects, so a score by itself says little.
const compared = 512;
const year = 365 * 86_400;

type Weight = [center: number, spread: number, weight: number];
const measurements = Object.entries(model.measurements) as [string, Weight][];
const signals = Object.entries(model.signals) as [keyof typeof model.signals, Weight][];
const words = Object.entries(model.words).map(
  ([part, weights]) => [part as keyof Terms, new Map(Object.entries(weights))] as const,
);
const weigh = (value: number, [center, spread, weight]: Weight) =>
  weight * Math.max(-5, Math.min(5, (value - center) / spread));

// Score the change by itself and against recent ones, without earlier follow-ups.
export function contentScore(counts: Record<string, number>, terms: Terms) {
  let score = model.intercept;
  for (const [key, weight] of measurements) score += weigh(Math.log1p(counts[key] ?? 0), weight);
  for (const [part, weights] of words) for (const word of terms[part]) score += weights.get(word) ?? 0;
  return score;
}

// The share of earlier changes that scored lower. The added half keeps a rank
// among a handful of changes away from both ends.
export function place(score: number, before: number[]) {
  const lower = before.filter((s) => s < score).length,
    equal = before.filter((s) => s === score).length;
  return (lower + equal / 2 + 0.5) / (before.length + 1);
}

function pullRequest(subject: string) {
  const match = /^Merge (?:pull request |PR )?#(\d+)\b/i.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return match ? Number(match[1]) : undefined;
}
// GitHub's merge commits name the branch first and the pull request below it.
function titleOf({ subject, message }: Landing) {
  const merge = /^Merge pull request #/.test(subject);
  const title = merge ? message.split("\n").filter((line) => line.trim())[1] : undefined;
  return (title ?? subject).replace(/\s*\(#\d+\)\s*$/, "").trim();
}

type Landed = { commit: string; time: number; pr?: number };

// Everything that landed on the branch, latest first.
function landed(repo: string, tip: string) {
  const fields = git(repo, [
    "--no-lazy-fetch",
    "log",
    "--first-parent",
    "--no-patch",
    "--no-notes",
    "--no-show-signature",
    "--encoding=UTF-8",
    "--format=%H%x00%ct%x00%s",
    "-z",
    tip,
    "--",
  ])
    .toString()
    .split("\0");
  const chain: Landed[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3)
    chain.push({ commit: fields[i]!, time: Number(fields[i + 1]), pr: pullRequest(fields[i + 2]!) });
  return chain;
}

function remember(repo: string, tip: string, chain: Landed[], from: number) {
  const end = chain.findLastIndex((c) => c.time >= from) + 1;
  const range = chain.slice(0, end),
    after = chain[end]?.commit;
  const first = range.reduce((time, c) => Math.min(time, c.time), Infinity),
    last = range.reduce((time, c) => Math.max(time, c.time), 0);
  const { rows } = history(repo, tip, { from: 0, to: last, ...(after && { after }) });
  // A number that two landings share identifies neither.
  const uses = Map.groupBy(range, (c) => c.pr);
  const targets = range.map(({ commit, pr }) => ({ commit, ...(uses.get(pr)!.length === 1 && { pr }) }));
  return followUps(rows, gitOutcomeLinks(repo, tip, first, last, targets, true));
}

// Changes of one kind, oldest first: those to rank, the earlier ones to rank
// them against, and a few before that to see what the first of these repeat.
function select(kind: Landed[], listed: ReadonlyMap<string, number>) {
  const own = kind.findLastIndex((c) => listed.has(c.commit)) + 1;
  if (!own) return [];
  const recent = kind.findLastIndex((c) => c.time >= kind[own - 1]!.time - year) + 1;
  const ranked = Math.min(recent, own + compared);
  return [
    { warmUp: kind.slice(ranked, ranked + lookBack).reverse(), ranked: kind.slice(0, ranked).reverse() },
  ];
}

export function risk(repo: string, head: string, window: Window, above = model.above) {
  const tip = resolveHead(repo, head);
  const chain = landed(repo, tip);
  const count = window.after
    ? chain.findIndex((c) => c.commit === window.after)
    : chain.findLastIndex((c) => c.time >= window.from) + 1;
  requireThat(count >= 0, "previous-head-not-on-first-parent-chain-check-rewrite-or-fetch-history");
  if (!count) return { tip, above, changes: [] };
  const listed = new Map(chain.slice(0, count).map((c, i) => [c.commit, i]));
  // Pull requests differ from other commits in size and wording. Compare each
  // change with earlier ones of its kind.
  const kinds = [chain.filter((c) => c.pr), chain.filter((c) => !c.pr)].flatMap((kind) =>
    select(kind, listed),
  );
  const memory = remember(repo, tip, chain, Math.min(...kinds.map((k) => k.ranked[0]!.time)) - year);
  const changes = [];
  for (const { warmUp, ranked } of kinds) {
    const all = [...warmUp, ...ranked];
    const compare = repeats();
    const scores: { score: number; time: number }[] = [];
    let i = 0;
    for (const landing of landings(
      repo,
      all.map((c) => c.commit),
    )) {
      const { commit, time, pr } = all[i++]!;
      const { counts, terms } = measure(landing);
      Object.assign(counts, compare(landing.files, terms));
      if (i <= warmUp.length) continue;
      const { lines = 0, added = 0 } = counts;
      const values = {
        ranking: contentScore(counts, terms),
        lines: Math.log1p(lines),
        added: Math.log1p(added),
        ...memory.signals.get(commit)!,
      };
      const score = signals.reduce((sum, [key, weight]) => sum + weigh(values[key], weight), 0);
      const before = scores.slice(-compared).flatMap((c) => (c.time >= time - year ? [c.score] : []));
      scores.push({ score, time });
      if (!listed.has(commit)) continue;
      const rank = place(score, before);
      const flagged = rank >= above;
      changes.push({
        commit,
        pr,
        title: titleOf(landing),
        committedAt: iso(time),
        files: landing.files.length,
        lines,
        rank,
        compared: before.length,
        flagged,
        followUps: flagged ? memory.related(commit) : [],
      });
    }
  }
  return { tip, above, changes: changes.sort((a, b) => listed.get(b.commit)! - listed.get(a.commit)!) };
}
export type Risk = ReturnType<typeof risk>;
