import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { digest, filePath, gitSha, LineError, requireThat, type Tree } from "../core.js";
import { git, materialize, temporary } from "../source.js";
import { knipConfig } from "../trim/knip.js";
import { knipReport } from "../trim/inventory.js";
import { productionSource } from "../analysis/syntax.js";
import { probeStatus, readGaps } from "../review/gaps.js";
import { failureText } from "../review/runner.js";
import type { Project } from "../review/project.js";
import type { Issue } from "./findings.js";

// Explicit opt-in only. Knip plugins can load code. The default scan and
// saved JSON readers never invoke a target's packages, scripts or plugins.
export function runKnip(batches: Iterable<Tree>, entries: string[]): unknown {
  let cli: string;
  try {
    cli = fileURLToPath(new URL("../bin/knip.js", import.meta.resolve("knip")));
  } catch {
    throw new LineError("knip-not-installed");
  }
  const dir = temporary("check-knip");
  try {
    for (const batch of batches) materialize(dir.path, batch);
    const config = "line-knip.json";
    writeFileSync(
      join(dir.path, config),
      JSON.stringify(knipConfig(entries.length ? entries : undefined)),
      { flag: "wx" },
    );
    const result = spawnSync(
      process.execPath,
      [cli, "--config", config, "--reporter", "json", "--no-exit-code"],
      {
        cwd: dir.path,
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 120000,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          HOME: dir.path,
          TEMP: dir.path,
          TMP: dir.path,
          CI: "true",
          NO_COLOR: "1",
          DO_NOT_TRACK: "1",
          npm_config_offline: "true",
        },
      },
    );
    requireThat(result.status === 0 && !result.error, "knip-failed");
    return JSON.parse(result.stdout);
  } finally {
    dir.close();
  }
}

