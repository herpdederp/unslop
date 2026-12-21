import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { SaxesParser } from "saxes";
import type { Change } from "../analysis/evidence.js";
import { changedRanges } from "../analysis/mutation.js";
import { isSource, isTest } from "../analysis/syntax.js";
import { filePath, gitSha, requireThat } from "../core.js";
import { git } from "../source.js";
import { realPath, workingChanges } from "./worktree.js";

type Lines = Map<number, boolean>;
type Coverage = Map<string, Lines>;
type FileResult = {
  path: string;
  covered: number;
  executable: number;
  uncovered: number[];
  reason?: string;
};
type Format = "lcov" | "cobertura";
export type PatchCoverage = {
  status: "measured" | "partial" | "unknown";
  format?: Format;
  revision?: string;
  reason?: string;
  covered: number;
  executable: number;
  percent: number | null;
  files: FileResult[];
};

// Paths in an untrusted report are labels only. Never open them, follow
// links, or use a basename match to assign hits to another package.
function reportPath(root: string, label: string) {
  const path = label.replaceAll("\\", "/");
  if (!path || path.split("/").includes("..") || (/^[A-Za-z]:/.test(path) && !isAbsolute(path))) return;
  const name = relative(root, resolve(root, path)).split(sep).join("/");
  const parsed = filePath.safeParse(name);
  return parsed.success ? parsed.data : undefined;
}
function add(lines: Lines | undefined, number: string | undefined, hits: string | undefined) {
  requireThat(
    number &&
      /^[1-9]\d*$/.test(number) &&
      Number.isSafeInteger(Number(number)) &&
      hits &&
      /^\d+$/.test(hits) &&
      Number.isSafeInteger(Number(hits)),
    "invalid-coverage-line",
  );
  // Multiple suites can instrument the same source line.
  lines?.set(Number(number), Number(hits) > 0 || !!lines.get(Number(number)));
}
function lcov(text: string, select: (path: string) => Lines | undefined) {
  let open = false;
  let lines: Lines | undefined;
  let records = 0;
  for (const row of text.split(/\r?\n/)) {
    if (row.startsWith("SF:")) {
      requireThat(!open && row.length > 3, "invalid-coverage-record");
      open = true;
      lines = select(row.slice(3));
    } else if (row.startsWith("DA:")) {
      const match = /^DA:(\d+),(\d+)(?:,[^,]+)?$/.exec(row);
      requireThat(open && match, "invalid-coverage-line");
      add(lines, match[1], match[2]);
    } else if (row === "end_of_record") {
      requireThat(open, "invalid-coverage-record");
      records++;
      open = false;
    } else if (
      row &&
      !/^(?:TN|VER|FN|FNDA|FNF|FNH|FNL|FNA|BRDA|BRF|BRH|LF|LH|MCDC|MCDCF|MCDCH):/.test(row)
    ) {
      throw new Error("invalid-coverage-tag");
    }
  }
  requireThat(!open && records, "incomplete-coverage-record");
}

function cobertura(text: string, select: (path: string, sources: string[]) => Lines | undefined) {
  const parser = new SaxesParser();
  const stack: string[] = [];
  const sources: string[] = [];
  let source = "",
    lines: Lines | undefined;
  // Istanbul emits a SYSTEM identifier. Never load it or accept a subset.
  parser.on("doctype", (value) => requireThat(!value.includes("["), "unsupported-doctype"));
  parser.on("opentag", ({ name, attributes }) => {
    requireThat(stack.length < 64 && (stack.length || name === "coverage"), "invalid-coverage-xml");
    if (name === "source") source = "";
    if (name === "class") {
      requireThat(attributes.filename && !stack.includes("class"), "invalid-coverage-class");
      lines = select(attributes.filename, sources);
    }
    // Method line tables duplicate class totals. Only consume the latter.
    if (name === "line" && stack.at(-1) === "lines" && stack.at(-2) === "class")
      add(lines, attributes.number, attributes.hits);
    stack.push(name);
  });
  parser.on("text", (text) => {
    if (stack.at(-1) === "source") source += text;
  });
  parser.on("closetag", ({ name }) => {
    if (name === "source" && source.trim()) {
      requireThat(sources.length < 128 && source.length <= 4096, "unsupported-coverage-sources");
      sources.push(source.trim());
    }
    if (name === "class") lines = undefined;
    stack.pop();
  });
  parser.write(text).close();
}

