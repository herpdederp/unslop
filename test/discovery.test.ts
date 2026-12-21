import assert from "node:assert/strict";
import test from "node:test";
import { discover } from "../src/discovery/scan.js";
import { engines, readReceipt, type Settings } from "../src/discovery/model.js";
import { execute } from "../src/discovery/execute.js";
import { verifyModules, pairTest } from "../src/discovery/verify.js";
import { fixture } from "./review-fixture.js";

const config: Omit<Settings, "head"> = {
  scope: ["src"],
  engines: [...engines],
  cases: 28,
  execute: true,
  maxFunctions: 2000,
  seed: 42,
  timeoutMs: 500,
};
const tree = {
  "src/operations.ts": `
  type Data={red:number;green:number;blue:number;alpha:number};
  export function copy(c:Data){return {red:c.red,green:c.green,blue:c.blue,alpha:c.blue}}
  export function scale(n:number):number{return n*2}
  export function normalizeCity(x:string){return x+"x"}
  export function latestRow(records:{id:string}[]){return records[0]?.id??""}
  export function compareNumbers(a:number,b:number){return a===b?0:1}
  export function reducer(state:"active"|"closed",action:"close"|"open"):string{
    if(action==="open")return "active";
    return state==="closed"?"oops":"closed";
  }
  let last:string|undefined;
  export function lookup(key:string){return last??=key}
  export function destination(page:string,workspaceId?:string){return workspaceId?page+"#"+workspaceId:page}
  export function withContext(url:string,orgId:string){return orgId?\`\${url}?team=\${encodeURIComponent(orgId)}\`:url}
 `,
  "src/links.ts": `
 import {withContext as scoped,destination as next,scale as double} from "@/operations";
 export function cards(orgId:string){
    return [{href:scoped("/a",orgId)},{href:scoped("/b",orgId)},{href:"/a"}]
 }
 export function pages(workspaceId:string){return [next("/a",workspaceId),next("/b")]}
 export function divide(n:number):number{return double(1)/n}
 export function badOutput(n:number):number{return [1,2][n] as number}
 export function scale(n:number):number{return n<0?-n:n*2}
 `,
  "src/app/(group)/a/page.ts": `export function display(searchParams:{team?:string}){return searchParams.team}`,
  "src/ignored.test.ts": "export function testDivide(n:number):number{return n/0}",
  "other/ignored.ts": "export function always(n:number):number{return n/0}",
};

test("a sealed commit yields first-party examples from all six engines without model or test input", (t) => {
  const { repo, base, write } = fixture(t, tree);
  write("src/links.ts", "throw new Error('dirty')");
  const result = discover(repo, "HEAD", config);
  assert.equal(result.settings.head, base);
  assert.equal(result.scope.files, 3);
  assert.deepEqual(result.scope.parseErrors, []);
  assert.deepEqual(result.runtime.incomplete, []);
  assert.equal(result.modelCalls, 0);
  assert.ok(result.runtime.repeated > 0);
  const rules = result.findings.map((f) => f.rule).sort();
  assert.deepEqual(
    rules,
    [
      "duplicate-field-source",
      "context-not-forwarded",
      "missing-route-context",
      "non-finite",
      "return-shape",
      "not-idempotent",
      "inconsistent-comparator",
      "order-sensitive",
      "state-domain",
      "prior-call-changes-result",
      "implementations-disagree",
    ].sort(),
  );
  assert.ok(result.stats.every((s) => s.checks && s.status === "ran" && s.findings));
  assert.ok(
    result.findings.every(
      (f) => f.evidence === (["invariant", "flow"].includes(f.engine) ? "pattern" : "repeated"),
    ),
  );
  assert.deepEqual(discover(repo, base, config), result);
  assert.deepEqual(readReceipt(JSON.parse(JSON.stringify(result))), result);
  assert.throws(() => readReceipt({ ...result, findings: [] }), /edited-discovery/);
  const planned = discover(repo, base, { ...config, execute: false });
  assert.equal(planned.runtime.repeated, 0);
  assert.ok(planned.findings.every((f) => f.evidence === "pattern"));
  assert.equal(planned.stats.filter((s) => s.status === "planned").length, 4);
});
test("consistent counterparts, excluded dependencies, and malformed source are not findings", (t) => {
  const { repo } = fixture(t, {
    ...tree,
    "src/operations.ts": tree["src/operations.ts"]
      .replace("alpha:c.blue", "alpha:c.alpha")
      .replace('x+"x"', "x.trim()")
      .replace("records[0]", "records.slice().sort((a,b)=>a.id.localeCompare(b.id))[0]")
      .replace("a===b?0:1", "a-b")
      .replace('"oops"', '"closed"')
      .replace("last??=key", "last=key"),
    "src/links.ts": tree["src/links.ts"]
      .replace('href:"/a"', 'href:scoped("/a",orgId)')
      .replace('next("/b")', 'next("/b",workspaceId)')
      .replace("double(1)/n", "double(1)/(n||1)")
      .replace("[n] as number", "[n]??0")
      .replace("n<0?-n:n*2", "n+n"),
    "src/no.ts": `import {fn} from "external";export function external(x:string){return fn(x)}
    export function clock(x:number){return Date.now()+x}
    export function read(x:number){return process.env[x]}`,
    "src/broken.ts": "export function f(x::number){return x/0}",
  });
  const result = discover(repo, "HEAD", config);
  assert.deepEqual(result.scope.parseErrors, ["src/broken.ts"]);
  assert.deepEqual(result.findings, []);
  assert.ok(result.runtime.exclusions["external-or-unresolved"]! >= 2);
  assert.ok(result.stats.every((s) => s.subjects > 0));
});
test("isolated execution reports a timeout, missing globals and unstable results without promoting them", () => {
  const run = (source: string) => ({ source, scenarios: [{ mode: "single" as const, calls: [[0]] }] });
  const results = execute(
    [
      run("return ()=>{while(true){}}"),
      run("return ()=>typeof process+typeof require+typeof fetch"),
      run("return ()=>Math.random()"),
    ],
    100,
  );
  assert.deepEqual(results, [
    { failure: "timeout" },
    { results: [[{ kind: "return", value: "undefinedundefinedundefined" }]] },
    { failure: "unstable" },
  ]);
});

