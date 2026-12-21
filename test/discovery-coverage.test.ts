import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./review-fixture.js";
import { discover } from "../src/discovery/scan.js";
import { readReceipt, type Settings } from "../src/discovery/model.js";
import { execute } from "../src/discovery/execute.js";
import { resolver } from "../src/discovery/workspace.js";
import { expectationTest, verifyModules } from "../src/discovery/verify.js";

const settings: Omit<Settings, "head"> = {
  scope: [],
  engines: ["property"],
  execute: true,
  examples: true,
  cases: 24,
  maxFunctions: 100,
  seed: 42,
  timeoutMs: 500,
  mutations: 0,
};

test("function, line and branch counters use repeatable calls and keep failed jobs separate", (t) => {
  const { repo } = fixture(t, {
    "src/input.ts": `
      export function choose(v:boolean){
        if(v)
          return 1;
        return 2;
      }
      export const score=(x:boolean)=>x?1:0;
      export function signal(){return true}
      export function always(x:number){ throw new Error("expected") }
      export function pending(n:number){return new Promise(()=>{})}
      export function opaque(n:number){return new Map()}
      export function unread(input:unknown){return input===true}
      export function blocked(cb:()=>string){return cb()}
    `,
  });
  const result = discover(repo, "HEAD", settings);
  const c = result.runtime.coverage!;
  assert.equal(c.attempted, 7);
  assert.equal(c.executed, 6);
  assert.equal(c.supported, 5);
  assert.equal(c.completed, 4);
  assert.equal(c.traceMisses, 0);
  assert.equal(c.blockers.callable, 1);
  assert.equal(c.overlaps.sliceable, 1);
  assert.equal(result.runtime.exclusions["unsupported-domain"], 1);
  const target = c.targets.find((x) => x.subject.name === "choose")!;
  assert.deepEqual(target.hitLines, [3, 4, 5]);
  assert.deepEqual(target.hitBranches, [0, 1]);
  assert.deepEqual(target.branchLines, [3, 3]);
  assert.deepEqual(target.executableLines, target.hitLines);
  assert.equal(c.branches.hit, 4);
  assert.equal(c.branches.total, 4);
  assert.ok(c.lines.hit < c.lines.total);
  assert.equal(c.modes.nullary, 1);
  assert.deepEqual(readReceipt(JSON.parse(JSON.stringify(result))), result);
  const plan = discover(repo, "HEAD", { ...settings, execute: false });
  assert.equal(plan.runtime.coverage?.attempted, 0);
  assert.equal(plan.runtime.coverage?.lines.total, c.lines.total);
  assert.equal(plan.runtime.coverage?.lines.hit, 0);
});
test("measurement cannot replace observations when injected code differs or fails", () => {
  const source = "return x=>x+1";
  const scenarios = [{ mode: "single" as const, calls: [[1]] }];
  for (const trace of ["return x=>x+2", "return () => {throw new Error()}", "not valid javascript"]) {
    const [result] = execute([{ source, scenarios, trace }], 500);
    assert.deepEqual(result, { results: [[{ kind: "return", value: 2 }]] });
  }
});
test("coverage-guided cases reach a missing decision and report a new counterexample deterministically", (t) => {
  const { repo } = fixture(t, {
    "combine.ts": `
    export function combine(a:string,b:string,c:string):number{
      if(a==="left"&&b==="right"&&c==="tail")return 1/0;
      return 1;
    }
  `,
  });
  const limited = { ...settings, cases: 8 };
  const base = discover(repo, "HEAD", limited);
  assert.equal(base.findings.length, 0);
  const guided = discover(repo, "HEAD", { ...limited, mutations: 24 });
  const c = guided.runtime.coverage!;
  assert.ok(c.guided.tried > 0 && c.guided.tried <= 24);
  assert.ok(c.guided.retained > 0);
  assert.ok(c.branches.gained > 0);
  assert.equal(c.branches.hit - c.branches.gained, base.runtime.coverage!.branches.hit);
  assert.equal(guided.findings[0]?.rule, "non-finite");
  assert.match(JSON.stringify(guided.findings[0]?.witness), /"guided":true/);
  assert.deepEqual(discover(repo, "HEAD", { ...limited, mutations: 24 }), guided);
});
test("bounded input subsets do not narrow output checks or create differential matches", (t) => {
  const { repo } = fixture(t, {
    "input.ts": `
      type NodeValue={id:number; child?:NodeValue;callback?:()=>void};
      export function read(x:NodeValue){return x.child?.id??x.id}
      export function add(values: Record<string,number>){return Object.keys(values).length}
      export function testValue(x:number|string|(()=>void)): string|(()=>void){return 1 as unknown as string}
      export function transform<T extends string>(x:T){return x.trim()}
      export function format(x:string,cb?:()=>number){return x}
      export function sum(...args:number[]){return args.length}
      export function none(cb:()=>void){return cb()}
      export function missing(x: Unavailable){return x}
      export function identity<T>(value:T){return value}
      export function concrete(name:string){return identity(name)}
      export function lookup(v:unknown){return typeof v}
    `,
    "another.ts": "export function testValue(x:number|string){return String(x)}",
  });
  const r = discover(repo, "HEAD", { ...settings, engines: ["property", "differential"] });
  const c = r.runtime.coverage!;
  assert.equal(c.completed, 10);
  assert.ok(c.targets.some((t) => t.subject.name === "identity" && t.cases > 1));
  assert.ok(c.blockers["generic-constraint"]);
  assert.ok(c.blockers["omitted-optional-field"]);
  assert.ok(c.blockers["partial-union"]);
  assert.ok(c.blockers["unresolved-type"]);
  assert.equal(r.runtime.exclusions["unsupported-domain"], 2);
  assert.equal(r.findings.length, 0);
});
test("seeds precede filtering and maintain separate test, fixture, caller, example, schema and default provenance", (t) => {
  const { repo } = fixture(t, {
    "data.ts": `
      export function decode(value:any){return String(value)}
      export function other(value:any){return String(value)}
      export function size(value:any){return value.length}
      /** @example clean("  xy ") */
      export function clean(value:string){return value.trim()}
      export function score(n=14){return n}
      type Row={price:number}
      const rowSchema={type:"object",examples:[{price:527}]} as const
      export function show(v:Row){return v.price}
      export const run=()=>other(149)
    `,
    "index.ts": 'export {decode as parse} from "./data";',
    "__fixtures__/record.json": '["left","right"]',
    "consumer.test.ts": `
      import {parse} from "./index"
      import {size} from "./data"
      import fixture from "./__fixtures__/record.json"
      it("test",()=>expect(parse(31)).toBe("bad"))
      it("fixture",()=>expect(size(fixture)).toBe(3))
    `,
  });
  const r = discover(repo, "HEAD", settings);
  const c = r.runtime.coverage!;
  assert.equal(c.modes.literal, 3);
  for (const origin of ["test", "fixture", "documentation", "default", "call", "schema"])
    assert.ok(c.inputs[origin], origin);
  assert.deepEqual(
    r.findings.map((x) => x.subject.name),
    ["decode"],
  );
  assert.equal(r.scope.examples!.assertions, 1);
  const off = discover(repo, "HEAD", { ...settings, examples: false });
  assert.equal(off.runtime.coverage!.inputs.fixture, undefined);
  assert.equal(off.runtime.coverage!.inputs.test, undefined);
  assert.equal(off.runtime.coverage!.inputs.call, 1);
  assert.equal(off.findings.length, 0);
});
test("nested project configuration, re-exports and workspace sources resolve only from the pinned snapshot", (t) => {
  const { repo, write } = fixture(t, {
    "tsconfig.base.json": '{"compilerOptions":{"baseUrl":".","paths":{"~/*":["src/*"]}}}',
    "src/tsconfig.json":
      '{"extends":"../tsconfig.base.json","compilerOptions":{"plugins":[{"name":"never-execute"}]}}',
    "src/entry.ts": `import {round} from "~/shared"; import type {Value} from "../types/record";
      export function show(x:Value):number{return round(x.num)}`,
    "src/shared.ts": 'export {round} from "@example/tools/math";',
    "packages/tool/package.json": '{"name":"@example/tools","exports":{"./*":{"import":"./src/*.js"}}}',
    "packages/tool/src/math.ts": "export function round(n:number){return n===1?1/0:n}",
    "types/record.d.ts": "export interface Value{num:number}",
  });
  write("packages/tool/src/math.ts", "throw new Error('dirty')");
  const blocked = discover(repo, "HEAD", { ...settings, scope: ["src"] });
  assert.equal(blocked.runtime.selected, 0);
  assert.ok(blocked.runtime.coverage!.overlaps["unresolved-binding"]);
  const r = discover(repo, "HEAD", { ...settings, scope: ["src"], crossScope: true });
  assert.equal(r.scope.files, 2);
  assert.equal(r.scope.workspace?.dependencies, 2);
  assert.ok(r.scope.workspace?.resolutions.paths);
  assert.ok(r.scope.workspace?.resolutions.workspace);
  assert.equal(r.runtime.functions, 1);
  assert.equal(r.findings[0]?.subject.name, "show");
  assert.equal(r.findings[0]?.rule, "non-finite");
});
test("ambiguous packages and paths outside the repository have no binding", () => {
  const lookup = resolver(new Set(["one/a.ts", "two/a.ts"]), {
    "one/package.json": '{"name":"pkg","source":"a.ts"}',
    "two/package.json": '{"name":"pkg","source":"a.ts"}',
    "tsconfig.json":
      '{"compilerOptions":{"paths":{"external":["../../one/a.ts"],"external2":["C:/one/a.ts"]}}}',
  });
  for (const s of ["pkg", "external", "external2", "../../one/a", "/one/a", "node:fs"])
    assert.equal(lookup("index.ts", s), undefined, s);
});
test("full local modules use actual initialization and imports without accepting unresolved dependencies or test setup", (t) => {
  const { repo } = fixture(t, {
    "offset.ts": "export class Offset {value=5}",
    "values.ts": `
      import {Offset} from "./offset"
      const store=new Map<string,number>()
      store.set("start",new Offset().value)
      export function read(key:string){return store.get(key)??0}
    `,
    "values.test.ts": 'import {read} from "./values"; it("value",()=>expect(read("start")).toBe(5))',
    "unavailable.ts": 'import {foo} from "uninstalled";export function getValue(n:number){return foo(n)}',
    "error.ts":
      'const log:number[]=[];log.push(1);throw new Error("setup");export function readLog(n:number){return log[n]}',
  });
  const off = discover(repo, "HEAD", settings);
  assert.equal(off.runtime.selected, 0);
  const r = discover(repo, "HEAD", { ...settings, fullModules: true });
  assert.equal(r.runtime.coverage?.modes.module, 2);
  assert.equal(r.runtime.coverage?.completed, 1);
  assert.equal(r.runtime.coverage?.blockers["module-external"], 1);
  assert.equal(r.runtime.incomplete.length, 1);
  assert.equal(r.runtime.incomplete[0]?.subject.name, "readLog");
  assert.deepEqual(r.findings, []);
});

