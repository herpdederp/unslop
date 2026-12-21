import { z } from "zod";
import { distinct, gitSha, requireThat } from "../core.js";
import { history } from "./history.js";
import type { OutcomeEvent } from "./outcome-links.js";

const instant = z.iso.datetime({ offset: true });
const branch = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\x00-\x20\x7f]+$/);
const item = z.object({
  number: z.int().positive(),
  title: z
    .string()
    .min(1)
    .max(1024)
    .regex(/^[^\r\n]+$/),
  body: z.string().max(262144).nullish(),
  lastEditedAt: instant.nullish(),
});
export const githubHostname = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i)
  .toLowerCase();
const snapshot = z.strictObject({
  hostname: githubHostname.optional(),
  repository: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,99}\/[a-z0-9_.-]{1,100}$/i)
    .refine((s) => !s.endsWith("/.") && !s.endsWith("/..")),
  branch: branch.optional(),
  from: instant.optional(),
  through: instant,
  pullRequests: z.array(
    item.extend({
      baseRefName: branch.optional(),
      mergedAt: instant,
      mergeCommit: z.object({ oid: gitSha }),
    }),
  ),
  issues: z.array(item.extend({ createdAt: instant })),
});
export type GitHubOutcomes = z.infer<typeof snapshot>;

export function githubSource(feed: GitHubOutcomes, number: number) {
  const host = feed.hostname && feed.hostname !== "github.com" ? feed.hostname + "/" : "";
  return "github:" + host + feed.repository + "#" + number;
}

export function parseGitHubOutcomes(raw: unknown): GitHubOutcomes {
  const parsed = snapshot.safeParse(raw);
  requireThat(parsed.success, "invalid-github-outcomes");
  const { from, through, branch, pullRequests, issues } = parsed.data;
  requireThat(!from || Date.parse(from) <= Date.parse(through), "invalid-github-outcome-window");
  // GitHub numbers are shared by PRs and issues in one repository.
  requireThat(distinct([...pullRequests, ...issues].map((p) => p.number)), "duplicate-github-outcome");
  const scoped = pullRequests.filter((pr) => !branch || !pr.baseRefName || pr.baseRefName === branch);
  requireThat(distinct(scoped.map((p) => p.mergeCommit.oid)), "duplicate-github-outcome");
  return { ...parsed.data, pullRequests: scoped };
}

type Target = { commit: string; committedAt: string; pr?: number };
type Candidate = Pick<OutcomeEvent, "kind" | "confidence">;

const uncertain =
  /\b(?:not|never|no|without|example|sample|unrelated|unconfirmed|hypothetical|pre[- ]?existing|predates?|before|already|possible|possibly|might|could|would|if|suspect(?:ed)?|ruled out|unlikely|unaffected|maybe|perhaps)\b/i;

