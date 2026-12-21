// Local post-audit worksheet. Match mentions without consulting any detector
// findings, discovered outcomes, or reviewer decisions.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";

const number = z.int().positive();
const time = z.iso.datetime({ offset: true }).transform(Date.parse);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scope = z.object({
  hostname: z
    .string()
    .max(253)
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i)
    .toLowerCase()
    .default("github.com"),
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i),
  branch: z.string().min(1),
  from: time.optional(),
  through: time,
});
const snapshot = scope.extend({
  pullRequests: z.array(
    z.object({ number, mergeCommit: z.object({ oid: sha }), baseRefName: z.string().optional() }),
  ),
  issues: z.array(
    z.object({
      number,
      title: z.string(),
      body: z.string().nullish(),
      createdAt: time,
      lastEditedAt: time.nullish(),
    }),
  ),
});
const audit = z.object({
  firstParent: z.literal(true),
  outcomes: z.object({
    github: scope,
    through: time,
    days: z.int().min(1).max(9999),
    records: z.array(z.object({ commit: sha, status: z.string() })),
  }),
  commits: z.array(
    z.object({
      commit: sha,
      committedAt: time,
      factory: z.object({ pr: number.optional() }).optional(),
      paths: z.int(),
      skipped: z.array(z.unknown()),
      work: z.string().optional(),
      counts: z.object({ incomplete: z.boolean() }).optional(),
    }),
  ),
});

// Consume the repository qualifier along with the number. A foreign URL or
// owner/repo#N must never be reinterpreted as a local reference.
const mention =
  /(?<![^\s([{"'`<])(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull\/([1-9]\d*)|commit\/([a-f0-9]{40}))|(?:([\w.-]+\/[\w.-]+))?#([1-9]\d*)|([a-f0-9]{40}))(?=$|[\s,;:!?)}\]"'`>]|\.(?=\s|$))/gi;

function check(ok) {
  if (!ok) throw new Error("Inconsistent audit and GitHub snapshot");
}

export function worksheet(report, input) {
  const { outcomes, commits } = audit.parse(report);
  const feed = snapshot.parse(input);
  const { repository, branch, from, through, hostname } = feed;
  const meta = outcomes.github;
  check(
    meta.repository === repository &&
      meta.hostname === hostname &&
      meta.branch === branch &&
      meta.from === from &&
      meta.through === through,
  );
  check(outcomes.through <= through && (from === undefined || from <= outcomes.through));
  const byPR = new Map(),
    bySha = new Map();
  function bind(pr, commit) {
    check(!byPR.has(pr) && !bySha.has(commit));
    byPR.set(pr, commit);
    bySha.set(commit, pr);
  }
  for (const p of feed.pullRequests) {
    check(p.baseRefName === undefined || p.baseRefName === branch);
    bind(p.number, p.mergeCommit.oid);
  }
  const statuses = new Map(outcomes.records.map((r) => [r.commit, r.status]));
  check(statuses.size === outcomes.records.length && statuses.size === commits.length);
  const targets = new Map();
  for (const c of commits) {
    const status = statuses.get(c.commit);
    check(statuses.delete(c.commit));
    const mapped = c.factory?.pr;
    if (mapped && bySha.get(c.commit) !== mapped) bind(mapped, c.commit);
    const pr = bySha.get(c.commit);
    const due = c.committedAt + outcomes.days * 86400000;
    if (
      !pr ||
      status !== "mature" ||
      c.skipped.length ||
      !c.work ||
      c.counts?.incomplete ||
      c.paths <= 0 ||
      due > outcomes.through
    )
      continue;
    check(from === undefined || c.committedAt >= from);
    targets.set(c.commit, { pr, start: c.committedAt, due });
  }
  const root = "https://" + hostname + "/" + repository;
  const origin = hostname === "github.com" ? "" : hostname + "/";
  const references = new RegExp(
    mention.source.replace("github\\.com", hostname.replaceAll(".", "\\.")),
    mention.flags,
  );
  const rows = [];
  const seen = new Set();
  for (const issue of feed.issues) {
    const { number, createdAt } = issue;
    check(!byPR.has(number) && !seen.has(number));
    seen.add(number);
    const matches = new Set();
    for (const [, owner, pull, hash, qualified, local, full] of (
      issue.title +
      "\n" +
      (issue.body ?? "")
    ).matchAll(references)) {
      if ((owner ?? qualified ?? repository).toLowerCase() !== repository.toLowerCase()) continue;
      const commit = (hash ?? full)?.toLowerCase() ?? byPR.get(Number(pull ?? local));
      const target = targets.get(commit);
      if (
        !target ||
        matches.has(commit) ||
        createdAt <= target.start ||
        createdAt > target.due ||
        issue.lastEditedAt > target.due
      )
        continue;
      matches.add(commit);
      rows.push({
        pr: target.pr,
        commit,
        prUrl: root + "/pull/" + target.pr,
        issue: number,
        issueUrl: root + "/issues/" + number,
        at: new Date(createdAt).toISOString(),
        source: "github:" + origin + repository + "#" + number,
      });
    }
  }
  rows.sort((a, b) => a.issue - b.issue || a.pr - b.pr);
  return { repository, rows };
}

if (import.meta.main) {
  try {
    const file = { type: "string" };
    const { values } = parseArgs({ options: { audit: file, snapshot: file } });
    const read = (path) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    console.log(JSON.stringify(worksheet(read(values.audit), read(values.snapshot)), null, 2));
  } catch {
    console.error("Supply --audit FILE and --snapshot FILE from the same GitHub outcome audit.");
    process.exitCode = 2;
  }
}
