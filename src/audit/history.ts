import { z } from "zod";
import { gitSha, parseManifest, requireThat } from "../core.js";
import { git, gitBlobId, gitTreeId, readBlobs } from "../source.js";
import type { Change } from "../analysis/evidence.js";
import {
  attribute,
  branchAttribution,
  type Attribution,
  type AttributionMap,
  type Validation,
} from "./attribution.js";

export type Window = { from: number; to: number; after?: string };

// Git committer times have second precision. A date without a time denotes a UTC calendar day.
export function auditInstant(input: string, end = false) {
  if (z.iso.date().safeParse(input).success) return Date.parse(input) / 1000 + (end ? 86399 : 0);
  requireThat(z.iso.datetime({ offset: true }).safeParse(input).success, "invalid-audit-date");
  const seconds = Date.parse(input) / 1000;
  return end ? Math.floor(seconds) : Math.ceil(seconds);
}

export function auditWindow(
  options: { since?: string; from?: string; to?: string },
  now = Date.now(),
): Window {
  const to = options.to === undefined ? Math.floor(now / 1000) : auditInstant(options.to, true);
  requireThat(options.since === undefined || options.from === undefined, "choose-since-or-from");
  let from: number;
  if (options.from !== undefined) from = auditInstant(options.from);
  else {
    const duration = /^([1-9]\d*)([hdw])$/.exec(options.since ?? "2d");
    requireThat(duration, "invalid-audit-duration");
    const hours = duration[2] === "w" ? 168 : duration[2] === "d" ? 24 : 1;
    from = to - Number(duration[1]) * hours * 3600;
  }
  requireThat(
    Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to,
    "invalid-audit-window",
  );
  return { from, to };
}

type FileDelta = { path: string; before?: string; after?: string; unsupported: boolean };
export type Revision = {
  commit: string;
  merge?: boolean;
  parent: string | null;
  committedAt: string;
  author: string;
  subject: string;
  factory?: Attribution;
  validation?: Validation;
  files: FileDelta[];
};
export type Omission = { path: string; reason: "not-regular" | "oversize" | "binary" | "invalid-manifest" };
export const iso = (timestamp: number) => new Date(timestamp * 1000).toISOString();
const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];

export function resolveHead(repo: string, head: string) {
  requireThat(head && !head.startsWith("-") && !/[\0\r\n]/.test(head), "invalid-audit-head");
  return gitSha.parse(
    git(repo, [...offline, "rev-parse", "--verify", "--end-of-options", head + "^{commit}"])
      .toString()
      .trim(),
  );
}

// rev-list reads the commit object's timestamp without decoding its headers
// according to the message encoding or the repository's log settings.
export function commitTime(repo: string, tip: string) {
  requireThat(tip && !tip.startsWith("-") && !/[\0\r\n]/.test(tip), "invalid-audit-head");
  const [time] = git(repo, [...offline, "rev-list", "--timestamp", "--max-count=1", tip, "--"])
    .toString()
    .split(" ");
  requireThat(
    time && /^\d+$/.test(time) && Number.isSafeInteger(Number(time)),
    "invalid-audit-commit-time",
  );
  return Number(time);
}

// Git's approximate date parser can misread a bare @N near the epoch or
// after 2099. An explicit offset requests a raw timestamp at each bound.
export function timeBounds(from: number, to: number) {
  return ["--since-as-filter=@" + from + " +0000", "--until=@" + to + " +0000"];
}

// A declared encoding can change a decoded committer line even when both
// times are in range. Check all such landings in a single batch.
export function verifyEncodedTimes(repo: string, encoded: Map<string, number>) {
  if (!encoded.size) return;
  const times = git(
    repo,
    [...offline, "rev-list", "--timestamp", "--no-walk", "--stdin"],
    Buffer.from([...encoded.keys()].join("\n") + "\n"),
  );
  for (const line of times.toString().trim().split("\n")) {
    const [time, commit] = line.split(" ");
    requireThat(commit && encoded.get(commit) === Number(time), "unsupported-commit-encoding");
    encoded.delete(commit);
  }
  requireThat(!encoded.size, "unsupported-commit-encoding");
}

