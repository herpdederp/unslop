import { spawnSync } from "node:child_process";
import { z } from "zod";
import type { Data } from "./model.js";

export type Scenario = {
  mode: "single" | "shared" | "compose" | "reduce" | "concurrent";
  calls: Data[][];
  guided?: boolean;
};
// The JSON value omits undefined object fields. Keep their exact keys separately,
// so no user value can collide with an in-band sentinel.
function fieldParent(value: unknown, path: string[]) {
  let parent = value;
  for (const key of path.slice(0, -1)) {
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) return;
    parent = (parent as Record<string, unknown>)[key];
  }
  if (!parent || typeof parent !== "object" || Array.isArray(parent) || Object.hasOwn(parent, path.at(-1)!))
    return;
  return parent;
}
const observation = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("return"),
      value: z.json(),
      undefinedPaths: z.array(z.array(z.string()).min(1).max(8)).min(1).max(300).optional(),
    })
    .refine(
      ({ value, undefinedPaths: paths }) =>
        !paths ||
        (new Set(paths.map((path) => JSON.stringify(path))).size === paths.length &&
          paths.every((path) => fieldParent(value, path))),
    ),
  z.strictObject({ kind: z.literal("undefined") }),
  z.strictObject({ kind: z.literal("throw"), name: z.string(), message: z.string() }),
  z.strictObject({ kind: z.literal("nonfinite"), number: z.string(), path: z.string() }),
  z.strictObject({ kind: z.literal("unsupported") }),
]);
export type Observation = z.infer<typeof observation>;
export type Results = Observation[][];
export type Job = {
  source: string;
  scenarios: Scenario[];
  trace?: string;
  module?: boolean;
  guard?: string[];
};
export type Execution = { failure: string } | { results: Results; hits?: number[][] };

// Shape checks need own-property presence. Leave the JSON-safe witness untouched.
export function returnedValue(o: Observation): unknown {
  if (o.kind !== "return") return undefined;
  if (!o.undefinedPaths) return o.value;
  const value = structuredClone(o.value);
  for (const path of o.undefinedPaths) {
    Object.defineProperty(fieldParent(value, path)!, path.at(-1)!, { value: undefined, enumerable: true });
  }
  return value;
}

