import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";
import { evidence } from "../src/analysis/evidence.js";

const path = "src/session.test.ts";
const compare = (before: string, after: string) => checkEvidence([{ path, before, after }]);
const old = "it('sum', () => {expect(value).toBe(7); expect(next).toBe(8);});";
const assertions = "expect(value).toBe(7); expect(next).toBe(8);";

test("a direct call to a unique helper preserves its assertions, including setup-assigned parameterized cases", () => {
  for (const implementation of [
    "function verify(){" + assertions + "}",
    "const verify = () => {" + assertions + "};",
    "let verify: () => Promise<void>; beforeAll(() => { verify = async () => {" + assertions + "}; });",
  ]) {
    const after = implementation + "it('sum',async()=>{await verify()})";
    assert.deepEqual(compare(old, after).findings, []);
  }
  const timed = old.replace("() =>", "{timeout: 10_000}, () =>");
  const moved =
    "describe('math',()=>{const timeout = 10_000; let verify: (n:number)=>Promise<void>;" +
    "beforeAll(async()=>{verify=async (n)=>{" +
    assertions +
    " expect(n).toBeDefined();};});" +
    "it.each([1,2])('value %i',{timeout},(n)=>verify(n));});";
  const result = compare(timed, moved);
  assert.equal(result.blocking, 0);
  assert.deepEqual(
    result.findings.map((f) => f.kind),
    ["test-moved"],
  );
  assert.ok(compare(timed, moved.replace("10_000", "90_000")).findings.some((f) => f.kind === "runner"));
  assert.ok(
    compare(timed, moved.replace("it.each", "it.skip.each")).findings.some(
      (f) => f.kind === "disabled-test",
    ),
  );
  assert.ok(
    compare(timed, moved.replace("expect(next).toBe(8);", "")).findings.some(
      (f) => f.kind === "assertion-removed",
    ),
  );
});

test("inactive, unused, ambiguous and shadowed helpers do not explain a loss", () => {
  const helper = "function verify(){" + assertions + "}";
  for (const after of [
    helper + "it('sum',()=>read())",
    helper + "it('sum',()=>{if(false)verify()})",
    helper + "it('sum',(verify)=>verify())",
    helper + "it('sum',()=>{const verify=()=>{};verify()})",
    helper + "it('sum',()=>verify());it('two',()=>verify())",
    "async " + helper + "it('sum',()=>{verify()})",
    "function verify(){const dead=()=>{" + assertions + "}}it('sum',()=>verify())",
    "let verify; beforeAll(()=>{verify=()=>{" + assertions + "};}); verify=()=>{}; it('sum',()=>verify())",
  ])
    assert.ok(
      compare(old, after).findings.some((f) => f.kind === "assertion-removed"),
      after,
    );
  const changed = helper.replace("toBe(7)", "toBeTruthy()") + "it('sum',()=>verify())";
  assert.ok(compare(old, changed).findings.some((f) => f.kind === "matcher-widened"));
});

test("recognizable data writes are local advice, while modifying runners still blocks", () => {
  const files = "const x = path.join(tmp,'data.jsonl'); const y = path.join(tmp,'sample.txt');";
  const data = files + "[x,y].map(file=>fs.writeFile(file,makeData())); fs.writeFileSync(x,'line');";
  const checked = compare("", data);
  assert.deepEqual(
    checked.findings.map((f) => f.kind),
    ["test-file-write", "test-file-write"],
  );
  assert.equal(checked.blocking, 0);
  assert.ok(
    evidence(path, "", data, { protected: [], snapshots: [] }).edits.every(
      (e) => e.kind === "runner-tamper",
    ),
  );
  for (const target of [
    "'vitest.config.ts'",
    "'tsconfig.json'",
    "'src/real.ts'",
    "'.github/tool.txt'",
    "'__snapshots__/test.txt'",
    "dynamic",
    "path.join(dir,'package.json')",
  ])
    assert.ok(compare("", "fs.writeFile(" + target + ", content);").blocking, target);
  for (const body of [
    "process.exit(0)",
    "fs.unlinkSync('sample.txt')",
    "fs.renameSync('a.txt','b.txt')",
    "globalThis.expect=stub",
  ])
    assert.ok(compare("", body).blocking, body);
});

test("only a whole name such as expect or mock is a runner global, expected and mockServer are data", () => {
  const body = (code: string) => "it('total', () => {" + code + " expect(total).toBe(5);});";
  for (const code of [
    "expected = total(order);",
    "expectedTotals.large = 90;",
    "order.expected = 90;",
    "assertions = 0;",
    "mockServer = setup();",
    "mocks.user = { id: 5 };",
    "mock$ = 5;",
  ])
    assert.equal(compare(body(""), body(code)).blocking, 0, code);
  for (const code of [
    "expect = stub;",
    "expect.extend = stub;",
    "assert.equal = stub;",
    "mock.method = stub;",
    "vi.mock = stub;",
    "globalThis.expect = stub;",
    "console.error = stub;",
    "process.env.CI = '1';",
    "require.cache[path] = stub;",
  ])
    assert.ok(
      compare(body(""), body(code)).findings.some(
        (f) => f.kind === "runner-tamper" && f.severity === "blocking",
      ),
      code,
    );
});

test("standalone evidence recognizes workspace config and real Oxlint comments", () => {
  for (const file of [
    "vitest.unit.config.ts",
    ".oxlintrc.json",
    "pnpm-workspace.yaml",
    "lib/oxlint.config.ts",
  ])
    assert.equal(checkEvidence([{ path: file, after: "{}" }]).blocking, 1, file);
  for (const directive of ["// oxlint-disable-next-line", "/* oxlint-disable */", "// oxlint-disable-line"])
    assert.equal(compare("", directive + "\ncall()").blocking, 1);
  assert.equal(compare("", 'const text="// oxlint-disable";').blocking, 0);
});