// Date bounds are for presentation and attribution bins only. Never use
// timestamps to select an exact range, even with out-of-order commit clocks.
export function revisionWindow(repo: string, head: string, after: string) {
  requireThat(gitSha.safeParse(after).success, "after-requires-full-commit-sha");
  const tip = resolveHead(repo, head);
  if (tip === after) {
    const time = commitTime(repo, tip);
    return { tip, window: { from: time, to: time, after } };
  }
  const problem = "previous-head-not-on-first-parent-chain-check-rewrite-or-fetch-history";
  let log: string;
  try {
    log = git(repo, [
      ...offline,
      "rev-list",
      "--timestamp",
      "--parents",
      "--first-parent",
      after + ".." + tip,
      "--",
    ])
      .toString()
      .trim();
  } catch {
    requireThat(false, problem);
  }
  let from = Infinity,
    to = 0;
  const records = log.split("\n");
  requireThat(records.at(-1)?.split(" ")[2] === after, problem);
  for (const row of records) {
    const time = Number(row.split(" ")[0]);
    requireThat(Number.isSafeInteger(time) && time >= 0, "invalid-audit-commit-time");
    from = Math.min(from, time);
    to = Math.max(to, time);
  }
  return { tip, window: { from, to, after } };
}

export function precedingBase(repo: string, head: string, length: number) {
  const rev = git(repo, [
    ...offline,
    "rev-list",
    "--first-parent",
    "--skip=" + length,
    "--max-count=1",
    head,
    "--",
  ])
    .toString()
    .trim();
  return rev ? gitSha.parse(rev) : undefined;
}
// Regular files compare by blob alone. A link can share a blob with a regular
// file, so keep the entry type for objects we never read as file contents.
function entryId(mode: string, object: string) {
  if (mode === "000000") return undefined;
  return mode === "100644" || mode === "100755" ? object : mode + ":" + object;
}
const nonRegular = (id?: string) => id?.includes(":");

function deltas(fields: string[], i: number) {
  const files: FileDelta[] = [];
  while (fields[i]?.trimStart().startsWith(":")) {
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) [AMDT]$/.exec(fields[i++]!.trimStart());
    const path = fields[i++];
    requireThat(match && path && !path.includes("\uFFFD"), "invalid-audit-diff");
    const before = entryId(match[1]!, match[3]!);
    const after = entryId(match[2]!, match[4]!);
    const unsupported = [before, after].some(nonRegular);
    files.push({ path, before, after, unsupported });
  }
  return { files, next: i };
}

function revisions(repo: string, raw: Buffer, window: Window, attribution?: AttributionMap) {
  const fields = raw.toString("utf8").split("\0");
  const rows: Revision[] = [];
  const candidates = new Set<string>();
  const encoded = new Map<string, number>();
  let i = 0;
  while (i < fields.length - 1) {
    const commit = gitSha.parse(fields[i++]);
    const parents = fields[i++]!.split(" ");
    const parent = parents[0] ? gitSha.parse(parents[0]) : null;
    const time = fields[i++]!,
      encoding = fields[i++]!;
    requireThat(
      /^\d+$/.test(time) &&
        Number.isSafeInteger(Number(time)) &&
        (window.after || (Number(time) >= window.from && Number(time) <= window.to)),
      encoding ? "unsupported-commit-encoding" : "invalid-audit-commit-time",
    );
    if (encoding) encoded.set(commit, Number(time));
    const committedAt = iso(Number(time));
    const author = fields[i++]!,
      subject = fields[i++]!;
    const factory =
      attribution &&
      attribute(
        attribution,
        commit,
        fields[i++]!,
        fields[i++]!,
        attribution.coAuthors.size ? fields[i++]! : "",
      );
    // Git returns only the requested keys. A publication ID or other trailer
    // value is neither an identity nor something to copy into a report.
    if (factory && attribution?.markers?.length) {
      const present = new Set(fields[i++]!.toLowerCase().split("\n"));
      factory.markers = attribution.markers.filter((key) => present.has(key.toLowerCase()));
    }
    if (parents.length > 1 && factory?.source === "unknown" && !factory.coAuthors) candidates.add(commit);
    const { files, next } = deltas(fields, i);
    i = next;
    const validation = attribution?.validation && (attribution.validation.get(commit) ?? "unknown");
    rows.push({
      commit,
      parent,
      ...(parents.length > 1 && { merge: true }),
      committedAt,
      author,
      subject,
      files,
      ...(factory && { factory }),
      ...(validation && { validation }),
    });
  }
  verifyEncodedTimes(repo, encoded);
  if (attribution && candidates.size) inferMerges(repo, rows, candidates, attribution);
  return rows;
}