test("opaque signatures keep known parameter constraints, required arity and callable exclusions", (t) => {
  const { repo } = fixture(t, {
    "data.ts": `
      export function open(id:any,flag:boolean){return flag}
      export function apply(fn:()=>number){return fn()}
      export function calls(){open(1);open(1,0);open(1,true,2);apply(0)}
    `,
    "data.test.ts": 'import {open} from "./data"; it("test",()=>expect(open(1,true)).toBe(false))',
  });
  const r = discover(repo, "HEAD", settings);
  assert.equal(r.runtime.coverage!.inputs.call, undefined);
  assert.equal(r.runtime.coverage!.inputs.test, 1);
  assert.equal(r.runtime.coverage!.completed, 1);
  const lead = r.findings[0]!;
  assert.deepEqual(
    r.findings.map((f) => f.rule),
    ["test-example-disagrees"],
  );
  assert.equal(expectationTest({ ...lead, subject: { ...lead.subject, name: "invalid()" } }), undefined);
  const check = verifyModules(r, repo, process.cwd());
  assert.equal(
    check.checks[0]?.verdict,
    "expectation-disagreement-reproduced",
    JSON.stringify(check.checks[0]?.observation),
  );
});

test("initialization and host-only globals do not become coverage or findings", (t) => {
  const { repo } = fixture(t, {
    "local.ts": `
      const table=new Map<string,number>();
      export function getWord(value:any){
        if(value==="init")return -1;
        return table.get(value)??1;
      }
      // Non-literal startup input. It can reach code the test cannot exercise.
      table.set("x", getWord(["init"].join("")));
    `,
    "local.test.ts": 'import {getWord} from "./local"; it("a",()=>expect(getWord("other")).toBe(1))',
    "browser.ts": 'export function readBrowser(value:boolean){return value?document.title:""}',
  });
  const r = discover(repo, "HEAD", { ...settings, fullModules: true });
  assert.ok(
    r.runtime.incomplete.some((i) => i.reason === "module-environment" && i.subject.name === "readBrowser"),
  );
  const target = r.runtime.coverage!.targets.find((s) => s.subject.name === "getWord")!;
  assert.equal(target.mode, "module");
  assert.equal(target.completed, true);
  assert.deepEqual(target.hitBranches, [0, 3]);
  assert.deepEqual(r.findings, []);
});

