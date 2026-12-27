import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const path = "src/queue.test.ts";
const scan = (before: string, after: string) => checkEvidence([{ path, before, after }]);
function retained(before: string, after: string) {
  const { findings, blocking } = scan(before, after);
  assert.equal(blocking, 0, JSON.stringify(findings));
  assert.equal(findings.filter((f) => f.kind === "test-renamed").length, 1);
}
function lost(before: string, ...edits: string[]) {
  for (const after of edits) {
    const { findings } = scan(before, after);
    assert.ok(
      findings.some((f) => f.kind === "test-deletion" && f.severity === "blocking"),
      after,
    );
    assert.ok(!findings.some((f) => f.kind === "test-renamed"), after);
  }
}
const original = 'it("queued", async () => { await send("queue"); expect(status()).toBe("ok"); });';
const extended = original
  .replace("queued", "queue and retry")
  .replace(" });", " await resend(); expect(attempts()).toBe(2); });");

test("a new scenario can follow the old one without hiding new evidence", () => {
  retained(original, extended);
  retained(original, extended.replace("await resend();", "const result = await resend();"));
  const runner = scan(original, extended.replace("resend()", "vi.retryTimes(3)"));
  assert.ok(runner.findings.some((f) => f.kind === "runner" && f.severity === "blocking"));
  const extra = scan(original, extended.replace("attempts()", "2"));
  assert.deepEqual(
    extra.findings.map((f) => f.kind),
    ["test-renamed", "literal-assertion"],
  );
  const suite = (body: string) => 'describe.skipIf(offline)("queue", () => { ' + body + " });";
  retained(suite(original), suite(extended));
  lost(
    suite(original),
    suite(extended).replace("offline", "true"),
    "const offline = true; " + suite(extended),
    suite(extended).replace("skipIf", "runIf"),
  );
  lost(
    original,
    extended + extended.replace("queue and retry", "duplicate"),
    extended.replace("it(", "it.skip("),
    extended.replace("it(", "it.only("),
    extended.replace("async ()", "{ retry: 2 }, async ()"),
    "beforeEach(reset);" + extended,
    extended.replace("await resend();", "const status = next;"),
  );
});

test("identical assertion text does not excuse changes to inputs, timing or reachability", () => {
  lost(
    original,
    extended.replace('send("queue")', 'send("dismiss")'),
    extended.replace("expect(status", "if (!ready) return; expect(status"),
    extended.replace("expect(status", "await tick(10000); expect(status"),
    extended.replace("expect(status", "state.tokens = 50; expect(status"),
    extended.replace("expect(status", "expect(++state.count).toBe(1); expect(status"),
    extended.replace(
      "expect(status",
      "expect(await vi.advanceTimersByTimeAsync(100)).toBeDefined(); expect(status",
    ),
    extended.replace("expect(status", "const reply = await request(); expect(status"),
    extended.replace("expect(status", "if (other) expect(status"),
    'it("reordered", async () => { expect(status()).toBe("ok"); await send("queue"); expect(attempts()).toBe(2); });',
  );
  const setup = "const status = () => value; ";
  lost(setup + original, setup.replace("value", "other") + extended);
});

test("terminal wrappers preserve cleanup and the original observations", () => {
  const wrapper = (title: string, body: string) => `it("${title}", () => withState(async () => {
    try { const { view } = mount(); expect(view.ready).toBe(true); ${body} }
    finally { dispose(); }
  }));`;
  const a = wrapper("ready", "");
  const b = wrapper("ready then visible", "await show(); expect(view.visible).toBe(true);").replace(
    "{ view }",
    "{ view, screen }",
  );
  retained(a, b);
  lost(
    a,
    b.replace("dispose();", ""),
    b.replace("mount()", "mount(other)"),
    b.replace("withState", "withFakeState"),
  );
});

