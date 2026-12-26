import { gitSha, requireThat } from "../core.js";
import { git } from "../source.js";
import { iso, timeBounds, verifyEncodedTimes } from "./history.js";

export type OutcomeEvent = {
  commit: string;
  at: string;
  kind: "fix" | "revert" | "incident" | "rework" | "regression" | "ci-failure";
  confidence: "confirmed" | "probable" | "possible";
  source: string;
};

type Link = Pick<OutcomeEvent, "kind" | "confidence">;
type Target = { commit: string; pr?: number };

// Treat a first-parent commit message as a claim. Even a clear rollback says
// nothing by itself about a defect, a release or a production incident.
function classify(before: string, after: string, full: boolean, repair: boolean): Link | undefined {
  if (/\b(?:not|never|without|example|sample|unrelated|unconfirmed|hypothetical)\b/i.test(before)) return;
  if (/^(?:this reverts|revert)\s+$/i.test(before)) {
    if (!/^(?:\s+\(#\d+\))?(?:[.,;:](?:\s|$)|\s*$)/.test(after)) return;
    return { kind: "revert", confidence: full ? "confirmed" : "probable" };
  }
  const clear =
    /\b(?:regression (?:from|in|after)|regressed (?:in|by)|broken by|caused by|bisected to|(?:root )?cause:\s*(?:since )?)\s*$/i.test(
      before,
    ) ||
    /\b(?:regression|bug|defect|failure|crash|breakage|error) (?:was )?introduced (?:by|in)\s*$/i.test(
      before,
    ) ||
    /^\s+(?:broke|regressed|(?:caused|introduced) (?:an? |the )?(?:regression|bug|defect|failure|crash|breakage|error))\b/i.test(
      after,
    );
  if (clear) return { kind: "fix", confidence: repair ? "probable" : "possible" };
  if (repair && /\b(?:introduced (?:by|in)|regressed after|triggered by)\s*$/i.test(before))
    return { kind: "fix", confidence: "possible" };
  if (repair && /\bfollow[- ]?up (?:to|on|for)\s*$/i.test(before))
    return { kind: "rework", confidence: "possible" };
  return;
}

export const repairSubject = (subject: string) =>
  /^(?:fix|bugfix|hotfix|repair|correct|restore)\b/i.test(subject);

// A fix or a revert that names an earlier change often follows up on it,
// whatever the wording. That's enough to look twice at the same files and too
// little to call the change a defect.
function mentioned(lines: string[]) {
  const merge = /^Merge (?:pull request |PR )?#\d/i.test(lines[0]!);
  const title = merge ? lines.slice(1).find((line) => line.trim()) : lines[0];
  if (!title || !(repairSubject(title) || /^revert\b/i.test(title))) return [];
  return Array.from(lines.join("\n").matchAll(/(?<![\w/&])#([1-9]\d{0,6})\b/g), (ref) => Number(ref[1]));
}

function links(
  body: string,
  prs: Map<number, string>,
  landed: Map<string, number>,
  time: number,
  mentions: boolean,
) {
  const lines = body.split(/\r?\n/);
  const repair = repairSubject(lines[0]!);
  const found = new Map<string, Link>();
  let fence = "";
  for (const line of lines) {
    const delimiter = /^\s*(~~~|\x60{3})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence || delimiter === fence) fence = fence ? "" : delimiter;
      continue;
    }
    if (fence || /^(?:\s*>|\s{4}|\t)/.test(line)) continue;
    // GitHub squash messages often repeat entire historical commits here.
    if (/^\* (?:[a-z]+(?:\([^)]+\))?!?:|revert\b)|^squashed commit of the following:/i.test(line)) break;
    for (const ref of line.matchAll(/(?<![\w/])(?:[a-f0-9]{40}|#[1-9]\d{0,14})\b/gi)) {
      const full = ref[0][0] !== "#";
      const commit = full ? ref[0].toLowerCase() : prs.get(Number(ref[0].slice(1)));
      if (!commit || !landed.has(commit) || landed.get(commit)! >= time) continue;
      // Limit work on a long line containing many repeated references.
      const prefix = line.slice(Math.max(0, ref.index - 256), ref.index);
      const suffix = line.slice(ref.index + ref[0].length);
      // A bare PR number only means the local repository. Do not infer a
      // target from an abbreviated SHA. A paired PR must match its prefix.
      const pair = !full && /\b([a-f0-9]{7,40})\s+\($/i.exec(prefix);
      if (pair && !commit.startsWith(pair[1]!.toLowerCase())) continue;
      const before = (pair ? prefix.slice(0, pair.index) : prefix).replace(
        /(?:\b(?:pr|commit) )?\x60?$/i,
        "",
      );
      const after = suffix.replace(/^\x60/, "");
      const hit = classify(before, after, full, repair);
      if (!hit) continue;
      const old = found.get(commit);
      if (
        !old ||
        hit.confidence === "confirmed" ||
        (old.confidence === "possible" && hit.confidence === "probable")
      )
        found.set(commit, hit);
    }
  }
  for (const pr of mentions ? mentioned(lines) : []) {
    const commit = prs.get(pr);
    const age = time - (landed.get(commit ?? "") ?? time);
    if (commit && !found.has(commit) && age > 0 && age < 30 * 86_400)
      found.set(commit, { kind: "rework", confidence: "possible" });
  }
  return found;
}

// The interval includes both the original landings and the follow-up.
// Resolve only targets already seen on this first-parent chain, and never
// return a subject, message body or inferred reporter identity.
export function gitOutcomeLinks(
  repo: string,
  tip: string,
  from: number,
  to: number,
  targets: Target[],
  mentions = false,
): OutcomeEvent[] {
  requireThat(tip && !tip.startsWith("-") && !/[\0\r\n]/.test(tip), "invalid-audit-head");
  requireThat(
    Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to,
    "invalid-outcome-window",
  );
  const prs = new Map<number, string>(),
    ids = new Set<string>();
  for (const { commit, pr } of targets) {
    requireThat(gitSha.safeParse(commit).success && !ids.has(commit), "invalid-outcome-target");
    ids.add(commit);
    if (pr !== undefined) {
      requireThat(Number.isSafeInteger(pr) && pr > 0 && !prs.has(pr), "invalid-outcome-target");
      prs.set(pr, commit);
    }
  }
  const fields = git(repo, [
    "--no-lazy-fetch",
    "-c",
    "core.fsmonitor=false",
    "log",
    "--first-parent",
    "--reverse",
    "--no-patch",
    "--no-ext-diff",
    "--no-textconv",
    "--no-notes",
    "--no-show-signature",
    "--encoding=UTF-8",
    "--format=%H%x00%ct%x00%e%x00%B",
    "-z",
    ...timeBounds(from, to),
    tip,
    "--",
  ])
    .toString()
    .split("\0");
  requireThat(fields.pop() === "" && fields.length % 4 === 0, "invalid-outcome-history");
  const encoded = new Map<string, number>();
  const landed = new Map<string, number>();
  const events: OutcomeEvent[] = [];
  for (let i = 0; i < fields.length; i += 4) {
    const sha = gitSha.parse(fields[i]),
      time = fields[i + 1]!,
      at = Number(time),
      encoding = fields[i + 2];
    requireThat(
      /^\d+$/.test(time) && Number.isSafeInteger(at) && at >= from && at <= to,
      encoding ? "unsupported-commit-encoding" : "invalid-outcome-history",
    );
    if (encoding) encoded.set(sha, at);
    for (const [commit, link] of links(fields[i + 3]!, prs, landed, at, mentions))
      events.push({ commit, at: iso(at), ...link, source: "git:" + sha });
    if (ids.has(sha)) landed.set(sha, at);
  }
  verifyEncodedTimes(repo, encoded);
  return events;
}
