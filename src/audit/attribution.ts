import { z } from "zod";
import { distinct, gitSha, id, requireThat } from "../core.js";
import { testClaim, type TestClaim } from "./pr-claims.js";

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
// Keep only the number, attribution result and derived test claim. Never
// copy PR text into the factory map or the report.
const pullRequest = z.object({
  title: z.unknown().optional(),
  body: z.unknown().optional(),
  lastEditedAt: z.unknown().optional(),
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
// GitHub bot noreply addresses can contain brackets. Treat aliases as exact
// identifiers, with no regex or substring matching on personal names.
const coName = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^<>\x00-\x1f\x7f\uFFFD]+$/)
  .refine((s) => s === s.trim())
  .toLowerCase();
const coEmail = z
  .string()
  .max(254)
  .regex(/^[^<>@\s\x00-\x1f\x7f\uFFFD]+@[^<>@.\s\x00-\x1f\x7f\uFFFD]+(?:\.[^<>@.\s\x00-\x1f\x7f\uFFFD]+)*$/)
  .toLowerCase();
const coAuthor = labels
  .extend({
    name: coName.optional(),
    email: coEmail.optional(),
    bot: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,79}\[bot\]$/i)
      .toLowerCase()
      .optional(),
  })
  .refine((r) => (r.bot ? !r.name && !r.email : r.name !== undefined || r.email !== undefined));
const validation = z.enum(["passed", "failed", "missing", "unknown"]);
export type Validation = z.infer<typeof validation>;
const records = z
  .array(
    z.union([
      landing.extend({ validation: validation.optional() }),
      z.strictObject({ commit: gitSha, validation }),
    ]),
  )
  .optional();
const pulls = z.array(pullRequest).optional();
const inputMap = z.strictObject({
  commits: z.array(landing).default([]),
  authors: z.array(labels.extend({ email: address })).default([]),
  coAuthors: z.array(coAuthor).default([]),
  ci: records,
  github: z.strictObject({ pullRequests: pulls, rules: z.array(rule) }).optional(),
  markers: z.array(marker).max(16).optional(),
});
const feedsInput = z.strictObject({ github: pulls, ci: records, knownAgents: z.boolean().optional() });

// GitHub CLI app names, public PR logins and credited bot addresses are
// separate evidence. A display name alone is never a built-in identifier.
const agents: { id: string; logins: string[]; emails: string[]; names?: string[] }[] = [
  {
    id: "Factory-Droid",
    logins: ["app/factory-droid", "factory-droid[bot]"],
    emails: ["138933559+factory-droid[bot]@users.noreply.github.com"],
  },
  {
    id: "Devin",
    logins: ["app/devin-ai-integration", "devin-ai-integration[bot]"],
    emails: ["158243242+devin-ai-integration[bot]@users.noreply.github.com"],
  },
  {
    id: "Jules",
    logins: ["app/google-labs-jules", "google-labs-jules[bot]"],
    emails: ["161369871+google-labs-jules[bot]@users.noreply.github.com"],
  },
  {
    id: "Copilot",
    logins: ["app/copilot-swe-agent", "copilot-swe-agent[bot]", "copilot"],
    emails: ["198982749+copilot@users.noreply.github.com", "223556219+copilot@users.noreply.github.com"],
  },
  {
    id: "Claude",
    logins: [],
    emails: ["noreply@anthropic.com"],
    // This is a shared address, so require a recognized accompanying credit.
    names: ["claude", "claude code", "claude opus 5.5"],
  },
];
type Labels = z.infer<typeof labels>;
type CoAuthorRule = Labels & { fallback?: boolean; names?: string[] };
type PrMatch = Attribution & { knownPublisher?: string };
export type AttributionMap = {
  testClaims?: ReadonlyMap<string, TestClaim>;
  commits: ReadonlyMap<string, Labels>;
  authors: ReadonlyMap<string, Labels>;
  coAuthors: ReadonlyMap<string, CoAuthorRule>;
  knownAgents?: boolean;
  ci: ReadonlyMap<string, Labels>;
  validation?: ReadonlyMap<string, Validation>;
  github: ReadonlyMap<string, PrMatch>;
  policyCleanups?: ReadonlySet<string>;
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
    | "co-author"
    | "branch"
    | "shared"
    | "ci"
    | "github-author"
    | "github-label"
    | "github-author-label";
  task?: string;
  scope?: Labels["scope"];
  pr?: number;
  markers?: string[];
  disputed?: boolean;
  contributors?: Contributor[];
  coAuthors?: { trailers: number; unmatched: number; ambiguous: number };
  branch?: { commits: number; credited: number };
  supporting?: Contributor[];
};
type Contributor = Pick<Attribution, "id" | "source" | "version" | "task" | "scope">;

