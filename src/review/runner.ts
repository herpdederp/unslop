import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { digest, distinct, filePath, hash, requireThat, sha256 } from "../core.js";
import { materialize } from "../source.js";
import { parseSource, testName, visit } from "../analysis/syntax.js";
import { snapshotMismatch, snapshotAt } from "../analysis/snapshots.js";
import type { Graph } from "./project.js";

const details = z.strictObject({
  expected: z.string().max(800).optional(),
  actual: z.string().max(800).optional(),
  diff: z.string().max(2000).optional(),
});
const receipts = z.strictObject({
  errors: z.int().nonnegative(),
  reason: z.enum(["passed", "failed", "interrupted"]),
  cases: z.array(z.tuple([hash, details])),
  assertions: z.array(hash),
});
// The JSON reporter only exposes the stack, often with both objects elided.
// A second Vitest reporter captures the bounded diff under the same stack ID,
// and which of the failures Vitest itself calls an AssertionError.
const reporter = String.raw`
import {writeFileSync} from "node:fs"
import {createHash} from "node:crypto"
import {stripVTControlCharacters} from "node:util"
const short=(value,size)=>typeof value==="string"?stripVTControlCharacters(value).slice(0,size):undefined
export default class {
  cases=[]
  assertions=[]
  onTestCaseResult(test) {
    const e=test.result().errors?.[0]
    if(!e?.stack)return
    const key=createHash("sha256").update(e.stack).digest("hex")
    const diff=short(e.diff,100000)?.split("\n").filter(line=>/^[+-]/.test(line)).join("\n").slice(0,2000)
    this.cases.push([key,{expected:short(e.expected,800),actual:short(e.actual,800),diff}])
    if(e.name==="AssertionError")this.assertions.push(key)
  }
  onTestRunEnd(_modules,errors,reason) {
    writeFileSync(".unslop-witness.json",JSON.stringify({errors:errors.length,reason,cases:this.cases,assertions:this.assertions}),{flag:"wx"})
  }
}
`;

const failure = details.extend({
  path: filePath,
  name: z.string(),
  line: z.int().positive(),
  column: z.int().positive(),
  message: z.string(),
  assertion: z.string(),
});
export const observation = z
  .strictObject({
    status: z.enum(["passed", "assertion", "unknown", "empty"]),
    reason: z.string().optional(),
    count: z.int().nonnegative(),
    tests: hash,
    failures: z.array(failure),
  })
  .refine((r) =>
    r.status === "unknown" || r.status === "empty"
      ? r.count === 0 && !r.failures.length && !!r.reason
      : r.count > 0 &&
        r.failures.length <= r.count &&
        (r.status === "assertion") === r.failures.length > 0 &&
        !r.reason,
  );