test("a non-property run can select a function without executing it", (t) => {
  const { repo } = fixture(t, { "trivial.ts": "export function plain(n:number){return n}" });
  const r = discover(repo, "HEAD", { ...settings, engines: ["differential"] });
  assert.equal(r.runtime.selected, 1);
  assert.equal(r.runtime.coverage!.attempted, 0);
  assert.equal(r.runtime.coverage!.executed, 0);
  assert.equal(r.runtime.coverage!.targets.length, 1);
});

test("literal extraction respects object identity across arguments and nested scalar aliases", (t) => {
  const { repo } = fixture(t, {
    "values.ts": `
      export function shares(a:any,b:any){return a[0]===b.cell}
      export function duplicate(a:any){return a[0]===a[1]}
      export function compare(a:any,b:any){return a===b}
    `,
    "values.test.ts": `
      import {shares, duplicate, compare} from "./values";
      it("same reference",()=>{
        const cell={label:"live"};
        const alias=cell;
        expect(shares([cell],{cell:alias})).toBe(true);
      });
      it("inside one argument",()=>{
        const pair=[4,5];
        expect(duplicate([pair,pair])).toBe(true);
      });
      it("different allocations",()=>expect(shares([{label:"live"}],{cell:{label:"live"}})).toBe(false));
      it("same primitive",()=>{const n=3;expect(compare(n,n)).toBe(true)});
    `,
  });
  const run = discover(repo, "HEAD", settings);
  assert.equal(run.scope.examples!.inputs, 2);
  assert.equal(run.scope.examples!.assertions, 2);
  assert.deepEqual(run.findings, []);
});