// Keep prose around inline identifiers. Never search inside code, link text
// or an arbitrary URL for otherwise plausible references. For a Markdown
// link the destination must identify the same PR as any number in its label.
function prose(line: string) {
  return line
    .replace(/(?<!\x60)(\x60{1,2})(?!\x60)[^\x60]+\1(?!\x60)/g, "…")
    .replace(/\[([^\]\[]*)\]\(([^()\s]+)\)/g, (_, label: string, href: string) => {
      const url = href.startsWith("/") ? "https://github.com" + href : href;
      const local =
        /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull\/[1-9]\d{0,14}|commit\/[a-f0-9]{40})$/i.exec(url);
      if (!local || uncertain.test(label) || /["“”‘’'…?/]|\b(?:issue|ticket)\b/i.test(label)) return "…";
      for (const id of label.matchAll(/(?:#|\b(?:PR|pull request) |^)(\d+)/gi)) {
        if (local[1] !== "pull/" + id[1]) return "…";
      }
      return url;
    })
    .replace(/<(https:\/\/github\.com\/[^\s<>]+)>/gi, "$1")
    .replace(/(?<=\w)['’]s\b/g, "s")
    .replace(/\b(PR|pull request) ([1-9]\d{0,14})(?=$|[\s.,;:!)])/gi, "$1 #$2");
}

// Inspect only short, unquoted prose. Templates, copied text and speculative
// references are particularly noisy in both issue and pull request bodies.
function* claims(record: z.infer<typeof item>, hostname = "github.com", closure = false) {
  const lines = [record.title, ...(record.body ?? "").split(/\r?\n/)];
  let fence = "";
  let comment = false;
  let quoted = false;
  for (const line of lines) {
    if (comment || line.includes("<!--")) {
      comment = line.lastIndexOf("-->") < line.lastIndexOf("<!--") || !line.includes("-->");
      continue;
    }
    const delimiter = /^\s*(~{3,}|\x60{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence)) fence = "";
      continue;
    }
    if (fence || /^(?:\s*>|\s{4}|\t)/.test(line) || line.length > 1024) continue;
    if (quoted || /<(?:pre|blockquote|code)\b/i.test(line)) {
      quoted = !/<\/(?:pre|blockquote|code)>/i.test(line);
      continue;
    }
    if (/\x60\s*(?:not|never|no|without|unrelated)\s*\x60/i.test(line)) continue;
    // The reference grammar uses one internal origin for relative and
    // absolute links. Never treat the public host as local to an enterprise.
    const scoped =
      hostname === "github.com"
        ? line
        : line.replace(/https:\/\/([a-z0-9.-]+)\//gi, (prefix, host: string) =>
            host.toLowerCase() === hostname
              ? "https://github.com/"
              : host.toLowerCase() === "github.com"
                ? "https://foreign.invalid/"
                : prefix,
          );
    const text = prose(scoped.trim());
    if (/["“”‘’'\x60?]|\]\(/.test(text)) continue;
    // The closure parser accepts only a complete closing directive. A word such
    // as "example" in the owner of an issue URL is not a qualification.
    if (!closure && uncertain.test(text.replace(reference, ""))) continue;
    yield text;
  }
}

// Timing and implementation descriptions can justify inspection, but cannot
// establish causation. Require a specific failure near a single reference.
const failure =
  /\b(?:fails?(?! (?:closed|open|fast|safely))|failed|failing|failures?(?! (?:handling|messages?|reports?|tests?))|broke|broken|breaks|crash(?:es|ed|ing)?|hangs?|hung|deadlocks?|timed? out|times out|throws|threw|misreports?|regress(?:ion|ed)|reject(?:ed|s) (?:every|valid|legitimate|all)|lost|missing|incorrect(?:ly)?|wrong|unhandled|silently (?:drops?|ignores?|skips?)|(?:returns?|returned) (?:an? )?(?:error|[45]\d\d))\b/i;
function failureNearChange(before: string, after: string) {
  const left = before
    .split(/[.!]\s+/)
    .at(-1)!
    .slice(-200);
  const [right = "", next = ""] = after.slice(0, 320).split(/[.!]\s+/, 2);
  // Allow a directly connected consequence in the following sentence.
  // Never borrow arbitrary failure words from the rest of the description.
  const linked = /^(?:this|that|it|as a result|consequently)\b|\b(?:now|so)\b/i.test(next);
  const statement = left + " … " + right + (linked ? " " + next : "");
  if (
    !failure.test(statement) ||
    /\b(?:still|previously|existing|unrelated|except|even after|fixed|resolved|prevent(?:ed|s)?|expected|designed to|intentionally|correctly|should|may|might|can|will)\b/i.test(
      statement,
    )
  )
    return false;
  return (
    /\b(?:since|after)(?: merging| landing)?\s*$/i.test(left) ||
    /\b(?:introduced|added|changed|removed|modified|updated|implemented) (?:by|in|with)\s*$/i.test(left) ||
    /\b(?:change|check|code|logic|implementation|update|patch) (?:from|in)\s*$/i.test(left) ||
    /\b(?:changed|gained|added|moved|switched|introduced)\b[^.!?]{1,80}\(\s*$/i.test(left) ||
    /^\s+(?:changed|introduced|added|removed|moved|switched|replaced|enabled|disabled|made|updated|started|stopped|dropped|causes?|check|change|patch|implementation)\b/i.test(
      after,
    )
  );
}

function classify(
  before: string,
  after: string,
  issue: boolean,
  explicit: boolean,
  repair: boolean,
  single: boolean,
): Candidate | undefined {
  if (
    !issue &&
    /^(?:this reverts|revert(?:s|ed)?|roll(?:ed)? back)\s+$/i.test(before) &&
    /^(?:\s*$|[.,:;](?:\s|$))/.test(after)
  )
    return { kind: "revert", confidence: "probable" };
  if (!issue && /\bfollow[- ]?up (?:to|on|for)\s*$/i.test(before))
    return { kind: "rework", confidence: "possible" };
  const causal =
    /\b(?:regression (?:from|in|after)|regressed (?:in|by|after)|broken by|caused by|bisected to|root cause:)\s*$/i.test(
      before,
    ) ||
    /\b(?:regression|bug|defect|failure|crash|breakage|error) (?:was )?introduced (?:by|in)\s*$/i.test(
      before,
    ) ||
    /^\s+(?:broke|regressed|(?:caused|introduced) (?:an? |the )?(?:regression|bug|defect|failure|crash|breakage|error))\b/i.test(
      after,
    );
  if (causal)
    return { kind: issue ? "regression" : "fix", confidence: issue || repair ? "probable" : "possible" };
  // "Fixes #123" is routinely an issue-closing directive. Require a typed
  // PR/commit reference or more specific causal wording.
  if (!issue && explicit && /\b(?:fix(?:es|ed)?|repair(?:s|ed)?)\s+$/i.test(before))
    return { kind: "fix", confidence: "possible" };
  if (single && failureNearChange(before, after))
    return { kind: issue ? "regression" : "fix", confidence: "possible" };
  return;
}

// Require the entire reference, including repository on qualified links.
// A bare SHA must contain all 40 hex digits. Never match a fragment of a
// different URL, foreign owner/repo#N, or abbreviated hash.
const reference =
  /(?<![\w/.:#-])(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull\/([1-9]\d{0,14})|commit\/([a-f0-9]{40}))|(?:([\w.-]+\/[\w.-]+))?#([1-9]\d{0,14})|([a-f0-9]{40}))(?=$|[\s.,;:!)])/gi;

function localContext(line: string, ref: RegExpExecArray, repository: string) {
  const owner = ref[1] ?? ref[4];
  if (owner && owner.toLowerCase() !== repository) return;
  const prefix = line.slice(0, ref.index);
  if (/\b(?:issue|ticket|[\w.-]+\/[\w.-]+:?\s+(?:pr|pull request))\s+$/i.test(prefix)) return;
  const suffix = line.slice(ref.index + ref[0].length);
  if (/^\s+(?:in|on|of|from)\s+[\w.-]+\/[\w.-]+/i.test(suffix)) return;
  return { prefix, suffix };
}

export function discoverGitHub(
  repo: string,
  tip: string,
  from: number,
  to: number,
  targets: Target[],
  feed: GitHubOutcomes,
  horizonMs = Infinity,
) {
  requireThat(
    Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to,
    "invalid-outcome-window",
  );
  const bySha = new Map<string, Target>();
  const byPR = new Map<number, string>();
  for (const target of targets) {
    requireThat(
      gitSha.safeParse(target.commit).success &&
        !bySha.has(target.commit) &&
        Number.isFinite(Date.parse(target.committedAt)),
      "invalid-outcome-target",
    );
    requireThat(
      !feed.from || Date.parse(feed.from) <= Date.parse(target.committedAt),
      "incomplete-github-outcome-window",
    );
    bySha.set(target.commit, target);
    if (target.pr !== undefined) {
      requireThat(
        Number.isSafeInteger(target.pr) && target.pr > 0 && !byPR.has(target.pr),
        "invalid-outcome-target",
      );
      byPR.set(target.pr, target.commit);
    }
  }
  for (const pr of feed.pullRequests) {
    const sha = pr.mergeCommit.oid;
    const mapped = byPR.get(pr.number);
    const number = bySha.get(sha)?.pr;
    requireThat(
      (!mapped || mapped === sha) && (!number || number === pr.number),
      "conflicting-github-outcome-target",
    );
    if (bySha.has(sha)) byPR.set(pr.number, sha);
  }
  for (const issue of feed.issues)
    requireThat(!byPR.has(issue.number), "conflicting-github-outcome-target");
  // A PR date cannot establish ancestry. Verify the exact merge SHA lies
  // after the referenced landing on the selected first-parent chain.
  const chain = new Map<string, { index: number; at: number }>();
  if (feed.pullRequests.length) {
    const { rows } = history(repo, tip, { from, to }, undefined, "attribution");
    rows.forEach((row, index) => chain.set(row.commit, { index, at: Date.parse(row.committedAt) }));
  }
  const events: OutcomeEvent[] = [];
  const repository = feed.repository.toLowerCase();
  const cutoff = Math.min(to * 1000, Date.parse(feed.through));
  for (const record of [...feed.pullRequests, ...feed.issues]) {
    const merged = "mergeCommit" in record;
    const at = Date.parse(merged ? record.mergedAt : record.createdAt);
    if (at < from * 1000 || at > cutoff) continue;
    if (record.lastEditedAt && Date.parse(record.lastEditedAt) > cutoff) continue;
    const origin = merged ? chain.get(record.mergeCommit.oid) : undefined;
    if (merged && !origin) continue;
    const repair = /^(?:fix(?:es|ed)?|bugfix|hotfix|repair|correct|restore)\b/i.test(record.title);
    const found = new Map<string, Candidate>();
    for (const line of claims(record, feed.hostname)) {
      const refs = [...line.matchAll(reference)];
      for (const ref of refs) {
        const [, urlRepo, pull, hash, , local, full] = ref;
        const context = localContext(line, ref, repository);
        if (!context) continue;
        const sha = (hash ?? full)?.toLowerCase() ?? byPR.get(Number(pull ?? local));
        if (!sha) continue;
        const target = bySha.get(sha);
        if (!target || Date.parse(target.committedAt) >= at) continue;
        // The current text cannot establish what an issue or PR said before
        // it was edited, even when the original record was in the window.
        if (
          record.lastEditedAt &&
          Date.parse(record.lastEditedAt) > Date.parse(target.committedAt) + horizonMs
        )
          continue;
        if (origin) {
          const earlier = chain.get(sha);
          if (!earlier || earlier.index >= origin.index || earlier.at >= origin.at) continue;
        }
        const { prefix, suffix } = context;
        const before = prefix.replace(/\b(?:pr|pull request|commit)\s+$/i, "");
        const hit = classify(
          before,
          suffix,
          !merged,
          !!(urlRepo || full || before !== prefix),
          repair,
          refs.length === 1,
        );
        if (!hit) continue;
        const old = found.get(sha);
        if (
          !old ||
          (old.confidence === "possible" && hit.confidence === "probable") ||
          hit.kind === "revert"
        )
          found.set(sha, hit);
      }
    }
    for (const [commit, hit] of found)
      events.push({
        commit,
        at: new Date(at).toISOString(),
        ...hit,
        source: githubSource(feed, record.number),
      });
  }
  return { events, trails: issueTrails(feed, byPR, chain, cutoff, horizonMs) };
}

// An issue may mention a PR for many reasons. Keep paths through an issue
// separate from events, even when a merged PR explicitly closes that issue.
export type IssueTrail = {
  commit: string;
  pr: number;
  issue: number;
  closingPR: number;
};

function issueTrails(
  feed: GitHubOutcomes,
  byPR: Map<number, string>,
  chain: Map<string, { index: number; at: number }>,
  cutoff: number,
  horizonMs: number,
) {
  const trails: IssueTrail[] = [];
  if (!feed.issues.length || !byPR.size || !chain.size) return trails;
  const repo = feed.repository.toLowerCase();
  const closing = new Map<number, typeof feed.pullRequests>();
  for (const pr of feed.pullRequests) {
    if (!chain.has(pr.mergeCommit.oid) || Date.parse(pr.mergedAt) > cutoff) continue;
    const ids = new Set<number>();
    for (const line of claims(pr, feed.hostname, true)) {
      const link =
        /^(?:[-*] )?(?:fix(?:es|ed)?|clos(?:e|es|ed)|resolv(?:e|es|ed))[: ]+(?:(?:([\w.-]+\/[\w.-]+))?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/)([1-9]\d{0,14})[.!]?$/i.exec(
          line,
        );
      if (link && (link[1] ?? link[2] ?? repo).toLowerCase() === repo) ids.add(Number(link[3]));
    }
    for (const n of ids) {
      const pulls = closing.get(n) ?? [];
      pulls.push(pr);
      closing.set(n, pulls);
    }
  }
  for (const issue of feed.issues) {
    const repairs = closing.get(issue.number);
    if (!repairs) continue;
    const opened = Date.parse(issue.createdAt);
    const seen = new Set<number>();
    for (const line of claims(issue, feed.hostname))
      for (const match of line.matchAll(reference)) {
        const [, , pull, , , local] = match;
        if (!localContext(line, match, repo)) continue;
        const pr = Number(pull ?? local),
          commit = byPR.get(pr);
        if (!commit || seen.has(pr)) continue;
        seen.add(pr);
        const target = chain.get(commit);
        if (!target || target.at >= opened) continue;
        const due = Math.min(target.at + horizonMs, cutoff);
        if (issue.lastEditedAt && Date.parse(issue.lastEditedAt) > due) continue;
        for (const fix of repairs) {
          const at = Date.parse(fix.mergedAt);
          const landing = chain.get(fix.mergeCommit.oid)!;
          if (
            landing.index <= target.index ||
            landing.at <= opened ||
            landing.at > due ||
            at <= opened ||
            at > due ||
            (fix.lastEditedAt && Date.parse(fix.lastEditedAt) > due)
          )
            continue;
          trails.push({ commit, pr, issue: issue.number, closingPR: fix.number });
        }
      }
  }
  return trails;
}

export function githubOutcomeLinks(...args: Parameters<typeof discoverGitHub>) {
  return discoverGitHub(...args).events;
}