export type Observation = z.infer<typeof observation>;
export function failureText(witness: Observation["failures"][number]) {
  const changed = witness.diff
    ?.split("\n")
    .filter((line) => !/^[+-] (Expected|Received)$/.test(line))
    .join("  ");
  if (
    !changed ||
    !/…|\b(?:Object|Array) \(|\n/.test(witness.message + (witness.expected ?? "") + (witness.actual ?? ""))
  )
    return witness.message;
  return witness.message.slice(0, 180) + "  " + changed.slice(0, 318);
}
export type Runner = (g: Graph) => Observation;
export const unknownRun = (reason: string): Observation => ({
  status: "unknown",
  reason,
  count: 0,
  tests: digest([]),
  failures: [],
});

const vitestReport = z.object({
  success: z.boolean(),
  numTotalTests: z.int(),
  numPassedTests: z.int(),
  numFailedTests: z.int(),
  testResults: z.array(
    z.object({
      name: z.string(),
      message: z.string().optional(),
      status: z.string(),
      assertionResults: z.array(
        z.object({
          fullName: z.string(),
          location: z.object({ line: z.int().positive(), column: z.int().nonnegative() }).nullish(),
          status: z.string(),
          failureMessages: z.array(z.string()).optional(),
        }),
      ),
    }),
  ),
});

function assertionAt(path: string, source: string, message: string, name: string, asserted: boolean) {
  // An AssertionError from beforeEach, a library, or a setup file is not a kill.
  const [headline, ...lines] = message.replaceAll("\\", "/").split(/\r?\n/);
  const stack = lines.filter((line) => /^\s+at\s/.test(line));
  // Behind .resolves and .rejects, Vitest swaps in the stack of a plain Error
  // made at that property. A matcher that crashes there looks the same, so the
  // name that Vitest reports has to confirm that a check failed.
  const awaited =
    asserted && /^\s+at \S*__VITEST_(?:RESOLVES|REJECTS)__ .*\/@vitest\/expect\//.test(stack[0] ?? "");
  // toMatchObject can emit a multi-line message and several framework
  // wrappers before the assertion. Never skip an application or hook frame.
  const key = snapshotMismatch(headline ?? "");
  const frame = stack.find(
    (line) =>
      !/\/node_modules\/(?:@vitest\/expect|chai)\//.test(line) &&
      !(awaited && /^\s+at Reflect\.get \(<anonymous>\)$/.test(line)) &&
      !(key && /\/node_modules\/vitest\/dist\/chunks\/test\./.test(line)),
  );
  if (!headline || (!headline.startsWith("AssertionError:") && !awaited && !key) || !frame) return;
  const where = /:(\d+):(\d+)\)?$/.exec(frame);
  if (!where || !frame.slice(0, where.index).endsWith("/" + path)) return;
  const line = Number(where[1]),
    column = Number(where[2]);
  const file = parseSource(path, source);
  if (line < 1 || column < 1 || line > file.getLineStarts().length) return;
  const offset = file.getLineStarts()[line - 1]! + column - 1;
  if (key && !snapshotAt(file, key, offset)) return;
  let body: string | undefined;
  visit(file, (node) => {
    if (!ts.isCallExpression(node) || node.getStart(file) > offset || node.end <= offset) return;
    const test = testName(node);
    if (test && !test.group && !test.expectedFailure && !test.only) {
      for (const arg of node.arguments) {
        if (
          (ts.isFunctionExpression(arg) || ts.isArrowFunction(arg)) &&
          arg.body.getStart(file) <= offset &&
          offset < arg.body.end
        ) {
          body = source.split(/\r?\n/)[line - 1]?.trim().slice(0, 500);
        }
      }
    }
  });
  if (!body) return;
  return { path, name, line, column, message: headline.slice(0, 600), assertion: body };
}