test("generated rows and mutations preserve relationships across overload signatures", (t) => {
  const { repo } = fixture(t, {
    "overloads.ts": `
      export function publish(channel:"text", data:string):string;
      export function publish(channel:"amount", data:number):string;
      export function publish(channel:string,data:string|number): string {
        if(channel==="amount" && typeof data==="number") return "number";
        if(channel==="text" && typeof data==="string") return "text";
        throw new TypeError("no such overload")
      }
      export function collect(key:string,value:number):number;
      export function collect(record:{value:number}):number;
      export function collect(...args:unknown[]):number{
        if(args.length===1 && typeof args[0]==="object" && args[0])return (args[0] as {value:number}).value;
        if(args.length===2 && typeof args[0]==="string" && typeof args[1]==="number")return args[1];
        throw new TypeError("no such overload")
      }
    `,
  });
  const r = discover(repo, "HEAD", { ...settings, mutations: 24 });
  const c = r.runtime.coverage!;
  assert.equal(c.blockers.overloaded, 2);
  assert.equal(c.completed, 2);
  assert.ok(c.guided.tried > 0);
  assert.ok(c.targets.every((s) => s.cases > 8 && s.hitBranches.length >= 4));
  assert.deepEqual(r.findings, []);
});

test("replay, deduplication and expectations preserve insertion order across otherwise equal arguments", (t) => {
  const { repo } = fixture(t, {
    "part.ts": "export function first(obj:any){return Object.keys(obj)[0]}",
    "part.test.ts": `
      import {first} from "./part";
      it("one",()=>expect(first({z:1,c:9})).toBe("z"));
      it("two",()=>expect(first({c:9,z:1})).toBe("c"));
    `,
  });
  const r = discover(repo, "HEAD", settings);
  assert.equal(r.scope.examples!.assertions, 2);
  assert.equal(r.runtime.coverage!.inputs.test, 2);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(discover(repo, "HEAD", r.settings), r);
});

