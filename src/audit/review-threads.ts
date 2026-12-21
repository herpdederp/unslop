import { z } from "zod";
import { distinct, gitSha, requireThat } from "../core.js";
import { githubBranch, githubHostname, githubRepository, type GitHubOutcomes } from "./github-outcomes.js";

// Discussion URLs are derived from validated coordinates. The snapshot never
// accepts comment text, review decisions, executable markup or arbitrary URLs.
const time = z.iso.datetime({ offset: true });
const thread = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[^\x00-\x1f]+$/),
  comment: z.string().regex(/^[1-9]\d{0,18}$/),
  outdated: z.boolean(),
});
const pr = z.strictObject({
  number: z.int().positive(),
  mergedAt: time,
  oid: gitSha,
  status: z.enum(["complete", "partial", "unavailable"]),
  observed: z.int().min(0).max(1000),
  total: z.int().nonnegative().nullable(),
  unresolved: z.array(thread).max(1000),
});
const schema = z.strictObject({
  version: z.literal(1),
  repository: githubRepository,
  hostname: githubHostname,
  branch: githubBranch,
  from: time,
  through: time,
  capturedAt: time,
  pullRequests: z.array(pr),
});
export type ReviewThreads = z.infer<typeof schema>;

export function parseReviewThreads(
  raw: unknown,
  github?: GitHubOutcomes,
  attribution?: ReadonlyMap<string, { pr?: number }>,
): ReviewThreads {
  const data = schema.safeParse(raw);
  requireThat(data.success, "invalid-review-threads");
  const feed = data.data;
  const { pullRequests: prs, repository, branch, hostname } = feed;
  const from = Date.parse(feed.from),
    through = Date.parse(feed.through),
    captured = Date.parse(feed.capturedAt);
  requireThat(
    from <= through && through <= captured && captured <= Date.now(),
    "invalid-review-thread-window",
  );
  requireThat(
    distinct(prs.map((p) => p.number)) &&
      distinct(prs.map((p) => p.oid)) &&
      distinct(prs.flatMap((p) => p.unresolved.map((t) => t.comment))),
    "duplicate-review-thread-record",
  );
  // Both external PR attribution and outcome feeds can supply merge
  // identities. Neither can contradict a link imported for the same review.
  const byNumber = new Map(prs.map((p) => [p.number, p.oid]));
  const byCommit = new Map(prs.map((p) => [p.oid, p.number]));
  function verify(number: number, oid: string) {
    requireThat(
      (byNumber.get(number) ?? oid) === oid && (byCommit.get(oid) ?? number) === number,
      "review-thread-merge-mismatch",
    );
  }
  if (attribution)
    for (const [oid, match] of attribution) if (match.pr !== undefined) verify(match.pr, oid);
  if (github) {
    requireThat(
      github.repository.toLowerCase() === repository.toLowerCase() &&
        (github.hostname ?? "github.com") === hostname &&
        (!github.branch || github.branch === branch),
      "review-thread-scope-mismatch",
    );
    for (const p of github.pullRequests) verify(p.number, p.mergeCommit.oid);
  }
  for (const p of prs) {
    const when = Date.parse(p.mergedAt);
    requireThat(
      when >= from &&
        when <= through &&
        p.unresolved.length <= p.observed &&
        (p.status === "unavailable"
          ? p.total === null && p.observed === 0
          : p.total !== null &&
            p.observed <= p.total &&
            (p.status !== "complete" || p.total === p.observed)),
      "invalid-review-thread-coverage",
    );
  }
  return feed;
}

export function discussions(feed: ReviewThreads) {
  const index = new Map(
    feed.pullRequests.map((p) => [p.oid, { ...p, byFile: Map.groupBy(p.unresolved, (t) => t.path) }]),
  );
  return {
    links(commit: string, path: string) {
      const p = index.get(commit);
      return p?.byFile.get(path)?.map((t) => ({
        pr: p.number,
        comment: t.comment,
        outdated: t.outdated,
        url:
          "https://" +
          feed.hostname +
          "/" +
          feed.repository +
          "/pull/" +
          p.number +
          "#discussion_r" +
          t.comment,
      }));
    },
    coverage(eligible: string[]) {
      let complete = 0,
        partial = 0,
        unavailable = 0,
        unmatched = 0,
        observed = 0;
      for (const commit of eligible) {
        const p = index.get(commit);
        if (!p) {
          unmatched++;
          continue;
        }
        observed += p.observed;
        if (p.status === "complete") complete++;
        else if (p.status === "partial") partial++;
        else unavailable++;
      }
      return {
        repository: feed.repository,
        hostname: feed.hostname,
        branch: feed.branch,
        from: feed.from,
        through: feed.through,
        capturedAt: feed.capturedAt,
        eligible: eligible.length,
        complete,
        partial,
        unavailable,
        unmatched,
        observed,
      };
    },
  };
}
