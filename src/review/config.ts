import ts from "typescript";
import { parse } from "yaml";
import { canonical } from "../core.js";
import { syntaxKey, visit } from "../analysis/syntax.js";
import type { SourceContext } from "./context.js";

function includes(file: ts.SourceFile) {
  const candidates: ts.ArrayLiteralExpression[] = [];
  visit(file, (n) => {
    if (
      ts.isPropertyAssignment(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === "include" &&
      ts.isArrayLiteralExpression(n.initializer) &&
      ts.isPropertyAssignment(n.parent.parent) &&
      n.parent.parent.name.getText(file) === "test"
    )
      candidates.push(n.initializer);
  });
  const array = candidates[0];
  if (
    !array ||
    candidates.length !== 1 ||
    !array.elements.every((item) => ts.isStringLiteralLike(item) && !item.text.startsWith("!"))
  )
    return;
  return { rest: syntaxKey(file, array), paths: array.elements.map((item) => syntaxKey(item)) };
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeStep(step: unknown, manifest?: string) {
  if (!object(step) || typeof step.run !== "string") return step;
  let command = step.run;
  const script = /^npm run ([A-Za-z\d._:-]+)$/.exec(command)?.[1];
  if (script && manifest) {
    const pkg: unknown = JSON.parse(manifest);
    if (
      object(pkg) &&
      object(pkg.scripts) &&
      !Object.hasOwn(pkg.scripts, "pre" + script) &&
      !Object.hasOwn(pkg.scripts, "post" + script)
    ) {
      const expanded = pkg.scripts[script];
      if (typeof expanded === "string") command = expanded;
    }
  }
  const local =
    /^(?:npx |node (?:--max-old-space-size=\d+ )?node_modules\/typescript\/bin\/)?tsc --noEmit$/.test(
      command,
    );
  return local ? { ...step, run: "tsc --noEmit" } : step;
}

function workflow(text: string, manifest?: string) {
  const config: unknown = parse(text, { maxAliasCount: 0 });
  if (!object(config) || !object(config.jobs)) return;
  const jobs = Object.entries(config.jobs).map(([name, job]) => {
    if (!object(job) || !Array.isArray(job.steps)) return [name, job];
    return [name, { ...job, steps: job.steps.map((step) => normalizeStep(step, manifest)) }];
  });
  return { ...config, jobs: Object.fromEntries(jobs) as Record<string, unknown> };
}

export function settingsChange(
  context: SourceContext,
  parent: string | null,
  commit: string,
  path: string,
) {
  const before = context.text(parent, path),
    after = context.text(commit, path);
  const ci = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);
  const testConfig = /(?:^|\/)(?:vitest|vite|jest|rstest|playwright)\.config\.[cm]?[jt]s$/.test(path);
  if (!ci && !testConfig) return;
  const removed = {
    category: "check-removed",
    priority: 94,
    why: "A workflow, test configuration or check was removed or made optional. Verify equivalent enforcement.",
  };
  if (before && context.missing(commit, path)) return removed;
  if (!after || after.length > 500_000) return;
  if (!before) {
    if (ci && context.missing(parent, path))
      return {
        category: "workflow-added",
        priority: 56,
        why: "A workflow was added. Review its triggers, permissions and commands.",
      };
    return;
  }
  if (testConfig) {
    const a = context.file(parent, path),
      b = context.file(commit, path);
    const old = a && includes(a),
      next = b && includes(b);
    if (old && next && old.rest === next.rest && old.paths.length) {
      if (old.paths.some((entry) => !next.paths.includes(entry))) return removed;
      if (next.paths.length > old.paths.length)
        return {
          category: "added-discovery",
          priority: 33,
          why: "Existing test includes remain and more patterns were added. Verify which files now run.",
        };
    }
    return;
  }
  try {
    const a = workflow(before, context.text(parent, "package.json")),
      b = workflow(after, context.text(commit, "package.json"));
    if (!a || !b) return;
    for (const [name, prior] of Object.entries(a.jobs)) {
      const next = b.jobs[name];
      if (!Object.hasOwn(b.jobs, name)) return removed;
      if (!object(prior) || !object(next)) continue;
      if (next["continue-on-error"] === true && prior["continue-on-error"] !== true) return removed;
      if (!Array.isArray(prior.steps)) continue;
      if (!Array.isArray(next.steps) || prior.steps.length > next.steps.length) return removed;
      for (const [i, step] of prior.steps.entries()) {
        const now = next.steps[i];
        if (
          object(step) &&
          object(now) &&
          now["continue-on-error"] === true &&
          step["continue-on-error"] !== true
        )
          return removed;
      }
    }
    if (canonical(a) === canonical(b))
      return {
        category: "workflow-equivalent",
        priority: 36,
        why: "Parsed settings and recognized typecheck commands match after expansion. Verify the tool path and resource limits.",
      };
  } catch {
    // Unsupported YAML or package metadata leaves the original priority intact.
  }
  return;
}