const trailerOptions = ["-c", "trailer.separators=:", "-c", "core.commentChar=#"];
const factoryKeys = "%(trailers:key=Factory,key=Factory-Version,only,unfold)";
const creditKeys = "%(trailers:key=Co-authored-by,only,unfold,valueonly)";

// Read a contiguous slice once, including the side branches. Consume the
// graph in first-parent order so a shared ancestor belongs only to its first
// landing. A time-filtered gap needs a new range with its own exclusion.
function inferMerges(repo: string, rows: Revision[], candidates: Set<string>, map: AttributionMap) {
  if (
    git(repo, [...offline, "rev-parse", "--is-shallow-repository"])
      .toString()
      .trim() === "true"
  )
    return;
  for (let start = 0; start < rows.length; start++) {
    const first = rows[start]!;
    if (!candidates.has(first.commit)) continue;
    let end = start;
    for (let i = start + 1; i < rows.length && rows[i]!.parent === rows[i - 1]!.commit; i++)
      if (candidates.has(rows[i]!.commit)) end = i;
    const fields = git(repo, [
      ...offline,
      ...trailerOptions,
      "log",
      "--no-patch",
      "--no-notes",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--format=%H%x00%P%x00" + factoryKeys + "%x00" + (map.coAuthors.size ? creditKeys : ""),
      "-z",
      first.parent + ".." + rows[end]!.commit,
      "--",
    ])
      .toString()
      .split("\0");
    type Node = { parents: string[]; trailers: string; credits: string };
    const graph = new Map<string, Node>();
    requireThat(fields.pop() === "" && fields.length % 4 === 0, "invalid-branch-history");
    for (let i = 0; i < fields.length; i += 4) {
      graph.set(gitSha.parse(fields[i]), {
        parents: fields[i + 1]!.split(" ").filter(Boolean),
        trailers: fields[i + 2]!,
        credits: fields[i + 3]!,
      });
    }
    for (let i = start; i <= end; i++) {
      const row = rows[i]!;
      const landing = graph.get(row.commit);
      requireThat(landing && landing.parents[0] === row.parent, "invalid-branch-history");
      graph.delete(row.commit);
      const stack = landing.parents.slice(1);
      const side: Node[] = [];
      while (stack.length) {
        const sha = stack.pop()!;
        const node = graph.get(sha);
        if (!node) continue;
        graph.delete(sha);
        side.push(node);
        for (const parent of node.parents) stack.push(parent);
      }
      if (candidates.has(row.commit)) row.factory = branchAttribution(row.factory!, map, side);
    }
    start = end;
  }
}