function location(input: string) {
  return filePath.parse(input.replaceAll("\\", "/").replace(/^\.\//, ""));
}

// External diagnostics are advisory. Their verdicts cannot override the
// built-in comparison or authorize a merge.
export function knipIssues(report: unknown): Issue[] {
  const result: Issue[] = [];
  for (const issue of knipReport.parse(report).issues) {
    const path = location(issue.file);
    for (const file of issue.files) {
      const p = location(file.name);
      result.push({
        kind: "unused-file",
        path: p,
        output: p,
        uncertain: true,
        reason: "Knip found an unused file.",
      });
    }
    for (const item of [...issue.exports, ...issue.types])
      result.push({
        kind: "unused-export",
        path,
        line: item.line || undefined,
        output: item.name,
        uncertain: true,
        reason: "Knip found an export with no consumer.",
      });
    for (const item of [...issue.dependencies, ...issue.devDependencies, ...issue.optionalPeerDependencies])
      result.push({
        kind: "unused-dependency",
        path,
        line: item.line || undefined,
        output: item.name,
        uncertain: true,
        reason: "Knip found a package with no consumer.",
      });
    for (const item of issue.unlisted)
      result.push({
        kind: "undeclared-import",
        path,
        line: item.line || undefined,
        output: item.name,
        uncertain: true,
        reason: "Knip reported an import without a dependency declaration.",
      });
  }
  return result;
}

const site = z.object({ path: z.string(), line: z.int().positive().optional() });
const introduced = site.extend({ introduced: z.boolean() });
const unusedExports = z.array(introduced.extend({ export_name: z.string() }));
const unusedDependencies = z.array(introduced.extend({ package_name: z.string() }));
const fallow = z.object({
  kind: z.literal("audit"),
  command: z.literal("audit"),
  version: z.string(),
  base_ref: z.string().min(1),
  head_sha: z.string().regex(/^[a-f0-9]{7,40}$/),
  attribution: z.object({ gate: z.literal("new-only") }),
  dead_code: z.object({
    unused_files: z.array(introduced),
    unused_exports: unusedExports,
    unused_types: unusedExports.default([]),
    unused_dependencies: unusedDependencies,
    unused_dev_dependencies: unusedDependencies.default([]),
    unused_optional_dependencies: unusedDependencies.default([]),
    unlisted_dependencies: z.array(
      z.object({ introduced: z.boolean(), package_name: z.string(), imported_from: z.array(site) }),
    ),
    workspace_diagnostics: z.array(z.object({ degrades_analysis: z.boolean().optional() })).default([]),
  }),
});

function commit(repo: string, ref: string) {
  requireThat(!/^[-]|\0|[\r\n]/.test(ref), "invalid-fallow-revision");
  return gitSha.parse(
    git(repo, ["--no-lazy-fetch", "rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])
      .toString()
      .trim(),
  );
}

export function fallowIssues(report: unknown, p: Project, warnings: string[]) {
  const data = fallow.parse(report);
  const head = p.head.version.startsWith("worktree-") ? commit(p.repo, "HEAD") : p.head.version;
  requireThat(
    commit(p.repo, data.base_ref) === p.base.version && commit(p.repo, data.head_sha) === head,
    "unrelated-fallow-revisions",
  );
  if (p.head.version.startsWith("worktree-"))
    warnings.push(
      "Fallow records the commit, not uncommitted file contents. Verify the working copy is current.",
    );
  const findings = data.dead_code;
  if (findings.workspace_diagnostics.some((d) => d.degrades_analysis))
    warnings.push("Fallow reported reduced analysis coverage. Review the original audit.");
  const issues: Issue[] = [];
  function add(kind: Issue["kind"], at: z.infer<typeof site>, name?: string) {
    const path = location(at.path);
    issues.push({
      kind,
      path,
      line: at.line,
      output: name ?? path,
      uncertain: true,
      reason: "Fallow marked this finding as introduced relative to the base.",
    });
  }
  for (const f of findings.unused_files) if (f.introduced) add("unused-file", f);
  for (const f of [...findings.unused_exports, ...findings.unused_types])
    if (f.introduced) add("unused-export", f, f.export_name);
  for (const f of [
    ...findings.unused_dependencies,
    ...findings.unused_dev_dependencies,
    ...findings.unused_optional_dependencies,
  ])
    if (f.introduced) add("unused-dependency", f, f.package_name);
  for (const f of findings.unlisted_dependencies)
    if (f.introduced) for (const from of f.imported_from) add("undeclared-import", from, f.package_name);
  return issues;
}

const aislop = z.object({
  schemaVersion: z.literal("1"),
  scoreable: z.literal(true),
  engines: z.object({ "ai-slop": z.object({ skipped: z.literal(false) }) }),
  diagnostics: z.array(
    z.object({
      filePath: z.string(),
      rule: z.string(),
      message: z.string(),
      line: z.int().nonnegative(),
      changeContext: z.string(),
    }),
  ),
});

// A changed-file scan can include old findings elsewhere in the file. Use
// changed-line suggestions only, and leave all enforcement to other checks.
export function styleIssues(
  raw: unknown,
  base: Tree,
  head: Tree,
  read?: { before: (path: string) => string; after: (path: string) => string },
) {
  const issues: Issue[] = [];
  const before = new Set(Object.values(base));
  const cached = new Map<string, { current: string[]; prior: Set<string> }>();
  const seen = new Set<string>();
  for (const d of aislop.parse(raw).diagnostics) {
    if (d.changeContext !== "changed-line") continue;
    const kind =
      d.rule === "ai-slop/thin-wrapper"
        ? "thin-wrapper"
        : ["ai-slop/trivial-comment", "ai-slop/narrative-comment"].includes(d.rule)
          ? "narrative-comment"
          : undefined;
    if (!kind) continue;
    const path = location(d.filePath);
    const key = head[path];
    requireThat(typeof key === "string" && key !== base[path], "unrelated-scanner-path");
    if (!productionSource(path) || before.has(key)) continue;
    const lines = cached.get(path) ?? {
      current: (read ? read.after(path) : key).split("\n"),
      prior: new Set(
        (read && Object.hasOwn(base, path) ? read.before(path) : (base[path] ?? ""))
          .split("\n")
          .map((s) => s.trim()),
      ),
    };
    cached.set(path, lines);
    const output = lines.current[d.line - 1]?.trim();
    requireThat(output, "invalid-aislop-location");
    const id = digest([path, d.line, kind]);
    if (lines.prior.has(output) || seen.has(id)) continue;
    seen.add(id);
    issues.push({
      kind,
      path,
      line: d.line,
      output: output.slice(0, 160),
      uncertain: true,
      reason: "aislop flagged this changed line. " + d.message,
    });
  }
  return issues;
}

export function requirementIssues(report: unknown, p: Project) {
  const data = readGaps(report);
  requireThat(data.base === p.base.version && data.head === p.head.version, "unrelated-gap-revisions");
  const test = Object.keys(data.generated)[0];
  requireThat(
    test &&
      [data.baseRun, data.headRun].every((run) => {
        const status = probeStatus(run, data.probes, test);
        return status === "passed" || status === "assertion";
      }),
    "incomplete-requirement-check",
  );
  const issues: Issue[] = [];
  const contract = digest(data.generated);
  const probes = new Map(data.probes.map((probe) => [probe.id, probe]));
  for (const check of data.checks) {
    if (check.result !== "introduced") continue;
    const probe = probes.get(check.id);
    requireThat(probe, "invalid-gap-results");
    issues.push({
      kind: "requirement-failed",
      output: check.id,
      path: probe.subject.path,
      anchor: digest([contract, probe]),
      reason:
        "The independent example passed on the base and failed on the candidate. " +
        probe.requirement +
        (check.after ? " " + failureText(check.after) : ""),
    });
  }
  return issues;
}
