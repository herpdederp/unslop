import { z } from "zod";
import { gitSha, parseManifest, requireThat } from "../core.js";
import { git, gitBlobId, gitTreeId, readBlobs } from "../source.js";
import type { Change } from "../analysis/evidence.js";
import { attribute, type Attribution, type AttributionMap } from "./attribution.js";

export type Window = { from: number; to: number };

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
type Revision = {
  commit: string;
  parent: string | null;
  committedAt: string;
  author: string;
  subject: string;
  factory?: Attribution;
  files: FileDelta[];
};
export type Omission = { path: string; reason: "not-regular" | "oversize" | "binary" | "invalid-manifest" };
export const iso = (timestamp: number) => new Date(timestamp * 1000).toISOString();
const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];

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
  const encoded = new Map<string, number>();
  let i = 0;
  while (i < fields.length - 1) {
    const commit = gitSha.parse(fields[i++]);
    const parents = fields[i++]!.split(" ");
    const parent = parents[0] ? gitSha.parse(parents[0]) : null;
    const time = fields[i++]!,
      encoding = fields[i++]!;
    // Git chose this landing by the time in its commit object. It fills these
    // fields after converting the whole commit, header lines included, from
    // the encoding the commit declares. One that is not a superset of ASCII
    // leaves no committer line, and a crafted one can decode to another.
    requireThat(
      /^\d+$/.test(time) && Number(time) >= window.from && Number(time) <= window.to,
      encoding ? "unsupported-commit-encoding" : "invalid-audit-commit-time",
    );
    if (encoding) encoded.set(commit, Number(time));
    const committedAt = iso(Number(time));
    const author = fields[i++]!,
      subject = fields[i++]!;
    const factory = attribution && attribute(attribution, commit, fields[i++]!, fields[i++]!);
    // Git returns only the requested keys. A publication ID or other trailer
    // value is neither an identity nor something to copy into a report.
    if (factory && attribution?.markers?.length) {
      const present = new Set(fields[i++]!.toLowerCase().split("\n"));
      factory.markers = attribution.markers.filter((key) => present.has(key.toLowerCase()));
    }
    const { files, next } = deltas(fields, i);
    i = next;
    rows.push({ commit, parent, committedAt, author, subject, files, ...(factory && { factory }) });
  }
  // A decoded time can be wrong and still fall inside the window. Ask Git
  // for the original object times in one batch, only for declared encodings.
  if (encoded.size) {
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
  return rows;
}

export function history(
  repo: string,
  head: string,
  window: Window,
  attribution?: AttributionMap,
  mode: "changes" | "attribution" = "changes",
) {
  requireThat(head && !head.startsWith("-") && !/[\0\r\n]/.test(head), "invalid-audit-head");
  const run = (...args: string[]) => git(repo, [...offline, ...args]);
  const tip = gitSha.parse(
    run("rev-parse", "--verify", "--end-of-options", head + "^{commit}")
      .toString()
      .trim(),
  );
  let shallowBoundary: string | undefined;
  if (run("rev-parse", "--is-shallow-repository").toString().trim() === "true") {
    // rev-list prints the committer time that the window filter compares. It
    // reads the commit object itself, so a declared encoding, a signature or a
    // log setting can neither change the answer nor start a verifier.
    const [time, end] = run("rev-list", "--first-parent", "--max-parents=0", "--timestamp", tip, "--")
      .toString()
      .trim()
      .split(" ");
    const boundary = gitSha.parse(end);
    const header = run("cat-file", "commit", boundary).toString().split("\n\n", 1)[0]!;
    // A root ends the history. A commit whose parents are missing ends only this clone of it.
    if (/^parent /m.test(header)) {
      // An unreadable time compares false and counts as inside the window.
      requireThat(Number(time) < window.from, "shallow-audit-window-fetch-more-history");
      // Committer times can run backwards, so a landing behind an older
      // boundary can still belong to the window. Report where sight ends.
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
      "%x00%(trailers:key=Factory,key=Factory-Version,only,unfold)" +
      (keys ? "%x00%(trailers:" + keys + ",only,keyonly)" : "")
    : "";
  const rows = revisions(
    repo,
    run(
      // Git skips lines that start with the comment character, so a repository's
      // own choice could hide a trailer or accept a block that contains prose.
      ...(attribution ? ["-c", "trailer.separators=:", "-c", "core.commentChar=#"] : []),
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
      // An offset makes each bound a raw timestamp. Git's approximate parser
      // misreads a bare @N below 100000000 and from the year 2100 on.
      "--since-as-filter=@" + window.from + " +0000",
      "--until=@" + window.to + " +0000",
      tip,
      "--",
    ),
    window,
    attribution,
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

const maxBlob = 16 * 1024 * 1024;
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
  const all = [...wanted];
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
