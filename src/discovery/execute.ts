import { spawnSync } from "node:child_process";
import { z } from "zod";
import { canonical } from "../core.js";
import type { Data } from "./model.js";

export type Scenario = { mode: "single" | "shared" | "compose" | "reduce" | "concurrent"; calls: Data[][] };
const observation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("return"), value: z.json() }),
  z.strictObject({ kind: z.literal("undefined") }),
  z.strictObject({ kind: z.literal("throw"), name: z.string(), message: z.string() }),
  z.strictObject({ kind: z.literal("nonfinite"), number: z.string(), path: z.string() }),
  z.strictObject({ kind: z.literal("unsupported") }),
]);
export type Observation = z.infer<typeof observation>;
export type Results = Observation[][];
export type Job = { source: string; scenarios: Scenario[] };
export type Execution = { failure: string } | { results: Results };

// This function is serialized into a disposable realm. No values, prototypes,
// functions or exception objects from the target cross the boundary.
async function harness(create: () => (...args: unknown[]) => unknown, requests: Scenario[]) {
  function observe(v: unknown): Observation {
    if (v === undefined) return { kind: "undefined" };
    let issue: Observation | undefined,
      remaining = 300;
    function inspect(item: unknown, path: string, depth: number): void {
      if (issue) return;
      if (--remaining < 0 || depth > 8) {
        issue = { kind: "unsupported" };
        return;
      }
      if (typeof item === "number" && !Number.isFinite(item))
        issue = { kind: "nonfinite", number: String(item), path };
      else if (item && typeof item === "object") {
        if (
          !Array.isArray(item) &&
          Object.getPrototypeOf(item) !== Object.prototype &&
          Object.getPrototypeOf(item) !== null
        ) {
          issue = { kind: "unsupported" };
          return;
        }
        if (Array.isArray(item) && (item.length > 200 || Object.keys(item).length !== item.length)) {
          issue = { kind: "unsupported" };
          return;
        }
        for (const [key, child] of Object.entries(item)) {
          if (child === undefined && !Array.isArray(item)) continue;
          inspect(child, path + "." + key.slice(0, 80), depth + 1);
          if (issue) break;
        }
      } else if (item !== null && !["boolean", "string", "number"].includes(typeof item))
        issue = { kind: "unsupported" };
    }
    inspect(v, "$", 0);
    if (issue) return issue;
    const json = JSON.stringify(v);
    if (!json || json.length > 4096) return { kind: "unsupported" };
    return { kind: "return", value: JSON.parse(json) };
  }
  function error(e: unknown): Observation {
    return e instanceof Error
      ? { kind: "throw", name: String(e.name).slice(0, 80), message: String(e.message).slice(0, 320) }
      : { kind: "unsupported" };
  }
  const output: Results = [];
  for (const test of requests) {
    const subject = create(),
      steps: Observation[] = [];
    if (test.mode === "concurrent") {
      output.push(
        await Promise.all(
          test.calls.map(async (input) => {
            try {
              return observe(await subject(...input));
            } catch (e) {
              return error(e);
            }
          }),
        ),
      );
      continue;
    }
    let previous: unknown;
    for (const [i, input] of test.calls.entries()) {
      const args =
        i > 0 && (test.mode === "compose" || test.mode === "reduce") ? [previous, ...input] : input;
      try {
        previous = await subject(...args);
      } catch (e) {
        const result = error(e);
        steps.push(result);
        if (test.mode === "shared" && result.kind === "throw") continue;
        break;
      }
      const result = observe(previous);
      steps.push(result);
      if (result.kind === "unsupported") break;
    }
    output.push(steps);
  }
  return JSON.stringify(output);
}
// A separate child bounds hangs, heap pressure and exit status. This mechanism
// is for trusted logic. Node's VM is not a security boundary for hostile code.
const child = String.raw`
const vm=require("node:vm"),fs=require("node:fs");
const {scripts,ms}=JSON.parse(fs.readFileSync(0,"utf8"));
function evaluate(source){
 try{
   const program=new vm.Script(source);
   const run=()=>{
     const scope=Object.create(null);
     program.runInNewContext(scope,{
       timeout:ms,microtaskMode:"afterEvaluate",contextCodeGeneration:{strings:false,wasm:false}
     });
     return Object.getOwnPropertyDescriptor(scope,"__unslopResponse")?.value;
   };
   const a=run(),b=run();
   if(a===undefined||b===undefined)return {failure:"pending-or-incomplete"};
   if(typeof a!=="string"||a.length>1_500_000)return {failure:"result-limit"};
   if(a!==b)return {failure:"unstable"};
   return {results:JSON.parse(a)};
 }catch(e){return {failure:e&&e.code==="ERR_SCRIPT_EXECUTION_TIMEOUT"?"timeout":"initialization-or-runner"}}
}
process.stdout.write(JSON.stringify(scripts.map(evaluate)));
`;
function script(job: Job) {
  // The subject is a sibling of the harness rather than a closure over it.
  return (
    '"use strict";(' +
    harness.toString() +
    ")(()=>{\n" +
    job.source +
    "\n},JSON.parse(" +
    JSON.stringify(canonical(job.scenarios)) +
    ")).then(v=>{globalThis.__unslopResponse=v},()=>{globalThis.__unslopResponse=null});"
  );
}
const reply = z.array(
  z.union([
    z.strictObject({ failure: z.string() }),
    z.strictObject({ results: z.array(z.array(observation)) }),
  ]),
);
export function execute(jobs: Job[], ms: number): Execution[] {
  if (!jobs.length) return [];
  if (
    jobs.length > 32 ||
    (jobs.reduce((size, j) => size + j.source.length + JSON.stringify(j.scenarios).length, 0) > 3000000 &&
      jobs.length > 1)
  ) {
    const mid = Math.ceil(jobs.length / 2);
    return [...execute(jobs.slice(0, mid), ms), ...execute(jobs.slice(mid), ms)];
  }
  const proc = spawnSync(
    process.execPath,
    ["--permission", "--no-addons", "--max-old-space-size=192", "--input-type=commonjs", "-e", child],
    {
      env: { TZ: "UTC", LANG: "C", SystemRoot: process.env.SystemRoot },
      input: JSON.stringify({ ms, scripts: jobs.map(script) }),
      windowsHide: true,
      timeout: Math.min(120000, 5000 + ms * jobs.length * 2),
      killSignal: "SIGKILL",
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (proc.status !== 0 || proc.signal || proc.error) {
    if (jobs.length > 1 && !proc.error) {
      const mid = Math.ceil(jobs.length / 2);
      return [...execute(jobs.slice(0, mid), ms), ...execute(jobs.slice(mid), ms)];
    }
    return jobs.map(() => ({ failure: "child-failed" }));
  }
  try {
    const records = reply.parse(JSON.parse(proc.stdout));
    if (records.length !== jobs.length) throw new Error("bad count");
    return records.map((rec, i) => {
      if ("failure" in rec) return rec;
      const rows = jobs[i]!.scenarios;
      if (
        rows.length !== rec.results.length ||
        rec.results.some((row, j) => {
          const expected = rows[j]!.calls.length;
          return (
            !row.length ||
            row.length > expected ||
            (row.length !== expected && !["throw", "unsupported"].includes(row.at(-1)!.kind))
          );
        })
      )
        return { failure: "incomplete-output" };
      return rec;
    });
  } catch {
    return jobs.map(() => ({ failure: "malformed-output" }));
  }
}