export function interpret(
  g: Graph,
  root: string,
  input: unknown,
  exit: number | null,
  extra?: unknown,
): Observation {
  const parsed = vitestReport.safeParse(input);
  if (!parsed.success) return unknownRun("invalid-vitest-report");
  const r = parsed.data;
  const receipt = extra === undefined ? undefined : receipts.parse(extra);
  if (receipt && (receipt.errors || receipt.reason !== (r.success ? "passed" : "failed")))
    return unknownRun("incomplete-or-unhandled-error");
  const byStack = new Map(receipt?.cases);
  const asserted = new Set(receipt?.assertions);
  const seen = new Set<string>(),
    names: string[] = [],
    failures: Observation["failures"] = [];
  for (const suite of r.testResults) {
    const path = relative(root, suite.name).split(sep).join("/");
    if (seen.has(path) || !g.tests.includes(path) || suite.message || !suite.assertionResults.length)
      return unknownRun("suite-collection-or-setup");
    seen.add(path);
    let failed = false;
    const titles = Map.groupBy(suite.assertionResults, (test) => test.fullName);
    let sourceLines: string[] | undefined;
    for (const test of suite.assertionResults) {
      let name = test.fullName;
      if (titles.get(name)!.length > 1) {
        // Distinguish separate declarations, never iterations by their order.
        // Rows with the same title at the same site still fail distinct() below.
        const site = test.location;
        sourceLines ??= g.files[path]!.split(/\r?\n/);
        const line = site && sourceLines[site.line - 1];
        if (!site || !line || site.column > line.length) return unknownRun("incomplete-or-ambiguous-run");
        names.push(JSON.stringify([path, name, site.line, site.column]));
        name += " (" + site.line + ":" + site.column + ")";
      } else names.push(JSON.stringify([path, name]));
      if (test.status === "passed") continue;
      if (test.status !== "failed") return unknownRun("skipped-or-disabled-tests");
      failed = true;
      const messages = test.failureMessages ?? [];
      if (messages.length !== 1) return unknownRun("ambiguous-failure");
      const id = sha256(messages[0]!);
      const detail = assertionAt(path, g.files[path]!, messages[0]!, name, asserted.has(id));
      if (!detail) return unknownRun("runtime-or-setup-error");
      failures.push({ ...detail, ...byStack.get(id) });
    }
    if (suite.status !== (failed ? "failed" : "passed")) return unknownRun("inconsistent-suite-result");
  }
  if (
    seen.size !== g.tests.length ||
    !names.length ||
    !distinct(names) ||
    r.numTotalTests !== names.length ||
    r.numPassedTests !== names.length - failures.length ||
    r.numFailedTests !== failures.length ||
    r.success !== (failures.length === 0) ||
    exit !== (r.success ? 0 : 1)
  )
    return unknownRun("incomplete-or-ambiguous-run");
  return {
    status: failures.length ? "assertion" : "passed",
    count: names.length,
    tests: digest(names.sort()),
    failures: failures.sort((a, b) => a.path.localeCompare(b.path) || a.name.localeCompare(b.name)),
  };
}

export function runtime(directory: string) {
  const modules = realpathSync(join(directory, "node_modules"));
  const script = join(modules, "vitest", "vitest.mjs");
  const pkg = z
    .object({ version: z.string().regex(/^4\./) })
    .parse(JSON.parse(readFileSync(join(modules, "vitest", "package.json"), "utf8")));
  requireThat(statSync(script).isFile(), "missing-vitest");
  const locks = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"].filter((p) =>
    existsSync(join(directory, p)),
  );
  return {
    modules,
    script,
    identity: {
      vitest: pkg.version,
      entry: sha256(readFileSync(script)),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      locks: Object.fromEntries(locks.map((p) => [p, sha256(readFileSync(join(directory, p)))])),
    },
  };
}

