import { gitSha, LineError, requireThat } from "../core.js";
import { git } from "../source.js";

export type Patch = {
  path: string;
  added: number;
  removed: number;
  diff: string;
  // Binary files, links and submodules have no readable text.
  unreadable?: true;
};
export type Landing = { commit: string; subject: string; message: string; files: Patch[] };

const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
const selected = ["log", "--no-walk=unsorted", "--stdin", "--no-notes", "--no-show-signature"];

// Take each path from the NUL-delimited counts. A header such as
// "diff --git a/foo bar b/foo bar" is ambiguous on its own.
function filesOf(fields: string[], start: number, patch: boolean, next?: string) {
  const files: Patch[] = [];
  let at = start;
  while (fields[at]) {
    const row = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(fields[at++]!);
    requireThat(
      row && !row[3]!.includes("\uFFFD") && (row[1] === "-") === (row[2] === "-"),
      "invalid-risk-diff",
    );
    const binary = row[1] === "-";
    files.push({
      path: row[3]!,
      added: binary ? 0 : Number(row[1]),
      removed: binary ? 0 : Number(row[2]),
      diff: "",
      ...(binary && { unreadable: true }),
    });
  }
  requireThat(fields[at++] === "", "invalid-risk-diff");
  if (!files.length || !patch) return { files, at };
  // Text can contain a NUL beyond the part Git checks for binary data. The
  // next commit ID, or the end of the batch, closes the patch.
  const end = next === undefined ? fields.length : fields.indexOf(next, at);
  requireThat(end > at, "invalid-risk-diff");
  const diffs = fields
    .slice(at, end)
    .join("\0")
    .split(/(?<![^\n])diff --git /);
  requireThat(diffs[0] === "", "invalid-risk-diff");
  let j = 1;
  for (const file of files) {
    const diff = diffs[j++];
    requireThat(diff, "invalid-risk-diff");
    file.diff = diff;
    // A path that changes its type is one count but two patches.
    const deleted = /^([^\n]+)\ndeleted file mode \d{6}\n/.exec(diff);
    const replaced = deleted && diffs[j]?.startsWith(deleted[1] + "\nnew file mode ");
    if (replaced) j++;
    if (
      replaced ||
      diff.includes("\0") ||
      /^[^\n]+\n(?:(?:new|deleted) file mode |index [0-9a-f]+\.\.[0-9a-f]+ )(?:120000|160000)\n/.test(diff)
    )
      file.unreadable = true;
  }
  requireThat(j === diffs.length, "invalid-risk-diff");
  return { files, at: end };
}

export function read(repo: string, commits: string[], patch = true): Landing[] {
  const input = Buffer.from(commits.map((sha) => gitSha.parse(sha)).join("\n") + "\n");
  const run = (...args: string[]) =>
    git(repo, [...offline, ...selected, ...args, "--"], input)
      .toString()
      .split("\0");
  const text = run("--no-patch", "--encoding=UTF-8", "--format=%H%x00%s%x00%B", "-z");
  requireThat(text.pop() === "" && text.length === commits.length * 3, "invalid-risk-history");
  const diffs = run(
    "--format=%x00%H",
    "--root",
    "--diff-merges=first-parent",
    "--no-renames",
    "--ignore-submodules=none",
    "--submodule=short",
    "--no-relative",
    "--no-textconv",
    "--no-ext-diff",
    "--no-color",
    "--diff-algorithm=myers",
    "--inter-hunk-context=0",
    "--numstat",
    "-z",
    ...(patch ? ["-p", "-U0"] : []),
  );
  requireThat(diffs[0] === "", "invalid-risk-diff");
  let at = 1;
  const landings = commits.map((commit, i) => {
    requireThat(text[i * 3] === commit && diffs[at] === commit, "invalid-risk-history");
    const result = filesOf(diffs, at + 1, patch, commits[i + 1]);
    at = result.at;
    return { commit, subject: text[i * 3 + 1]!, message: text[i * 3 + 2]!, files: result.files };
  });
  requireThat(at === diffs.length, "invalid-risk-diff");
  return landings;
}

// Generated code can make 64 changes, or even one, larger than what Git may
// return at once. Split the batch, and judge a single change that is still too
// large by its paths and line counts.
export function* landings(repo: string, commits: string[], load = read): Generator<Landing> {
  for (let start = 0; start < commits.length; start += 64) {
    const batch = commits.slice(start, start + 64);
    const middle = Math.ceil(batch.length / 2);
    let result;
    try {
      result = load(repo, batch);
    } catch (error) {
      if (!(error instanceof LineError) || error.code !== "git-log-failed") throw error;
      if (batch.length === 1) result = load(repo, batch, false);
    }
    if (result) yield* result;
    else {
      yield* landings(repo, batch.slice(0, middle), load);
      yield* landings(repo, batch.slice(middle), load);
    }
  }
}
