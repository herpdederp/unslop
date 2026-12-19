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