export function confidence(a: Attribution) {
  if (a.id === null) return "unassigned";
  if (a.disputed) return "disputed";
  if (a.source === "record" || a.source === "ci") return "direct";
  return a.source === "trailer" ? "self-reported" : "inferred";
}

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
  feeds: { github?: unknown; ci?: unknown; knownAgents?: boolean } = {},
  cleanupLabels: string[] = [],
): AttributionMap {
  const parsed = inputMap.safeParse(input);
  const external = feedsInput.safeParse(feeds);
  requireThat(parsed.success && external.success, "invalid-attribution-map");
  const { commits, authors, coAuthors, github, markers } = parsed.data;
  requireThat(
    !(github?.pullRequests && external.data.github) && !(parsed.data.ci && external.data.ci),
    "duplicate-attribution",
  );
  const ci = parsed.data.ci ?? external.data.ci ?? [];
  const prs = github?.pullRequests ?? external.data.github;
  requireThat(!github || prs, "invalid-attribution-map");
  const byCommit = new Map(commits.map(({ commit, ...entry }) => [commit, entry]));
  const byAuthor = new Map(authors.map(({ email, ...entry }) => [email, entry]));
  const byCoAuthor = new Map<string, CoAuthorRule>(
    coAuthors.map(({ name, email, bot, ...entry }) => [bot ?? JSON.stringify([name, email]), entry]),
  );
  const byCI = new Map<string, Labels>();
  const checks = new Map<string, Validation>();
  for (const { commit, validation, ...entry } of ci) {
    if (validation) checks.set(commit, validation);
    if ("factory" in entry) byCI.set(commit, entry);
  }
  const byMerge = new Map<string, PrMatch>();
  const policyCleanups = new Set<string>();
  const testClaims = new Map<string, TestClaim>();
  if (prs) {
    requireThat(distinct(prs.map((p) => p.number)), "duplicate-attribution");
    for (const pr of prs) {
      requireThat(!byMerge.has(pr.mergeCommit.oid), "duplicate-attribution");
      const match: PrMatch = matchPullRequest(pr, github?.rules ?? []);
      if (pr.labels.some((label) => cleanupLabels.includes(label.name)))
        policyCleanups.add(pr.mergeCommit.oid);
      if (external.data.knownAgents && match.source === "unknown" && pr.author) {
        const login = pr.author.login;
        match.knownPublisher = agents.find((agent) => agent.logins.includes(login))?.id;
      }
      byMerge.set(pr.mergeCommit.oid, match);
      const claim = testClaim(pr);
      if (claim) testClaims.set(pr.mergeCommit.oid, claim);
    }
  }
  requireThat(
    byCommit.size === commits.length &&
      byAuthor.size === authors.length &&
      byCoAuthor.size === coAuthors.length &&
      distinct(ci.map((c) => c.commit)) &&
      (!markers || distinct(markers.map((s) => s.toLowerCase()))),
    "duplicate-attribution",
  );
  if (external.data.knownAgents) {
    for (const agent of agents)
      for (const email of agent.emails) {
        const key = JSON.stringify([undefined, email]);
        if (!byCoAuthor.has(key))
          byCoAuthor.set(key, {
            factory: agent.id + "-credit",
            scope: "workflow",
            fallback: true,
            names: agent.names,
          });
      }
  }
  return {
    commits: byCommit,
    authors: byAuthor,
    coAuthors: byCoAuthor,
    ...(external.data.knownAgents && { knownAgents: true }),
    ci: byCI,
    ...(checks.size && { validation: checks }),
    github: byMerge,
    ...(policyCleanups.size && { policyCleanups }),
    ...(testClaims.size > 0 && { testClaims }),
    markers,
  };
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

// Compare bot login local parts only on GitHub and Enterprise Cloud mail
// domains. Never match a display name, arbitrary domain or partial login.
function loginCredit(email: string | undefined) {
  return (
    email &&
    /^(?:[1-9]\d{0,19}\+)?([a-z0-9][a-z0-9_-]{0,79}\[bot\])@(?:users\.noreply\.|noreply\.)?(?:github\.com|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?ghe\.com)$/.exec(
      email,
    )?.[1]
  );
}

function coAuthorHints(map: AttributionMap, raw: string) {
  const unique = new Map<string, Contributor>();
  const credits = new Set<Contributor>();
  const stats = { trailers: 0, unmatched: 0, ambiguous: 0 };
  for (const line of raw.split("\n")) {
    if (!line) continue;
    stats.trailers++;
    const parsed = /^([^<>]+?)\s*<([^<>]+)>$/.exec(line.trim());
    const name = coName.safeParse(parsed?.[1]?.trim() ?? line.trim()).data;
    const email = coEmail.safeParse(parsed?.[2]).data;
    // A broken address must not fall back to a name match.
    if (!name || (parsed && !email)) {
      stats.unmatched++;
      continue;
    }
    const matches = new Map<string, Contributor>();
    const bot = loginCredit(email);
    for (const rule of [
      map.coAuthors.get(JSON.stringify([name, email])),
      map.coAuthors.get(JSON.stringify([name, undefined])),
      bot ? map.coAuthors.get(bot) : undefined,
      map.coAuthors.get(JSON.stringify([undefined, email])),
    ]) {
      // An explicit name or composite alias takes precedence over the final
      // email-only lookup when that lookup is a built-in fallback.
      if (!rule || (rule.fallback && matches.size) || (rule.names && !rule.names.includes(name))) continue;
      const hint = assigned({ ...rule, scope: rule.scope ?? "factory" }, "co-author");
      if (rule.fallback) credits.add(hint);
      matches.set(JSON.stringify(hint), hint);
    }
    if (!matches.size && map.knownAgents && bot?.endsWith("-implementation[bot]")) {
      const hint = assigned({ factory: bot.slice(0, -5) + "-credit", scope: "workflow" }, "co-author");
      credits.add(hint);
      matches.set(JSON.stringify(hint), hint);
    }
    if (matches.size === 0) stats.unmatched++;
    else if (matches.size > 1) stats.ambiguous++;
    else for (const [key, hint] of matches) unique.set(key, hint);
  }
  const contributors = [...unique].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
  return { contributors, stats, credits };
}

function includeCoAuthors(
  chosen: Attribution,
  map: AttributionMap,
  raw: string,
  builtinPublisher: boolean,
): Attribution {
  const { contributors, stats, credits } = coAuthorHints(map, raw);
  const context = { contributors, coAuthors: stats };
  // A bot credit can coexist with an unrelated workflow or other assignment.
  // Only caller-supplied aliases can dispute or override an existing group.
  const explicit = contributors.filter((item) => !credits.has(item));
  const producers = explicit.filter((item) => item.scope === "factory");
  const scoped = explicit.filter((item) => item.scope === (chosen.scope ?? "factory"));
  // Keep direct records, explicit claims and contradictions intact. A PR
  // publisher is a different role and can coexist with a mapped producer.
  const fallback =
    chosen.source === "unknown" ||
    (builtinPublisher && (explicit.length || stats.ambiguous)) ||
    (producers.length &&
      chosen.scope &&
      chosen.scope !== "factory" &&
      chosen.source !== "record" &&
      chosen.source !== "ci");
  if (!fallback) {
    const disagreement = scoped.length && scoped.every((hint) => contradicts(chosen, hint));
    if (chosen.id !== null && (disagreement || stats.ambiguous)) chosen.disputed = true;
    return { ...chosen, ...context };
  }
  const hints = producers.length ? producers : explicit.length ? explicit : contributors;
  const supporting = chosen.id ? [chosen] : undefined;
  const detail = { ...context, ...(supporting && { supporting }) };
  if (stats.ambiguous || new Set(hints.map((c) => c.id)).size !== hints.length)
    return { id: null, version: null, source: "conflict", ...detail };
  if (hints.length > 1) return { id: null, version: null, source: "shared", ...detail };
  return { ...(hints[0] ?? chosen), ...detail };
}

export function attribute(
  map: AttributionMap,
  commit: string,
  email: string,
  trailers: string,
  coAuthors = "",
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
    if (hint) result = assigned(hint, "author");
    else if (pr?.knownPublisher)
      result = assigned({ factory: pr.knownPublisher + "-publisher", scope: "publisher" }, "github-author");
    else result = { id: null, version: null, source: "unknown" };
  }
  if (pr) result.pr = pr.pr;
  if (map.coAuthors.size && coAuthors) {
    result = includeCoAuthors(
      result,
      map,
      coAuthors,
      result.source === "github-author" && !!pr?.knownPublisher,
    );
    if (pr) result.pr = pr.pr;
  }
  return result;
}

