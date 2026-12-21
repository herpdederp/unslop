import { readFileSync } from "node:fs";
import ts from "typescript";
import { digest, sha256 } from "../core.js";
import { seal } from "../review/behavior.js";
import { experiments } from "./experiments.js";
import { forwarding } from "./forward.js";
import { readReceipt, recorder, settings, type Settings } from "./model.js";
import { patterns } from "./patterns.js";
import { plans, select } from "./plans.js";
import { snapshot, program } from "./snapshot.js";
import { functions } from "./syntax.js";

function implementation() {
  const paths = [
    "scan",
    "syntax",
    "snapshot",
    "patterns",
    "forward",
    "domains",
    "slice",
    "execute",
    "plans",
    "experiments",
    "examples",
    "workspace",
    "probes",
    "seeds",
    "modules",
    "guidance",
    "coverage",
    "model",
    "../core",
    "../analysis/syntax",
    "../source",
    "../review/project",
  ];
  return digest(paths.map((name) => [name, sha256(readFileSync(new URL(name + ".js", import.meta.url)))]));
}
export function discover(dir: string, ref: string, options: Omit<Settings, "head">) {
  const dynamic = options.engines.some((e) => e !== "invariant" && e !== "flow");
  const { tree, tests, head, info, index } = snapshot(
    dir,
    ref,
    options.scope,
    options.examples && (dynamic || options.engines.includes("flow")),
    options.crossScope,
  );
  const config = settings.parse({ ...options, head });
  const r = recorder(config);
  const p = program(tree, index);
  info.parseErrors = p.errors;
  const named = functions(p.files, p.checker);
  r.runtime.functions = named.length;
  if (config.engines.includes("invariant") || config.engines.includes("flow")) {
    patterns(p, named, r);
    forwarding(named, p.checker, r);
  }
  if (dynamic) {
    const targets = select(p, named, r, { tree, tests, fixtures: index.fixtures, info: info.examples });
    const work = plans(targets, r);
    experiments(work, r, targets);
  }
  return readReceipt(
    seal({
      kind: "unslop-discovery-v1",
      settings: config,
      environment: {
        node: process.version,
        ts: ts.version,
        arch: process.arch,
        os: process.platform,
        rules: implementation(),
      },
      modelCalls: 0,
      scope: info,
      stats: r.stats,
      runtime: r.runtime,
      findings: r.ranked(),
    }),
  );
}