export function history(
  repo: string,
  head: string,
  window: Window,
  attribution?: AttributionMap,
  mode: "changes" | "attribution" = "changes",
) {
  const run = (...args: string[]) => git(repo, [...offline, ...args]);
  const tip = resolveHead(repo, head);
  if (window.after !== undefined)
    requireThat(gitSha.safeParse(window.after).success, "after-requires-full-commit-sha");
  let shallowBoundary: string | undefined;
  if (!window.after && run("rev-parse", "--is-shallow-repository").toString().trim() === "true") {
    const [time, end] = run("rev-list", "--first-parent", "--max-parents=0", "--timestamp", tip, "--")
      .toString()
      .trim()
      .split(" ");
    const boundary = gitSha.parse(end);
    const header = run("cat-file", "commit", boundary).toString().split("\n\n", 1)[0]!;
    if (/^parent /m.test(header)) {
      requireThat(Number(time) < window.from, "shallow-audit-window-fetch-more-history");
      // A landing behind an older boundary can have a newer clock.
      shallowBoundary = boundary;
    }
  }
  // Repository settings under trailer.<alias>.* rename and re-match the keys
  // Git prints, so clones of the same commits could report different factories.
  if (attribution)
    requireThat(
      !/(^|\0)trailer\.[^\0]*\./.test(run("config", "--list", "--name-only", "-z").toString()),
      "unsupported-trailer-config",
    );
  const format = "--format=%H%x00%P%x00%ct%x00%e%x00%an%x00%s";
  const keys = attribution?.markers?.map((key) => "key=" + key).join(",");
  const extra = attribution
    ? "%x00" +
      (attribution.authors.size ? "%ae" : "") +
      "%x00" +
      factoryKeys +
      (attribution.coAuthors.size ? "%x00" + creditKeys : "") +
      (keys ? "%x00%(trailers:" + keys + ",only,keyonly)" : "")
    : "";
  const rows = revisions(
    repo,
    run(
      // Git skips lines that start with the comment character, so a repository's
      // own choice could hide a trailer or accept a block that contains prose.
      ...(attribution ? trailerOptions : []),
      "log",
      "--first-parent",
      // Decode the landings as UTF-8 whatever Git's i18n settings say.
      "--encoding=UTF-8",
      ...(mode === "changes" ? ["--diff-merges=first-parent", "--root", "--raw"] : ["--no-patch"]),
      "--reverse",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      // From a subdirectory, diff.relative drops every path outside it and the prefix of the rest.
      "--no-relative",
      // An ignore rule in .gitmodules or in the configuration hides a moved submodule pointer.
      "--ignore-submodules=none",
      "--no-abbrev",
      "--no-notes",
      "--no-show-signature",
      format + extra,
      "-z",
      ...(window.after ? [window.after + ".." + tip] : [...timeBounds(window.from, window.to), tip]),
      "--",
    ),
    window,
    attribution,
  );
  if (window.after && tip !== window.after)
    requireThat(
      rows[0]?.parent === window.after && rows.at(-1)?.commit === tip,
      "previous-head-not-on-first-parent-chain-check-rewrite-or-fetch-history",
    );
  return { tip, rows, shallowBoundary };
}

// Compare the actual bounding trees. A timestamp filter can select two
// landings with intervening commits outside the window.
export function endpointFiles(repo: string, first: Revision, last: Revision) {
  const fields = git(repo, [
    ...offline,
    "diff-tree",
    "-r",
    "--raw",
    "--no-commit-id",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules=none",
    "--no-abbrev",
    first.parent ?? gitTreeId({}),
    last.commit,
    "--",
  ])
    .toString("utf8")
    .split("\0");
  const { files, next } = deltas(fields, 0);
  requireThat(next === fields.length - 1, "invalid-audit-endpoints");
  return files;
}

export const maxBlob = 16 * 1024 * 1024;
const maxBatch = 24 * 1024 * 1024;
function invalidManifest(text?: string) {
  if (text === undefined) return false;
  try {
    const value: unknown = parseManifest(text);
    return !value || typeof value !== "object" || Array.isArray(value);
  } catch {
    return true;
  }
}
// A type change is never compared as text. Read its regular side only where
// the caller follows the path by identity, so that CRLF alone is no difference.
// Never read link targets or gitlinks.
type Followed = (path: string) => boolean;
function ids(file: FileDelta, followed: Followed) {
  if (file.before === file.after || (file.unsupported && !followed(file.path))) return [];
  return [file.before, file.after].filter((id): id is string => id !== undefined && !nonRegular(id));
}