test("state compares overlapping calls with both serial schedules and retries after failure", (t) => {
  const { repo } = fixture(t, {
    "src/state.ts": `
    let pending="";
    export async function submit(key:string){pending=key;await Promise.resolve();return pending}
    let pending2="";
    export async function correct(key:string){pending2=key;const reply=pending2;await Promise.resolve();return reply}
    let corrupt=false;
    export function update(n:number){
       if(n===0){corrupt=true;throw new Error("rejected")}
       return corrupt?-n:n
    }
    export function canTransition(previous:"open"|"closed",event:"close"|"open"){return previous!==event}
    export async function waiting(n:number){return new Promise<number>(()=>{})}
 `,
  });
  const r = discover(repo, "HEAD", { ...config, engines: ["state", "property"] });
  assert.deepEqual(
    r.findings.map((f) => [f.subject.name, f.rule]),
    [
      ["submit", "non-serializable-result"],
      ["update", "state-after-failure"],
    ],
  );
  assert.ok(
    r.runtime.incomplete.some((x) => x.subject.name === "waiting" && x.reason === "pending-or-incomplete"),
  );
});
test("literal test expectations transfer to equivalent signatures only when the owning implementation agrees", (t) => {
  const { repo } = fixture(t, {
    "src/a.ts": 'export function decode(x:string):number{return x.startsWith("sign-")?7:x.length}',
    "src/b.ts": "export function decode(x:string):number{return x.length+0}",
    "src/a.test.ts": `
      import {decode as read} from "./a.js";
      import {test,expect} from "vitest";
      throw new Error("must never execute tests");
      test.skip("not evidence",()=>expect(read("ignore")).toBe(12));
      test("example",()=>expect(read("sign-427")).toBe(7))
   `,
  });
  const r = discover(repo, "HEAD", { ...config, examples: true });
  assert.equal(r.scope.examples?.assertions, 1);
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0]?.rule, "implementations-disagree");
  assert.equal(r.findings[0]?.priority, 96);
  const paired = verifyModules(r, repo, process.cwd());
  assert.equal(
    paired.checks[0]?.verdict,
    "disagreement-reproduced",
    JSON.stringify(paired.checks[0]?.observation),
  );
  assert.equal(paired.invocations, 2);
  assert.equal(paired.report, r.fingerprint);
  assert.equal(pairTest({ ...r.findings[0]!, priority: 55 }), undefined);
  assert.equal(
    pairTest({ ...r.findings[0]!, subject: { ...r.findings[0]!.subject, name: "bad();" } }),
    undefined,
  );
  assert.match(JSON.stringify(r.findings[0]?.witness), /src\/a.test.ts/);
  const noExamples = discover(repo, "HEAD", { ...config, examples: false });
  assert.equal(noExamples.findings.length, 0);
});

