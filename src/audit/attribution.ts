import { z } from "zod";
import { distinct, gitSha, id, requireThat } from "../core.js";

const labels = z.strictObject({
  factory: id,
  version: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,95}$/)
    .optional(),
  task: id.optional(),
  scope: z.enum(["factory", "workflow", "publisher"]).optional(),
});
const landing = labels.extend({ commit: gitSha });
const marker = z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/);
const login = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_./-]{0,95}(?:\[bot\])?$/i)
  .toLowerCase();
const label = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s.trim() === s && !/[\r\n\0]/.test(s))
  .toLowerCase();
// Git records an author address as written and never checks its syntax. A
// bot has "[bot]" in the local part, git-svn writes "user@host@<uuid>" or
// "(no author)@<uuid>", and other importers leave out the "@". The key is only
// compared with %ae. Refuse angle brackets, a NUL, a line break and outer
// whitespace, which mark a slip in the map, and an unpaired surrogate, which
// decoded UTF-8 never holds. Refuse U+FFFD too, because distinct invalid UTF-8
// byte sequences decode to the same address.
const address = z
  .string()
  .min(1)
  .max(254)
  .refine((s) => s.trim() === s && !/[<>\0\r\n\uFFFD]/.test(s) && s.isWellFormed())
  .toLowerCase();
// Accept extra fields in gh's exported data, but never in the caller's rules.
// Only the number and the result of matching the rules survive ingestion.
const pullRequest = z.object({
  number: z.int().positive(),
  mergedAt: z.iso.datetime({ offset: true }),
  mergeCommit: z.object({ oid: gitSha }),
  // Deleted accounts can be null. Keep the merge observable without ever
  // satisfying an author rule, even one combined with a matching label.
  author: z.object({ login }).nullable(),
  labels: z.array(z.object({ name: label })),
});
const rule = labels
  .extend({ author: login.optional(), label: label.optional() })
  .refine((r) => r.author !== undefined || r.label !== undefined);
const records = z.array(landing).optional();
const pulls = z.array(pullRequest).optional();
const inputMap = z.strictObject({
  commits: z.array(landing).default([]),
  authors: z.array(labels.extend({ email: address })).default([]),
  ci: records,
  github: z.strictObject({ pullRequests: pulls, rules: z.array(rule) }).optional(),
  markers: z.array(marker).max(16).optional(),
});
const feedsInput = z.strictObject({ github: pulls, ci: records });
type Labels = z.infer<typeof labels>;
export type AttributionMap = {
  commits: ReadonlyMap<string, Labels>;
  authors: ReadonlyMap<string, Labels>;
  ci: ReadonlyMap<string, Labels>;
  github: ReadonlyMap<string, Attribution>;
  markers?: string[];
};
export type Attribution = {
  id: string | null;
  version: string | null;
  source:
    | "record"
    | "trailer"
    | "author"
    | "conflict"
    | "unknown"
    | "ci"
    | "github-author"
    | "github-label"
    | "github-author-label";
  task?: string;
  scope?: Labels["scope"];
  pr?: number;
  markers?: string[];
  disputed?: boolean;
};

function assigned(entry: Labels, source: Attribution["source"]): Attribution {
  const result: Attribution = { id: entry.factory, version: entry.version ?? null, source };
  if (entry.task) result.task = entry.task;
  if (entry.scope) result.scope = entry.scope;
  return result;
}

function matchPullRequest(pr: z.infer<typeof pullRequest>, rules: z.infer<typeof rule>[]): Attribution {
  const names = new Set(pr.labels.map((l) => l.name));
  const matches = rules.filter(
    (r) => (!r.author || r.author === pr.author?.login) && (!r.label || names.has(r.label)),
  );
  let result: Attribution = { id: null, version: null, source: "unknown", pr: pr.number };
  for (const r of matches) {
    const source = r.author ? (r.label ? "github-author-label" : "github-author") : "github-label";
    const next = assigned({ ...r, scope: r.scope ?? (r.label ? "workflow" : "publisher") }, source);
    if (result.id !== null) {
      if (
        result.id !== next.id ||
        result.scope !== next.scope ||
        result.version !== next.version ||
        result.task !== next.task
      )
        return { id: null, version: null, source: "conflict", pr: pr.number };
      // Keep the most specific corroborating source regardless of input order.
      if (result.source === "github-author-label" || source === "github-author") continue;
    }
    result = { ...next, pr: pr.number };
  }
  return result;
}