// This function is serialized into a disposable realm. No values, prototypes,
// functions or exception objects from the target cross the boundary.
async function harness(
  create: () => (...args: unknown[]) => unknown,
  requests: Scenario[],
  traces?: Set<number>[],
) {
  function observe(v: unknown): Observation {
    if (v === undefined) return { kind: "undefined" };
    const undefinedPaths: string[][] = [];
    let issue: Observation | undefined,
      remaining = 300;
    function inspect(item: unknown, path: string[], field: boolean): void {
      if (issue) return;
      if (--remaining < 0 || path.length > 8) {
        issue = { kind: "unsupported" };
        return;
      }
      if (item === undefined && field) undefinedPaths.push(path);
      else if (typeof item === "number" && !Number.isFinite(item))
        issue = {
          kind: "nonfinite",
          number: String(item),
          path: "$" + path.map((k) => "." + k.slice(0, 80)).join(""),
        };
      else if (item && typeof item === "object") {
        const proto = Object.getPrototypeOf(item);
        if (
          Array.isArray(item) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null
        ) {
          issue = { kind: "unsupported" };
          return;
        }
        const keys = Object.getOwnPropertyNames(item);
        if (Array.isArray(item)) {
          // A dense, plain array has its indices followed only by "length".
          if (item.length > 200 || keys.at(-1) !== "length" || keys.length !== item.length + 1) {
            issue = { kind: "unsupported" };
            return;
          }
          keys.pop();
        }
        if (keys.length > remaining || Object.getOwnPropertySymbols(item).length) {
          issue = { kind: "unsupported" };
          return;
        }
        // Traverse in key order so equivalent records produce the same paths.
        for (const key of keys.sort()) {
          const descriptor = Object.getOwnPropertyDescriptor(item, key);
          if (key === "__proto__" || !descriptor?.enumerable || !("value" in descriptor)) {
            issue = { kind: "unsupported" };
            return;
          }
          inspect(descriptor.value, [...path, key], !Array.isArray(item));
          if (issue) break;
        }
      } else if (item !== null && !["boolean", "string", "number"].includes(typeof item))
        issue = { kind: "unsupported" };
    }
    inspect(v, [], false);
    if (issue) return issue;
    const json = JSON.stringify(v);
    if (!json || json.length + (undefinedPaths.length ? JSON.stringify(undefinedPaths).length : 0) > 4096)
      return { kind: "unsupported" };
    if (undefinedPaths.length) return { kind: "return", value: JSON.parse(json), undefinedPaths };
    return { kind: "return", value: JSON.parse(json) };
  }
  function error(e: unknown): Observation {
    return e instanceof Error
      ? { kind: "throw", name: String(e.name).slice(0, 80), message: String(e.message).slice(0, 320) }
      : { kind: "unsupported" };
  }
  const output: Results = [];
  for (const test of requests) {
    traces?.push(new Set());
    const subject = create(),
      steps: Observation[] = [];
    // Module initialization may itself call the target. Only measure the request.
    traces?.at(-1)?.clear();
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
  return JSON.stringify(traces ? { results: output, hits: traces.map((set) => [...set]) } : output);
}
// A separate child bounds hangs, heap pressure and exit status. This mechanism
// is for trusted logic. Node's VM is not a security boundary for hostile code.
const child = String.raw`
const vm=require("node:vm"),fs=require("node:fs");
const {scripts,ms}=JSON.parse(fs.readFileSync(0,"utf8"));
function evaluate({source,trace,guarded}){
 try{
   const missing=Symbol();
   const program=new vm.Script(source);
   const run=(code=program)=>{
     const scope=Object.create(null);
     code.runInNewContext(scope,{
       timeout:ms,microtaskMode:"afterEvaluate",contextCodeGeneration:{strings:false,wasm:false}
     });
     if(guarded && code!==program && Object.getOwnPropertyDescriptor(scope,"__unslopMissing")?.value===true)return missing;
     return Object.getOwnPropertyDescriptor(scope,"__unslopResponse")?.value;
   };
   const a=run(),b=run();
   if(a===undefined||b===undefined)return {failure:"pending-or-incomplete"};
   if(typeof a!=="string"||a.length>1_500_000)return {failure:"result-limit"};
   if(a!==b)return {failure:"unstable"};
   const results=JSON.parse(a);
   if(trace) {
     try {
       const sample=run(new vm.Script(trace));
       if(sample===missing)return {failure:"module-environment"};
       if(typeof sample==="string" && sample.length<=2000000) {
         const checked=JSON.parse(sample);
         if(JSON.stringify(checked.results)===a) return {results,hits:checked.hits};
       }
     } catch {}
   }
   return guarded?{failure:"module-probe-incomplete"}:{results};
 }catch(e){return {failure:e&&e.code==="ERR_SCRIPT_EXECUTION_TIMEOUT"?"timeout":"initialization-or-runner"}}
}
process.stdout.write(JSON.stringify(scripts.map(evaluate)));
`;
function script(job: Job, trace = false) {
  const watch =
    trace && job.guard?.length
      ? "for(const k of " +
        JSON.stringify(job.guard) +
        "){if(!(k in globalThis))Object.defineProperty(globalThis,k,{configurable:true,get(){ globalThis.__unslopMissing=true; return undefined; }});}"
      : "";
  // The subject is a sibling of the harness rather than a closure over it.
  return (
    '"use strict";' +
    watch +
    (trace
      ? "const __unslopTrace=[];function __unslopHit(id){__unslopTrace.at(-1)?.add(id)}function __unslopBranch(i,v,nullish){__unslopHit(-1-i-Number(nullish?v==null:!!v));return v}"
      : "") +
    "(" +
    harness.toString() +
    ")(()=>{\n" +
    (trace ? job.trace : job.source) +
    "\n},JSON.parse(" +
    // Preserve insertion order in the transported arguments. Canonical sorting can change behavior.
    JSON.stringify(JSON.stringify(job.scenarios)) +
    ")" +
    (trace ? ",__unslopTrace" : "") +
    ").then(v=>{globalThis.__unslopResponse=v},()=>{globalThis.__unslopResponse=null});"
  );
}
const reply = z.array(
  z.union([
    z.strictObject({ failure: z.string() }),
    z.strictObject({
      results: z.array(z.array(observation)),
      hits: z.array(z.array(z.int()).max(6000)).optional(),
    }),
  ]),
);
export function execute(jobs: Job[], ms: number): Execution[] {
  if (!jobs.length) return [];
  if (
    jobs.length > 32 ||
    (jobs.reduce(
      (size, j) => size + j.source.length + (j.trace?.length ?? 0) + JSON.stringify(j.scenarios).length,
      0,
    ) > 3000000 &&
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
      input: JSON.stringify({
        ms,
        scripts: jobs.map((j) => ({
          source: script(j),
          trace: j.trace ? script(j, true) : undefined,
          guarded: !!j.guard?.length,
        })),
      }),
      windowsHide: true,
      timeout: Math.min(120000, 5000 + ms * jobs.length * 3),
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
      if (
        jobs[i]!.module &&
        rec.results.some((row) => row.some((o) => o.kind === "throw" && o.name === "ReferenceError"))
      )
        return { failure: "module-environment" };
      const rows = jobs[i]!.scenarios;
      if (rec.hits && rec.hits.length !== rows.length) delete rec.hits;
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