test("isolates missing union variants, switches off other rules and respects scope", (t) => {
  const { repo, write, commit } = fixture(t, {
    "src/stages.ts": `export function next(state:"A"|"B"|"C"|"D"|"E"){
       switch(state){case "A":return 1;case "B":return 2;case "C":return 3;case "D":return 4;default:throw new Error("unknown")}
    }`,
    "src/test-only.test.ts": "export const words=42",
  });
  const options = { ...config, engines: ["invariant" as const], execute: false };
  const r = discover(repo, "HEAD", options);
  assert.deepEqual(
    r.findings.map((x) => x.rule),
    ["unhandled-variant"],
  );
  assert.equal(r.stats.filter((x) => x.status === "disabled").length, 5);
  assert.equal(r.runtime.selected, 0);
  assert.throws(() => discover(repo, "HEAD", { ...options, scope: ["missing"] }), /no-production-source/);
  write(
    "src/stages.ts",
    'export function next(state:"A"|"B"|"C"|"D"|"E"){switch(state){case "A":case "B":case "C":case "D":case "E":return 1}}',
  );
  assert.equal(discover(repo, commit(), options).findings.length, 0);
});
test("mocked expectations, explicitly tested nonfinite sentinels and private conventions stay out of priorities", (t) => {
  const { repo } = fixture(t, {
    "src/records.ts":
      "export function serialize(x:string){return x.trim()} export function numberFrom(x:string):number{return Number(x)}",
    "src/records.test.ts": `import {serialize,numberFrom} from "./records"
       import {it,expect} from "vitest";
       it("record",()=>expect(serialize("  record ")).toBe("record"));
       it("sentinel",()=>expect(numberFrom("unknown")).toBeNaN())`,
    "src/legacy.ts": 'function serialize(x:string){return x.startsWith("  ")?x:x.trim()}',
    "src/mocked.test.ts": `import {serialize} from "./records"
       import {it,expect,vi} from "vitest";
       vi.mock("./records");
       it("mock",()=>expect(serialize("other")).toBe("mocked"));`,
  });
  const r = discover(repo, "HEAD", { ...config, examples: true });
  assert.equal(r.scope.examples?.assertions, 1);
  assert.deepEqual(
    r.findings.filter((x) => x.priority >= 80),
    [],
  );
  assert.ok(r.findings.some((x) => x.rule === "implementations-disagree"));
  assert.ok(r.findings.every((x) => x.rule !== "test-example-disagrees"));
});
test("full route checks use two contexts, constants and spreads, and require a positive control", (t) => {
  const { repo } = fixture(t, {
    "src/view.ts": `
   const link=(url:string,org:string)=>\`\${url}?tenant=\${org}\`;
   export function cards(options:{show:boolean},org:string=""){
      if(options.show)return {href:"/billing"};
      return {href:link("/a",org),secondary:{href:link("/b",org)}};
   }`,
    "src/app/billing/page.ts": "export const page=(searchParams:{tenant?:string})=>searchParams.tenant;",
    "src/view.test.ts": `import {cards} from "./view"
     import {it} from "vitest";
     const base={show:false};
     it("example",()=>{cards(base);cards({...base,show:true})})`,
  });
  const run = discover(repo, "HEAD", { ...config, engines: ["flow"], examples: true });
  assert.equal(run.findings[0]?.rule, "missing-route-context");
  const result = verifyModules(run, repo, process.cwd());
  assert.equal(
    result.checks[0]?.verdict,
    "missing-context-reproduced",
    JSON.stringify(result.checks[0]?.observation),
  );
  assert.equal(result.invocations, 2);
});
test("does not claim errors from maps whose setup was outside the extracted declarations", (t) => {
  const { repo } = fixture(t, {
    "src/lookup.ts": `
     const index=new Map<string,number>();
     for (const item of ["ok","yes"])index.set(item,item.length);
     export function resolve(key:string){return index.get(key)}
     const cache=new Map<string,number>();
     function populate(){cache.set("ok",2)}
     populate();
     export function read(key:string){return cache.get(key)}
     const ready=new Map([["ok",2]]);
     export function get(key:string){return ready.get(key)}`,
    "src/lookup.test.ts": `
     import {resolve,read,get} from "./lookup";
     import {it,expect} from "vitest";
     it("keys",()=>{expect(resolve("ok")).toBe(2);expect(read("ok")).toBe(2);expect(get("ok")).toBe(2)})`,
  });
  const result = discover(repo, "HEAD", { ...config, examples: true });
  assert.equal(result.runtime.exclusions["module-initialization"], 2);
  assert.ok(result.runtime.selected > 0);
  assert.equal(result.findings.length, 0);
});