function readCoverage(roots: string[], text: string, paths: Set<string>) {
  const data: Coverage = new Map();
  function select(name: string, sources: string[] = []) {
    const candidates = new Set<string>();
    const path = name.replaceAll("\\", "/");
    if (path.split("/").includes("..")) return;
    const bases = sources.length && !isAbsolute(path) ? sources : [""];
    for (const base of bases) {
      for (const root of roots) {
        const normalized = reportPath(root, base ? join(base.replaceAll("\\", "/"), path) : path);
        if (normalized) candidates.add(normalized);
      }
    }
    // A relative class name under multiple source roots is ambiguous,
    // even when just one of the candidates happens to be in this diff.
    const [file] = candidates;
    if (candidates.size !== 1 || !file || !paths.has(file)) return;
    const lines = data.get(file) ?? new Map<number, boolean>();
    data.set(file, lines);
    return lines;
  }
  const format: Format = text.startsWith("<") ? "cobertura" : "lcov";
  if (format === "lcov") lcov(text, select);
  else cobertura(text, select);
  return { format, data };
}

function intersect(root: string, base: string, change: Change, lines?: Lines): FileResult {
  const { path, after, before } = change;
  const empty = { path, covered: 0, executable: 0, uncovered: [] };
  if (!after || !lines?.size) return { ...empty, reason: "No line records for this file." };
  const count = after.split("\n").length - Number(after.endsWith("\n"));
  const sorted = [...lines.keys()].sort((a, b) => a - b);
  if (sorted.at(-1)! > count) return { ...empty, reason: "Line numbers exceed the current file length." };
  const ranges =
    before === undefined
      ? [{ first: 1, last: count }]
      : changedRanges(
          path,
          git(root, [
            "--no-lazy-fetch",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            "--inter-hunk-context=0",
            base,
            "--",
            path,
          ]).toString(),
        );
  const uncovered: number[] = [];
  let index = 0,
    covered = 0;
  for (const n of sorted) {
    while (index < ranges.length && ranges[index]!.last < n) index++;
    if (index === ranges.length) break;
    if (ranges[index]!.first > n) continue;
    if (lines.get(n)) covered++;
    else uncovered.push(n);
  }
  if (!covered && !uncovered.length)
    return { ...empty, reason: "No instrumented lines in the added ranges." };
  return { path, covered, executable: covered + uncovered.length, uncovered };
}

export function patchCoverage(
  root: string,
  base: string,
  changes: Change[],
  file: string,
  revision?: string,
  repo = root,
): PatchCoverage {
  function unknown(reason: string): PatchCoverage {
    return { status: "unknown", reason, covered: 0, executable: 0, percent: null, files: [] };
  }
  const sources = changes.filter(
    (c) => c.after !== undefined && isSource(c.path) && !isTest(c.path) && !/\.d\.[cm]?ts$/i.test(c.path),
  );
  if (!sources.length) return unknown("No changed source files to measure.");
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return unknown("Coverage report missing or not a regular file.");
    if (stat.size > 64 * 1024 * 1024) return unknown("Coverage report exceeds 64 MiB.");
    if (revision !== undefined) {
      if (
        !gitSha.safeParse(revision).success ||
        git(root, ["--no-lazy-fetch", "rev-parse", "--verify", "HEAD"]).toString().trim() !== revision ||
        workingChanges(root, revision).changes.some((c) => isSource(c.path))
      )
        return unknown("Coverage revision does not match the current source checkout.");
    }
    if (
      changes.some(
        (c) =>
          c.after !== undefined && isSource(c.path) && lstatSync(join(root, c.path)).mtimeMs > stat.mtimeMs,
      )
    )
      return unknown("Coverage report predates a changed source or test file.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)).trim();
    // A Windows caller can use an 8.3 spelling for --repo and SF: while
    // Git returns the long spelling. Verify only the caller-supplied root.
    const roots = [root],
      given = resolve(repo);
    if (given !== root && realPath(given) === root) roots.push(given);
    const { data, format } = readCoverage(roots, text, new Set(sources.map((c) => c.path)));
    const files = sources.map((c) => intersect(root, base, c, data.get(c.path)));
    const covered = files.reduce((sum, f) => sum + f.covered, 0);
    const executable = files.reduce((sum, f) => sum + f.executable, 0);
    const status = !executable ? "unknown" : files.some((f) => f.reason) ? "partial" : "measured";
    return {
      status,
      format,
      revision,
      files,
      covered,
      executable,
      percent: status === "measured" ? Math.round((10000 * covered) / executable) / 100 : null,
    };
  } catch {
    return unknown("Could not validate the coverage report or match it to the working tree.");
  }
}

export function explainCoverage(result: PatchCoverage) {
  const summary =
    result.reason ??
    result.covered +
      "/" +
      result.executable +
      " instrumented changed lines covered" +
      (result.percent === null ? "" : " (" + result.percent + "%)");
  return [
    "[coverage] " + result.status + " — " + summary,
    ...result.files.flatMap((f) => {
      if (f.reason) return [f.path + " — " + f.reason];
      if (!f.uncovered.length) return [];
      return [
        f.path +
          " — uncovered lines " +
          f.uncovered.slice(0, 30).join(", ") +
          (f.uncovered.length > 30 ? " …" : ""),
      ];
    }),
  ].join("\n");
}