// Branch commits supply hints only. A merge remains a single observation,
// and records, author mappings and PR rules keyed to other SHAs never travel.
export function branchAttribution(
  merge: Attribution,
  map: AttributionMap,
  commits: { trailers: string; credits: string }[],
): Attribution {
  if (merge.source !== "unknown" || merge.coAuthors) return merge;
  const choices = new Map<string, Contributor>();
  const contributors = new Map<string, Contributor>();
  let credited = 0,
    conflict = false;
  for (const { trailers, credits } of commits) {
    const claim = fromTrailers(trailers);
    const hints = coAuthorHints(map, credits);
    if (!claim && !hints.contributors.length && !hints.stats.ambiguous) continue;
    credited++;
    if (claim?.source === "conflict" || hints.stats.ambiguous) conflict = true;
    for (const c of hints.contributors) contributors.set(JSON.stringify(c), c);
    if (claim?.id) {
      if (hints.contributors.some((c) => !hints.credits.has(c) && contradicts(claim, c))) conflict = true;
      choices.set(JSON.stringify(claim), claim);
    } else {
      for (const c of hints.contributors) choices.set(JSON.stringify(c), c);
    }
  }
  if (!credited) return merge;
  const detail = {
    ...merge,
    branch: { commits: commits.length, credited },
    ...(contributors.size && {
      contributors: [...contributors].sort(([a], [b]) => a.localeCompare(b)).map(([, c]) => c),
    }),
  };
  const byId = Map.groupBy(choices.values(), (c) => c.id);
  const disagree = [...byId.values()].some(
    (group) =>
      new Set(group.map((c) => c.scope ?? "factory")).size > 1 ||
      new Set(group.map((c) => c.version).filter(Boolean)).size > 1 ||
      new Set(group.map((c) => c.task).filter(Boolean)).size > 1,
  );
  if (conflict || disagree) return { ...detail, source: "conflict" };
  if (byId.size > 1) return { ...detail, source: "shared", supporting: [...choices.values()] };
  const group = [...choices.values()];
  const first = group[0]!;
  return {
    ...detail,
    id: first.id,
    source: "branch",
    version: group.every((c) => c.version === first.version) ? first.version : null,
    ...(first.scope && { scope: first.scope }),
    ...(first.task && group.every((c) => c.task === first.task) && { task: first.task }),
  };
}