function sizes(repo: string, rows: Revision[], followed: Followed) {
  // Only a blob that is compared as text has to be present. An identity falls
  // back to the raw object ID when a partial clone lacks the blob.
  const wanted = new Set<string>(),
    required = new Set<string>();
  for (const row of rows) {
    for (const file of row.files) {
      for (const id of ids(file, followed)) {
        wanted.add(id);
        if (!file.unsupported) required.add(id);
      }
    }
  }
  return blobSizes(repo, [...wanted], required);
}

// A missing optional object (for example an unchanged source on a partial
// clone) has no measured size. Never fetch it to complete a flow report.
export function blobSizes(repo: string, all: string[], required: ReadonlySet<string> = new Set()) {
  const result = new Map<string, number>();
  if (!all.length) return result;
  const info = git(repo, [...offline, "cat-file", "--batch-check"], Buffer.from(all.join("\n") + "\n"))
    .toString()
    .trimEnd()
    .split("\n");
  requireThat(info.length === all.length, "incomplete-audit-objects");
  for (const [i, line] of info.entries()) {
    const [id, type, length] = line.split(" ");
    if (id && id === all[i] && type === "missing" && !required.has(id)) continue;
    requireThat(
      id && id === all[i] && type === "blob" && Number.isSafeInteger(Number(length)),
      "missing-audit-blob",
    );
    result.set(id, Number(length));
  }
  return result;
}

// Read only changed blobs and keep the number of child processes independent
// of the number of files. Split at commit boundaries so moves stay together.
export function* landings(repo: string, rows: Revision[], followed: Followed = () => false) {
  const size = sizes(repo, rows, followed);
  let start = 0;
  while (start < rows.length) {
    let end = start,
      bytes = 0;
    const batch = new Set<string>();
    while (end < rows.length && bytes < maxBatch) {
      for (const file of rows[end++]!.files) {
        for (const id of ids(file, followed)) {
          const length = size.get(id);
          if (length !== undefined && length <= maxBlob && !batch.has(id)) {
            batch.add(id);
            bytes += length;
          }
        }
      }
    }
    const blobs = new Map<string, string>();
    const normalized = new Map<string, string>();
    const version = (id?: string) => id && (normalized.get(id) ?? id);
    let chunk: string[] = [],
      total = 0;
    function flush() {
      for (const [id, content] of readBlobs(repo, chunk, true)) {
        const text = content.replaceAll("\r\n", "\n");
        blobs.set(id, text);
        // Reuse raw Git IDs except where the evidence comparison normalizes CRLF.
        if (text !== content) normalized.set(id, gitBlobId(text));
      }
      chunk = [];
      total = 0;
    }
    for (const id of batch) {
      if (total >= maxBatch) flush();
      chunk.push(id);
      total += size.get(id)!;
    }
    flush();
    for (; start < end; start++) {
      const { files, ...identity } = rows[start]!;
      const entries = new Map<string, { before?: string; after?: string }>();
      const skipped: Omission[] = [],
        changes: Change[] = [];
      for (const f of files) {
        const path = f.path;
        const entry = { before: version(f.before), after: version(f.after) };
        if (entry.before === entry.after) continue;
        entries.set(path, entry);
        if (f.unsupported) {
          skipped.push({ path, reason: "not-regular" });
          continue;
        }
        if (ids(f, followed).some((id) => size.get(id)! > maxBlob)) {
          skipped.push({ path, reason: "oversize" });
          continue;
        }
        const before = f.before && blobs.get(f.before),
          after = f.after && blobs.get(f.after);
        if ([before, after].some((text) => text?.startsWith("\u241fbase64:"))) {
          skipped.push({ path, reason: "binary" });
          continue;
        }
        if (/(^|\/)package\.json$/.test(path) && [before, after].some(invalidManifest)) {
          skipped.push({ path, reason: "invalid-manifest" });
          continue;
        }
        changes.push({ path, before, after });
      }
      yield { ...identity, paths: files.length, entries, changes, skipped };
    }
  }
}
