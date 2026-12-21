import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { digest, type Tree } from "../src/core.js";
import { git, temporary } from "../src/source.js";
import type { Graph } from "../src/review/project.js";
import type { Observation, Runner } from "../src/review/runner.js";

export const policy = "export function eligible(age:number) { return age >= 18 }\n";
export const suite =
  'import { it, expect } from "vitest"\nimport {eligible} from "@/policy"\nit("adult", () => expect(eligible(18)).toBe(true))\n';
export const weaker = suite.replace("(18)", "(20)");
export const code = "src/policy.ts",
  spec = "src/policy.test.ts";
export function fixture(t: TestContext, initial: Tree = { [code]: policy, [spec]: suite }) {
  const tmp = temporary("review-fixture");
  const repo = tmp.path;
  t.after(() => tmp.close());
  const write = (path: string, text: string) => {
    const target = join(repo, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  git(repo, ["init", "--quiet"]);
  function commit(subject = "edit") {
    git(repo, ["add", "--all"]);
    git(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      subject,
    ]);
    return git(repo, ["rev-parse", "HEAD"]).toString().trim();
  }
  for (const [path, text] of Object.entries(initial)) write(path, text);
  const base = commit("start");
  return { repo, base, write, commit };
}

export function green(g: Graph): Observation {
  return { status: "passed", count: g.tests.length, tests: digest(g.tests), failures: [] };
}
export function red(g: Graph): Observation {
  return {
    ...green(g),
    status: "assertion",
    failures: [
      {
        path: g.tests[0]!,
        line: 3,
        column: 1,
        name: "adult",
        message: "AssertionError: expected false to be true",
        assertion: "expect(eligible(18)).toBe(true)",
      },
    ],
  };
}
export const threshold: Runner = (g) =>
  g.files[code]?.includes("> 18") && g.tests.some((p) => g.files[p]?.includes("eligible(18)"))
    ? red(g)
    : green(g);
export const execution = (run: Runner = threshold) => ({
  run,
  timeout: 10000,
  identity: {
    vitest: "4",
    entry: digest("runner"),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    locks: {},
  },
});
export const serialized = (input: unknown): unknown => JSON.parse(JSON.stringify(input));
