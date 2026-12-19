import { z } from "zod";
import { gitSha, id, requireThat } from "../core.js";

const labels = z.strictObject({
  factory: id,
  version: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,95}$/)
    .optional(),
  task: id.optional(),
});
const inputMap = z.strictObject({
  commits: z.array(labels.extend({ commit: gitSha })).default([]),
  authors: z.array(labels.extend({ email: z.email().max(254).toLowerCase() })).default([]),
});
type Labels = z.infer<typeof labels>;
export type AttributionMap = {
  commits: ReadonlyMap<string, Labels>;
  authors: ReadonlyMap<string, Labels>;
};
export type Attribution = {
  id: string | null;
  version: string | null;
  source: "record" | "trailer" | "author" | "conflict" | "unknown";
  task?: string;
  disputed?: boolean;
};

export function parseAttribution(input: unknown): AttributionMap {
  const parsed = inputMap.safeParse(input);
  requireThat(parsed.success, "invalid-attribution-map");
  const { commits, authors } = parsed.data;
  const byCommit = new Map(commits.map(({ commit, ...entry }) => [commit, entry]));
  const byAuthor = new Map(authors.map(({ email, ...entry }) => [email, entry]));
  requireThat(
    byCommit.size === commits.length && byAuthor.size === authors.length,
    "duplicate-attribution",
  );
  return { commits: byCommit, authors: byAuthor };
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

export function attribute(
  map: AttributionMap,
  commit: string,
  email: string,
  trailers: string,
): Attribution {
  const record = map.commits.get(commit);
  const claim = fromTrailers(trailers);
  if (!record && claim) return claim;
  const entry = record ?? map.authors.get(email.toLowerCase());
  if (!entry) return { id: null, version: null, source: "unknown" };
  const result: Attribution = {
    id: entry.factory,
    version: entry.version ?? null,
    source: record ? "record" : "author",
  };
  if (entry.task) result.task = entry.task;
  if (
    claim &&
    (claim.id !== result.id || (claim.version && result.version && claim.version !== result.version))
  )
    result.disputed = true;
  return result;
}