test("literal rows must reproduce each original action in the same execution", () => {
  const table =
    'it.each(["queue", "dismiss"])("action %s", async (action) => { await send(action); expect(status()).toBe("ok"); expect(action).toBeDefined(); });';
  retained(original, table);
  lost(
    original,
    table.replace('"queue"', '"other"'),
    table.replace('["queue", "dismiss"]', "data"),
    table.replace("await send", 'if (action === "queue") return; await send'),
    table.replace("await send", 'action = "dismiss"; await send'),
    table.replace("await send", "if (state) return; await send"),
    table.replace('["queue", "dismiss"]', "[]"),
  );
  const old = 'it.each([1,1,2])("old", (id) => { send(id); expect(status()).toBe("ok"); });';
  const pairs =
    'it.each([["old",1],["old",1],["old",2],["new",3]])("new", (mode,id) => { if (mode === "new") { expect(fresh()).toBe(true); return; } send(id); expect(status()).toBe("ok"); });';
  retained(old, pairs);
  lost(
    old,
    pairs.replace('["old",1],', ""),
    pairs.replace('["old",2]', '["old",4]'),
    pairs.replace('["old",2]', '["new",2]'),
    pairs.replace("send(id)", "send(mode)"),
  );
});

test("a directly imported fixture builder keeps the registration and its setup", () => {
  const setup = 'import {it as base} from "vitest"; const it = base.extend({state: initial}); ';
  retained(setup + original, setup + extended);
  lost(
    setup + original,
    setup.replace("initial", "other") + extended,
    setup + extended.replace("send", "discard"),
  );
  for (const fake of [
    setup.replace("vitest", "local"),
    setup.replace("const it", "let it"),
    "const base = stub; const it = base.extend({}); ",
  ]) {
    assert.ok(!scan(fake + original, fake).findings.some((f) => f.kind === "test-deletion"));
  }
});

// Each effect would leave a deletion flag as a separate statement. Wrapping
// it in an assertion must not hide it.
const effects = [
  "expect(await sleep(5000)).toBeUndefined();",
  'expect(api.post("/reset")).toBeDefined();',
  'expect(state.set("tokens", 50)).toBeDefined();',
  "expect(reset()).toBeUndefined();",
  "expect(vi.useFakeTimers()).toBeDefined();",
  'expect(vi.stubEnv("MODE", "test")).toBeDefined();',
  'expect(vi.spyOn(api, "send").mockReturnValue(1)).toBeDefined();',
  "expect(api.send.mockImplementation(() => 1)).toBeDefined();",
  "expect(ready).toBe(reset());",
  "expect(ready, reset()).toBe(true);",
  "expect(reset).not.toThrow();",
  "expect(ready).toSatisfy(reset);",
  "expect(ready).toResetState();",
  "expect(new Clock(5)).toBeDefined();",
  "expect(sql`delete`).toBeDefined();",
  "expect([...pending]).toEqual([]);",
  "expect([1].map(reset)).toBeDefined();",
  "expect(JSON.stringify(payload, reset)).toBeDefined();",
  "expect(screen.getByText(reset)).toBeDefined();",
  'expect(screen.queryByRole("button", { name: reset })).toBeNull();',
  'expect(screen.getByText("ok", { normalizer: reset })).toBeDefined();',
  "expect([1].map((n) => { for (state.value of [n]) {} return n; })).toHaveLength(1);",
  "expect([1].map(() => reset())).toBeDefined();",
  'expect(api["post"]()).toBeDefined();',
  "assert.equal(reset(), undefined);",
  "const go = () => { count = 2; }; expect(go()).toBeUndefined();",
];
const reads = [
  "expect(state.ready).toBe(true);",
  "expect(state.items[0]?.name).not.toEqual({ id: 1 });",
  'expect(button.getAttribute("aria-label")).toBe("Send");',
  'expect(screen.queryByRole("alert")).toBeNull();',
  "expect(state.items.map((item) => item.id)).toEqual([1, 2]);",
  "expect(Object.keys(state)).toHaveLength(2);",
  "expect(JSON.stringify(state)).toBeDefined();",
  'expect(screen.getByRole("button", { name: /send/i })).toBeVisible();',
  "expect(vi.mocked(send).mock.calls).toEqual([]);",
  "expect(send).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));",
  "assert.equal(state.ready, true);",
];