test("custom test environments can supply inputs without claiming a portable result", (t) => {
  const { repo } = fixture(t, {
    "a.ts": "export function select(n:number){return n}",
    "b.test.ts":
      '/** @jest-environment custom-runtime */\nimport {select} from "./a"; it("one",()=>expect(select(27)).toBe(0));',
    "c.test.ts":
      '// @vitest-environment custom-host\nimport {select} from "./a"; it("two",()=>expect(select(29)).toBe(0));',
  });
  const r = discover(repo, "HEAD", settings);
  assert.equal(r.scope.examples!.inputs, 2);
  assert.equal(r.scope.examples!.assertions, 0);
  assert.deepEqual(r.findings, []);
});

test("dictionary output checks allow ordinary own keys even when the generator avoids them", (t) => {
  const { repo } = fixture(t, {
    "dict.ts": `
      export function valid(key:string):Record<string,number>{
        return {constructor:2,prototype:1,[key]:3}
      }
      export function invalid(key:string):Record<string,number>{
        return {constructor:"wrong" as unknown as number,[key]:3}
      }
    `,
  });
  const r = discover(repo, "HEAD", settings);
  assert.deepEqual(
    r.findings.map((f) => [f.subject.name, f.rule]),
    [["invalid", "return-shape"]],
  );
});

test("missing runtime APIs stay inconclusive even when caught or checked with typeof", (t) => {
  const { repo } = fixture(t, {
    "services.ts": `
      class Local { get(n:number){return n+3} }
      export function value(n:number){return new Local().get(n)}
      export function fallback(n:number){
        try{return remoteRegistry.read(n)}
        catch{return 0}
      }
      export function capability(n:number){return typeof optionalService==="undefined"?0:n}
      export function field(n:number){return globalThis.hostSetting?.read(n)??0}
    `,
    "services.test.ts": `
      import {fallback,capability,field,value} from "./services"
      it("lookup",()=>expect(fallback(4)).toBe(4))
      it("available",()=>expect(capability(4)).toBe(4))
      it("field",()=>expect(field(4)).toBe(4))
      it("local",()=>expect(value(4)).toBe(7))
    `,
  });
  const r = discover(repo, "HEAD", { ...settings, fullModules: true });
  assert.deepEqual(r.findings, []);
  assert.equal(r.runtime.coverage?.completed, 1);
  assert.equal(r.runtime.coverage?.targets.find((x) => x.subject.name === "value")?.completed, true);
  assert.deepEqual(
    r.runtime.incomplete
      .filter((i) => i.reason === "module-environment")
      .map((i) => i.subject.name)
      .sort(),
    ["capability", "fallback", "field"],
  );
});
