import { gitSha } from "../core.js";
import { git } from "../source.js";
import { resolveHead } from "../audit/history.js";

export type Patch = {
  path: string;
  added: number;
  removed: number;
  diff: string;
  binary?: true;
  nonRegular?: true;
};

const offline = ["--no-lazy-fetch", "-c", "core.fsmonitor=false"];
const options = [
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
  "-p",
  "-U0",
];

// Use the NUL-delimited numstat path, including tabs and embedded newlines.
// A header such as "diff --git a/foo bar b/foo bar" is ambiguous on its own.
function changes(fields: string[], start: number, commit: string, strict: boolean, next?: string) {
  let at = start;
  const files: Patch[] = [];
  while (fields[at]) {
    const m = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(fields[at++]!);
    if (!m || m[3]!.includes("\uFFFD") || (m[1] === "-") !== (m[2] === "-"))
      throw new Error("Invalid numstat " + commit);
    if (m[1] === "-") {
      if (strict) throw new Error("Binary numstat " + commit);
      files.push({ path: m[3]!, added: 0, removed: 0, diff: "", binary: true });
    } else files.push({ path: m[3]!, added: Number(m[1]), removed: Number(m[2]), diff: "" });
  }
  if (fields[at++] !== "" || (strict && !files.length)) throw new Error("Missing changes " + commit);
  if (files.length) {
    // A NUL beyond Git's initial binary probe may still appear in a text
    // patch. The following commit ID (or the end of the batch) delimits it.
    const end = next === undefined ? fields.length : fields.indexOf(next, at);
    if (end <= at) throw new Error("Incomplete diff " + commit);
    const diffs = fields
      .slice(at, end)
      .join("\0")
      .split(/(?<![^\n])diff --git /);
    at = end;
    if (!diffs || diffs[0] !== "") throw new Error("Incomplete diff " + commit);
    let j = 1;
    for (const file of files) {
      const current = diffs[j++];
      if (!current) throw new Error("Incomplete diff " + commit);
      file.diff = current;
      if (current.includes("\0")) {
        if (strict) throw new Error("Binary patch " + commit);
        file.binary = true;
      }
      // Git emits a delete followed by a creation for a path that changes
      // object type, but a single numstat row. Do not misalign later paths.
      const before = /^([^\n]+)\ndeleted file mode (\d{6})\n/.exec(current);
      if (before && diffs[j]?.startsWith(before[1] + "\nnew file mode ")) {
        file.nonRegular = true;
        j++;
      } else if (
        /^[^\n]+\n(?:(?:new|deleted) file mode |index [0-9a-f]+\.\.[0-9a-f]+ )(?:120000|160000)\n/.test(
          current,
        )
      ) {
        file.nonRegular = true;
      }
      if (strict && file.nonRegular) throw new Error("Non-regular path " + commit);
    }
    if (j !== diffs.length) throw new Error("Incomplete diff " + commit);
  }
  return { files, at };
}

// The repair pass also traverses unselected commits. Some include millions
// of lines of generated assets. Limit Git to a superset of production()
// and retain empty commits so every SHA in the chain is still verified.
const tracePaths = [
  ...["", "m", "c"].flatMap((prefix) =>
    ["js", "jsx", "ts", "tsx"].map((ext) => ":(icase)*." + prefix + ext),
  ),
  ...[
    "test",
    "tests",
    "__tests__",
    "spec",
    "specs",
    "fixtures",
    "__fixtures__",
    "vendor",
    "dist",
    "generated",
    "examples",
  ].map((folder) => ":(icase,glob,exclude)**/" + folder + "/**"),
];

// Study cohorts require complete textual diffs. In a live queue retain
// empty changes and account for binary files explicitly on each result.
export function* patches(repo: string, commits: string[], mode: "study" | "queue" | "trace" = "study") {
  for (let i = 0; i < commits.length; i += 64) {
    const batch = commits.slice(i, i + 64).map((s) => gitSha.parse(s));
    const fields = git(
      repo,
      [
        ...offline,
        "log",
        "--no-walk=unsorted",
        "--stdin",
        "--format=%x00%H",
        "--no-notes",
        "--no-show-signature",
        "--root",
        "--diff-merges=first-parent",
        ...options,
        ...(mode === "trace" ? ["--full-history", "--sparse"] : []),
        "--",
        ...(mode === "trace" ? tracePaths : []),
      ],
      Buffer.from(batch.join("\n") + "\n"),
    )
      .toString()
      .split("\0");
    let at = 1;
    if (fields[0] !== "") throw new Error("Invalid patch preamble");
    for (const [index, commit] of batch.entries()) {
      if (fields[at++] !== commit) throw new Error("Missing or reordered patch " + commit);
      const result = changes(fields, at, commit, mode === "study", batch[index + 1]);
      at = result.at;
      yield { commit, files: result.files };
    }
    if (at !== fields.length) throw new Error("Unexpected trailing patch data");
  }
}

// An explicit pair of endpoints represents one complete PR. Never consult
// untracked files, staging state or the default branch of a remote.
export function endpoints(repo: string, base: string, head: string) {
  const from = resolveHead(repo, base),
    commit = resolveHead(repo, head);
  const fields = git(repo, [...offline, "diff", ...options, from, commit, "--"])
    .toString()
    .split("\0");
  const result = changes(fields, 0, commit, false);
  if (result.at !== fields.length) throw new Error("Unexpected trailing patch data");
  return { commit, base: from, files: result.files };
}