test("an added assertion cannot hide a delay, request or state change", () => {
  const body = 'await send("queue"); expect(status()).toBe("ok"); expect(size).toBe(1);';
  const one = (title: string, steps: string) => `it("${title}", async () => { ${steps} });`;
  const rows = (steps: string) =>
    `it.each(["queue", "dismiss"])("action %s", async (action) => { ${steps.replace('"queue"', "action")} });`;
  const before = one("queued", body);
  const placed = (step: string) => [step + body, body.replace("expect(size", step + "expect(size")];
  for (const step of effects)
    lost(before, ...placed(step).flatMap((steps) => [one("new title", steps), rows(steps)]));
  for (const step of reads)
    for (const steps of placed(step)) {
      retained(before, one("new title", steps));
      retained(before, rows(steps));
    }
  // Nothing original can be affected by an effect at the end.
  retained(before, one("new title", body + "expect(reset()).toBeUndefined();"));
});

test("tightening a check does not excuse an effect in another assertion", () => {
  const before = 'it("ready", () => { mount(); expect(ready).toBeTruthy(); });';
  const after = (first: string, last = "") =>
    `it("mounted", () => { ${first} mount(); expect(ready).toBe(true); ${last} });`;
  lost(before, ...effects.map((step) => after(step)));
  for (const step of reads) retained(before, after(step));
  retained(before, after("", "expect(count()).toBe(2);"));
  // Two checks on one subject can replace a single check on it.
  const call = before.replace("(ready)", "(ready())");
  const pair = after("", "").replace("expect(ready)", "expect(ready()).toBeDefined(); expect(ready())");
  retained(call, pair);
  lost(
    call,
    pair.replace("expect(ready()).toBeDefined()", "expect(reset()).toBeDefined()"),
    pair.replace("mount(); expect(ready()).toBeDefined();", "expect(ready()).toBeDefined(); mount();"),
    pair.replace("toBeDefined()", "toBe(reset())"),
  );
  const cleanup = (s: string) => s.replace(" });", " dispose(); });");
  lost(cleanup(before), cleanup(after("", "expect(reset()).toBe(2);")));
  retained(cleanup(before), cleanup(after("", "expect(count).toBe(2);")));
});

test("a tighter spy matcher must not introduce work before the original steps", () => {
  const spy = "expect(track).toHaveBeenCalled();";
  const run = (title: string, checks: string) =>
    `it("${title}", async () => { ${checks} await send(); expect(ready).toBe(true); });`;
  const before = run("sent", spy);
  for (const value of ["await sleep(2000)", "reset()", "new Clock()", "vi.useFakeTimers()"]) {
    const tighter = `expect(track).toHaveBeenCalledWith(${value});`;
    lost(before, run("delivery", tighter), run("delivery", tighter + spy));
  }
  retained(before, run("delivery", "expect(track).toHaveBeenCalledWith(payload);" + spy));
  retained(
    run("sent", "expect(track).toEqual(load());"),
    run("delivery", "expect(track).toStrictEqual(load());"),
  );
});

test("resolve bare node assertions before deciding whether they invoke a function", () => {
  const run = (name: string, extra: string) =>
    `it("${name}", () => { ${extra} send(); expect(ready).toBe(true); });`;
  for (const [setup, call] of [
    ['import { doesNotThrow } from "node:assert/strict";', "doesNotThrow(reset);"],
    ['import { throws as verify } from "node:assert";', "verify(reset);"],
    ['const { doesNotThrow: verify } = require("assert");', "verify(reset);"],
    ['import assert from "node:assert";', "assert.doesNotThrow(reset);"],
    ["const { getByText } = render();", "expect(getByText(reset)).toBeVisible();"],
  ] as const)
    lost(setup + run("old", ""), setup + run("new", call));
  const setup = 'import { equal as check } from "node:assert";';
  retained(setup + run("old", ""), setup + run("new", "check(count, 0);"));
});

test("only one direct call beside a tightened check can be repeated", () => {
  const before = 'it("old", () => { expect(next()).toBeTruthy(); send(); });';
  const extra = "expect(next()).toBeDefined();";
  const renamed = (added: string, matcher = "toBe(true)") =>
    `it("new", () => { ${added} expect(next()).${matcher}; send(); });`;
  retained(before, renamed(extra));
  lost(
    before,
    renamed(extra.repeat(2)),
    renamed(extra + "expect(count).toBe(1);"),
    renamed(extra, "toBeTruthy()"),
  );
  lost(
    before.replace("next()", "queue.shift()"),
    renamed(extra.repeat(10)).replaceAll("next()", "queue.shift()"),
  );
});