export function parseAttribution(
  input: unknown,
  feeds: { github?: unknown; ci?: unknown } = {},
): AttributionMap {
  const parsed = inputMap.safeParse(input);
  const external = feedsInput.safeParse(feeds);
  requireThat(parsed.success && external.success, "invalid-attribution-map");
  const { commits, authors, github, markers } = parsed.data;
  requireThat(
    !(github?.pullRequests && external.data.github) && !(parsed.data.ci && external.data.ci),
    "duplicate-attribution",
  );
  const ci = parsed.data.ci ?? external.data.ci ?? [];
  const prs = github?.pullRequests ?? external.data.github;
  requireThat(!github || prs, "invalid-attribution-map");
  const byCommit = new Map(commits.map(({ commit, ...entry }) => [commit, entry]));
  const byAuthor = new Map(authors.map(({ email, ...entry }) => [email, entry]));
  const byCI = new Map(ci.map(({ commit, ...entry }) => [commit, entry]));
  const byMerge = new Map<string, Attribution>();
  if (prs) {
    requireThat(distinct(prs.map((p) => p.number)), "duplicate-attribution");
    for (const pr of prs) {
      requireThat(!byMerge.has(pr.mergeCommit.oid), "duplicate-attribution");
      byMerge.set(pr.mergeCommit.oid, matchPullRequest(pr, github?.rules ?? []));
    }
  }
  requireThat(
    byCommit.size === commits.length &&
      byAuthor.size === authors.length &&
      byCI.size === ci.length &&
      (!markers || distinct(markers.map((s) => s.toLowerCase()))),
    "duplicate-attribution",
  );
  return { commits: byCommit, authors: byAuthor, ci: byCI, github: byMerge, markers };
}

// Git supplies only the two requested keys from its parsed trailer block.
// A malformed claim must not silently fall through to an author inference.
function fromTrailers(raw: string): Attribution | undefined {
  if (!raw) return;
  const conflict: Attribution = { id: null, version: null, source: "conflict" };
  const values = new Map<string, string>();
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const match = /^(factory|factory-version): (.*)$/i.exec(line);
    if (!match) return conflict;
    const key = match[1]!.toLowerCase();
    const value = match[2]!;
    if (values.has(key) && values.get(key) !== value) return conflict;
    values.set(key, value);
  }
  const parsed = labels.safeParse({
    factory: values.get("factory"),
    version: values.get("factory-version"),
  });
  if (!parsed.success) return conflict;
  return { id: parsed.data.factory, version: parsed.data.version ?? null, source: "trailer" };
}

// A publisher can submit work from many factories. Its identity alone
// neither corroborates nor contradicts a claim about the generating factory.
function contradicts(chosen: Attribution, other?: Attribution) {
  if (!other || other.source === "unknown") return false;
  if (other.source === "conflict") return true;
  if ((chosen.scope ?? "factory") !== (other.scope ?? "factory")) return false;
  return (
    chosen.id !== other.id ||
    (chosen.version !== null && other.version !== null && chosen.version !== other.version) ||
    (chosen.task !== undefined && other.task !== undefined && chosen.task !== other.task)
  );
}

export function attribute(
  map: AttributionMap,
  commit: string,
  email: string,
  trailers: string,
): Attribution {
  const record = map.commits.get(commit);
  const ci = map.ci.get(commit);
  const run = ci && assigned({ ...ci, scope: ci.scope ?? "factory" }, "ci");
  const pr = map.github.get(commit);
  const claim = fromTrailers(trailers);
  let result: Attribution;
  if (record || run) {
    result = record ? assigned(record, "record") : run!;
    if (contradicts(result, claim) || contradicts(result, run) || contradicts(result, pr))
      result.disputed = true;
  } else if (claim) {
    result = contradicts(claim, pr) ? { id: null, version: null, source: "conflict" } : claim;
  } else if (pr && pr.source !== "unknown") {
    result = { ...pr };
  } else {
    const hint = map.authors.get(email.toLowerCase());
    result = hint ? assigned(hint, "author") : { id: null, version: null, source: "unknown" };
  }
  if (pr) result.pr = pr.pr;
  return result;
}