export function vitestRunner(rt: ReturnType<typeof runtime>, timeout: number, scratch = tmpdir()): Runner {
  requireThat(Number.isSafeInteger(timeout) && timeout >= 1000 && timeout <= 120000, "invalid-timeout");
  // Vitest reports long Windows paths even when TEMP uses an 8.3 alias.
  // Use the same physical spelling before computing relative suite names.
  const parent = realpathSync.native(scratch);
  requireThat(!/[#?]/.test(parent), "choose-scratch-without-hash-or-question-mark");
  const importer = join(dirname(rt.modules), "package.json").split(sep).join("/");
  return (g: Graph) => {
    if (!g.tests.length) return { ...unknownRun("no-selected-tests"), status: "empty" };
    if (g.ambiguous?.length) return unknownRun("ambiguous-alias");
    const root = mkdtempSync(join(parent, "unslop-review-"));
    try {
      materialize(root, g.files);
      // Vite bundles its config in the nearest node_modules/.vite-temp.
      // Keep that write here even on read-only hosts and shared checkouts.
      mkdirSync(join(root, "node_modules"));
      const config = {
        cacheDir: join(root, ".unslop-cache"),
        test: {
          include: g.tests.map((p) => p.replace(/[\\*?()[\]{}!+@]/g, "\\$&")),
          environment: "node",
          allowOnly: false,
          cache: false,
          globals: true,
          includeTaskLocation: true,
          retry: 0,
          maxWorkers: 2,
          pool: "threads",
          isolate: true,
          update: false,
        },
      };
      // Resolve bare imports against the installed dependency tree. Never
      // link node_modules into a directory we are about to recursively delete.
      const local = (path: string) => join(root, path).split(sep).join("/");
      const aliases =
        g.aliases?.map(([from, name, to]) => {
          requireThat(Object.hasOwn(g.files, from) && Object.hasOwn(g.files, to), "invalid-suite-alias");
          return [JSON.stringify([local(from), name]), local(to)];
        }) ?? [];
      const plugin =
        "{name:'unslop-deps',enforce:'pre',resolveId(id,from) {" +
        "const target=aliases.get(JSON.stringify([from?.split('?')[0],id])); if(target)return target;" +
        "if(from && /^[a-zA-Z@]/.test(id) && !id.includes(':') && !from.includes('/node_modules/')) " +
        "return this.resolve(id," +
        JSON.stringify(importer) +
        ",{skipSelf:true})}}";
      writeFileSync(
        join(root, ".unslop.config.mjs"),
        "const aliases=new Map(" +
          JSON.stringify(aliases) +
          ");export default {..." +
          JSON.stringify(config) +
          ",plugins:[" +
          plugin +
          "]}",
        { flag: "wx" },
      );
      const report = join(root, ".unslop-results.json");
      const witnesses = join(root, ".unslop-witness.json");
      writeFileSync(join(root, ".unslop-reporter.mjs"), reporter, { flag: "wx" });
      // Trusted local execution only. No shell, inherited credentials, target
      // config, installer, hooks, or edits to either checkout. This is not a sandbox.
      const run = spawnSync(
        process.execPath,
        [
          rt.script,
          "run",
          "--root",
          root,
          "--config",
          ".unslop.config.mjs",
          "--reporter=json",
          "--reporter=./.unslop-reporter.mjs",
          "--outputFile=" + report,
          "--no-color",
        ],
        {
          cwd: root,
          env: {
            CI: "1",
            NODE_ENV: "test",
            TZ: "UTC",
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            TEMP: root,
            TMP: root,
            TMPDIR: root,
            HOME: root,
            USERPROFILE: root,
          },
          timeout,
          killSignal: "SIGKILL",
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        },
      );
      if (run.error || run.signal)
        return unknownRun(
          (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT"
            ? "timeout"
            : "runner-error",
        );
      if ([report, witnesses].some((path) => !existsSync(path) || statSync(path).size > 16 * 1024 * 1024))
        return unknownRun("missing-or-oversized-report");
      try {
        return interpret(
          g,
          root,
          JSON.parse(readFileSync(report, "utf8")),
          run.status,
          JSON.parse(readFileSync(witnesses, "utf8")),
        );
      } catch {
        return unknownRun("invalid-vitest-report");
      }
    } finally {
      requireThat(
        dirname(root) === parent && root.startsWith(join(parent, "unslop-review-")),
        "unsafe-cleanup",
      );
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}

// Cache only identical inputs within a single invocation. Each nonempty
// observation gets a fresh, independent repeat before it can support a claim.
export function reproducible(run: Runner, cache = new Map<string, Observation>()) {
  const stats = { invocations: 0, cacheHits: 0 };
  function observe(g: Graph) {
    if (!g.tests.length) return { ...unknownRun("no-selected-tests"), status: "empty" as const };
    const key = digest([g.tests, g.files, g.aliases ?? [], g.ambiguous ?? []]);
    const hit = cache.get(key);
    if (hit) {
      stats.cacheHits++;
      return hit;
    }
    const first = run(g);
    stats.invocations++;
    let result = first;
    if (first.status === "passed" || first.status === "assertion") {
      const second = run(g);
      stats.invocations++;
      if (digest(first) !== digest(second)) result = unknownRun("unstable-repeat");
    }
    cache.set(key, result);
    return result;
  }
  return { observe, stats };
}