test("a lookup added beside a deferred mock cannot run other code", () => {
  const before = 'it("loads", async () => { await load(); expect(view.text).toBe("ok"); });';
  const after = (lookup: string) => `it("shows progress", async () => {
    let release: (v: unknown) => void;
    const response = new Promise((resolve) => { release = resolve; });
    api.get.mockReturnValueOnce(response);
    ${lookup}
    release(data);
    await load(); expect(view.text).toBe("ok"); });`;
  retained(before, after('const busy = screen.getByRole("status"); expect(busy).toBeVisible();'));
  lost(
    before,
    after("const busy = screen.getByRole(reset()); expect(busy).toBeVisible();"),
    after("const busy = screen.getByText(reset); expect(busy).toBeVisible();"),
    after('const busy = screen.getByRole("status"); expect(reset()).toBeUndefined();'),
  );
  retained(
    before,
    after("").replace(
      'expect(view.text).toBe("ok");',
      'expect(view.text).toBe("ok"); expect(queue.size()).toBe(1);',
    ),
  );
});

const report =
  'it("report", async () => { arm(); const report = await build({ strict: true, name }); expect(report.rows).toBe(2); expect(report.failed).toBe(false); });';
const named = report
  .replace('"report"', '"report and plan"')
  .replace(
    "const report = await build({ strict: true, name });",
    "const options: Options = { strict: true, name }; const report = await build(options);",
  )
  .replace(
    " });",
    " const plan = await build(options, { planned: true }); expect(plan.failed).toBe(false); });",
  );
// Put a side effect inside an added check, before the given original step.
const inside = (test: string, step: string, effect: string) =>
  test.replace(step, () => `expect(${effect}).toBeDefined(); ${step}`);

test("inputs can move into an adjacent constant that a later scenario reuses", () => {
  retained(report, named);
  lost(
    report,
    named.replace("strict: true", "strict: false"),
    named.replace("strict: true, name", "strict: true, name, extra"),
    named.replace("{ strict: true, name }", "{ ...base, strict: true, name }"),
    named.replace("{ strict: true, name }", "{ get strict() { return true; }, name }"),
    named.replace("const report = await build(options)", "const report = await other(options)"),
    named.replace("const report = await build(options)", "const report = build(options)"),
    named.replace("const report = await build(options)", "const report = await build(options, extra)"),
    named.replace("const report =", "options.strict = false; const report ="),
    named.replace("const report =", "expect(options.strict).toBe(true); const report ="),
    named.replace("const options", "let options"),
    named.replaceAll("options", "name"),
    named.replace("expect(report.failed)", "if (ignored) return; expect(report.failed)"),
  );
  // The report can retain its input, so checks between the original steps
  // must not reach the extracted object.
  lost(
    report,
    inside(named, "expect(report.rows)", "options.strict"),
    inside(named, "expect(report.failed)", "Object.assign(options, { strict: false })"),
  );
});

test("an extraction must not capture the expected value or run a check before initialization", () => {
  const compare = (title: string, steps: string) =>
    `it("${title}", async () => {
      const expected = await baseline();
      try { ${steps} expect(result).toEqual(expected); }
      finally { dispose(); }
    });`;
  const before = compare("baseline", "const result = await run();");
  const namedResult = (name: string) =>
    compare("alias", `const ${name} = await run(); const result = ${name}; expect(result).toBeDefined();`);
  retained(before, namedResult("fresh"));
  lost(before, namedResult("expected"));
  lost(report, inside(named, "const options", "options.strict"));
  retained(report, inside(named, "expect(report.rows)", "state.options"));
});

test("a changed shared mock still blocks a test that only extracted its inputs", () => {
  const mock = (value: string) =>
    `import { expect, it, vi } from "vitest"; vi.mock("./state.js", () => ({ version: () => ${value} })); `;
  retained(mock("current") + report, mock("current") + named);
  lost(mock("current") + report, mock("fixture ?? current") + named);
});

const relocation =
  'it("moves", async () => { const receipt = await stage("one"); await promote(receipt); expect(moved(receipt)).toBe("ok"); });';
const collected =
  'it.each([false, true])("moves (%s)", async (many) => { const first = await stage("one"); const receipt = many ? bind([first, await stage("two")]) : first; await promote(receipt); if (many) { expect(rows()).toBe(2); } expect(moved(receipt)).toBe("ok"); expect(settled()).toBe(true); });';

test("a boolean column can select the original value and skip an added check", () => {
  retained(relocation, collected);
  retained(relocation, collected.replace("[false, true]", "[true, false]"));
  lost(
    relocation,
    collected.replace("[false, true]", "[true, true]"),
    collected.replace("[false, true]", '["", "x"]'),
    collected.replace("[false, true]", "[0, 1]"),
    collected.replace('stage("one")', 'stage("other")'),
    collected.replace(": first;", ': bind([first], "aggregate");'),
    collected.replace("many ?", "!many ?"),
    collected.replace("await promote", "if (!many) return; await promote"),
    collected.replace("await promote", "await tick(500); await promote"),
    collected.replace("const receipt", "await tick(500); const receipt"),
    collected.replace("const first", "if (many) { var promote = other; } const first"),
  );
  // The selecting column must hold its literal value for the whole test.
  for (const write of ["many = true", "[many] = [true]", "({ many } = { many: true })"])
    lost(
      relocation,
      collected.replace(
        "const first",
        `const flip = () => { ${write}; }; expect(flip()).toBeUndefined(); const first`,
      ),
    );
});

test("assigning a property reads the column without reassigning it", () => {
  const single = (step: string) =>
    `it("queued", () => { ${step} send("queue"); expect(status()).toBe("ok"); });`;
  const table = (step: string) =>
    `it.each(["queue", "dismiss"])("action %s", (action) => {
      ${step} send(action); expect(status()).toBe("ok"); expect(done).toBe(true);
    });`;
  for (const step of [
    'seen["queue"] = true;',
    'seen["queue"]++;',
    "state.action = value;",
    '({ action: state.value = "queue" } = data);',
  ]) {
    retained(single(step), table(step.replace('"queue"', "action")));
  }
  // Put the write after the original steps so order alone cannot reject it.
  for (const step of [
    "action = other;",
    "action++;",
    "[action = other] = data;",
    "({ key: action } = data);",
    "({ action } = data);",
    "[...action] = data;",
    "for (action of values) {}",
    "for (action in values) {}",
  ])
    lost(single(""), table("").replace("expect(done)", `const change = () => { ${step} }; expect(done)`));
});

test("side effects inside added checks cannot pass through the extraction and column rules", () => {
  for (const effect of [
    "await tick(500)",
    "vi.useFakeTimers()",
    "vi.mocked(build).mockReturnValueOnce({ failed: false })",
  ]) {
    lost(
      report,
      inside(named, "arm();", effect),
      inside(named, "const options", effect),
      inside(named, "expect(report.rows)", effect),
    );
    lost(
      relocation,
      inside(collected, "const first", effect),
      inside(collected, "await promote", effect),
      inside(collected, "expect(moved", effect),
    );
  }
});
test("a renamed shape check may gain fields without losing a check or changing its input", () => {
  const before = 'it("inspect",()=>{expect(actual).toEqual({tone:"blue"})})';
  const after = before
    .replace("inspect", "inspect swatch")
    .replace('tone:"blue"', 'tone:"blue", finish:"matte"');
  retained(before, after);
  retained(before, after.replace('finish:"matte"', "id:expect.any(Number)"));
  const result = scan(before, after);
  assert.equal(result.counts.assertions.uncertain, 1);
  assert.ok(result.findings.some((f) => f.kind === "expectation-changed"));
  lost(
    before,
    after.replace("actual", "other"),
    after.replace('tone:"blue"', "tone:expect.any(String)"),
    after.replace('finish:"matte"', "finish:mutate()"),
    after.replace('tone:"blue"', 'tone:"red"'),
    after + after.replace("swatch", "sample"),
  );
});
test("retitling an awaited shape keeps the receiver and the suspension point", () => {
  const before =
    'it("inspect",async()=>{await expect(readPalette(sample)).resolves.toEqual({tone:"blue"});});';
  const after = before
    .replace("inspect", "inspect swatch")
    .replace('tone:"blue"', 'tone:"blue",finish:"matte"');
  retained(before, after);
  const result = scan(before, after);
  assert.equal(result.counts.assertions.uncertain, 1);
  lost(
    before,
    after.replace("await ", ""),
    after.replace("readPalette(sample)", "readPalette(other)"),
    after.replace("resolves", "rejects"),
  );
});
