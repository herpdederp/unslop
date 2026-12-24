import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { behavior } from "../src/review/behavior.js";
import { focusOf, planFaults } from "../src/review/faults.js";
import { project } from "../src/review/project.js";
import { fixture } from "./review-fixture.js";

type Change = { path: string; from: string; to: string; line: number };
type Version = { path: string; before: string | undefined; after: string | undefined }[];
type Listed = {
  id: number;
  path: string;
  line: number;
  function: string;
  kind: string;
  code: string;
  status?: string;
  changes: Change[];
};
const script = resolve("scripts/changed-operations.mjs");
const {
  listOperations,
  operations,
}: {
  listOperations(versions: Version[]): Listed[];
  operations(path: string, text: string): Pick<Listed, "line" | "code" | "changes">[];
} = await import(pathToFileURL(script).href);
const path = "src/a.ts";
const list = (before: string, ...after: string[]): Listed[] =>
  listOperations(after.map((text) => [{ path, before, after: text }]));
const brief = (rows: Listed[]) => rows.map((o) => [o.status, o.kind, o.code]);
const edits = (o: Listed | undefined) => o?.changes.map((c) => c.from + " => " + c.to);

const original = `export function invoice(subtotal: number) {
  const discount = subtotal >= 100 ? subtotal * 0.1 : 0;
  return subtotal - discount;
}
`;
const extracted = (rule: string) => `export function invoice(subtotal: number) {
  return subtotal - discountFor(subtotal);
}
const discountFor = (subtotal: number) => (${rule} ? subtotal * 0.1 : 0);
`;

test("an extracted rule is listed with a change for the limit and for each side of it", () => {
  const [moved, ...others] = list(original, extracted("subtotal >= 100"));
  assert.equal(others.length, 0);
  assert.deepEqual(
    [moved?.status, moved?.function, moved?.line, moved?.kind],
    ["moved", "invoice", 2, "ordered comparison"],
  );
  assert.deepEqual(moved?.changes, [
    { path, from: "subtotal >= 100", to: "subtotal > 100", line: 2 },
    { path, from: "subtotal >= 100", to: "subtotal === 100", line: 2 },
    { path, from: "subtotal >= 100", to: "true", line: 2 },
  ]);
  assert.deepEqual(brief(list(original, extracted("subtotal > 100"))), [
    ["changed", "ordered comparison", "subtotal >= 100"],
  ]);
  assert.deepEqual(edits(list("export const big = (n) => n > 3;", "export const big = () => true;")[0]), [
    "n > 3 => n >= 3",
    "n > 3 => n !== 3",
    "n > 3 => false",
  ]);
});

test("several versions share one list that does not say where an operation came from", () => {
  const rows = list(original, extracted("subtotal >= 100"), extracted("subtotal > 100"));
  assert.deepEqual(brief(rows), [[undefined, "ordered comparison", "subtotal >= 100"]]);
  const both = "export function f(a, b) { if (a) return 1; if (b === 2) return 3; return 4; }";
  const twins = list(both, both.replace("if (a)", "if (!a)"), both.replace("b === 2", "b == 2"));
  assert.deepEqual(
    twins.map((o) => [o.id, o.code]),
    [
      [1, "a"],
      [2, "b === 2"],
    ],
  );
});

test("formatting, comments, types and a function moved to another file change nothing", () => {
  const before = `export function f(a: string, b?: number) {
  // Skip blanks.
  if ((a as string) === 'x' && (b! > 2)) { return g<string>(a, "y"); }
  return h({ a, b: b }, function (this: Window, x) { return x.id; });
}`;
  const after = `export function f(a, b) {
  if (a === "x" && b > 2)
    return g(a, 'y');
  return h({ a: a, b }, (x) => x.id);
}`;
  assert.deepEqual(list(before, after), []);
  const move = [
    { path, before, after: undefined },
    { path: "src/b.ts", before: undefined, after: before },
  ];
  assert.deepEqual(listOperations([move]), []);
});

test("each part of a condition gets a change that drops it", () => {
  const code = `export function cost(user, total) {
  if (!user || (user.country !== "US" && total < 50)) return 9;
  return 5;
}`;
  const [guard, ...others] = list(code, code.replace("return 9", "return 8"));
  assert.equal(others.length, 0);
  assert.equal(guard?.kind, "ordered comparison");
  const whole = '!user || (user.country !== "US" && total < 50)';
  assert.deepEqual(edits(guard), [
    "total < 50 => total <= 50",
    "total < 50 => total !== 50",
    whole + ' => (user.country !== "US" && total < 50)',
    'user.country !== "US" && total < 50 => total < 50',
    'user.country !== "US" && total < 50 => user.country !== "US"',
    whole + " => false",
    whole + " => true",
  ]);
  const fallback = "export const name = (user) => user.name ?? {};";
  assert.deepEqual(edits(list(fallback, "export const name = (user) => user.name;")[0]), [
    "user.name ?? {} => ({})",
    "user.name ?? {} => user.name",
  ]);
  const pick = `export function price(plan) {
  switch (plan) {
    case "free": return 0;
    case "team": return 20;
    default: return 5;
  }
}`;
  const [choice] = list(pick, pick.replace("return 20", "return 25"));
  assert.deepEqual([choice?.kind, choice?.code], ["condition with several parts", "switch (plan)"]);
  assert.deepEqual(edits(choice), ['"free" => Symbol()', '"team" => Symbol()']);
});

test("a lost await, negation, async or branch counts as a change", () => {
  for (const [before, after, code] of [
    ["await save(a, b);", "save(a, b);", "save(a, b)"],
    ["return !valid(a);", "return valid(a);", "!valid(a)"],
    ["run(async () => go(a));", "run(() => go(a));", "run(async () => go(a))"],
    ["return a?.trim();", "return a.trim();", "a?.trim()"],
    ["if (a) return true; stop();", "if (a) return false; stop();", "a"],
    ["return a ? 1 : 2;", "return a ? 2 : 1;", "a"],
    ["send(b, a ? 1 : 2);", "send(b, !(a ? 1 : 2));", "send(b, a ? 1 : 2)"],
  ] as const) {
    const wrap = (body: string) => `async function f(a, b) { ${body} }`;
    const [first] = list(wrap(before), wrap(after));
    assert.deepEqual([first?.status, first?.code], ["changed", code], before);
  }
});

test("calls that cross a control-flow boundary are moves even in the same call order", () => {
  for (const [before, after] of [
    ["if (ok) { log(); send(); }", "if (ok) { log(); } send();"],
    ["if (ok) { log(); send(); } else { skip(); }", "if (ok) { log(); } else { send(); skip(); }"],
    ["if (a) { log(); send(); } if (b) skip();", "if (a) log(); if (b) { send(); skip(); }"],
    ["while (ok) { log(); send(); }", "while (ok) log(); send();"],
    [
      "switch (k) { case 1: send(); break; case 2: break; }",
      "switch (k) { case 1: break; case 2: send(); break; }",
    ],
    [
      "switch (k) { case 1: log(); send(); break; default: skip(); }",
      "switch (k) { case 1: log(); break; default: send(); skip(); }",
    ],
  ] as const) {
    const wrap = (body: string) => `function f() { ${body} }`;
    assert.deepEqual(brief(list(wrap(before), wrap(after))), [["moved", "call", "send()"]], before);
  }
  assert.deepEqual(list("if (ok) send();", "if ((ok as boolean)) { send(); }"), []);
  const guard = "if (ok) { log(); send(); }";
  assert.deepEqual(brief(list(guard, guard.replace("ok", "ready"))), [["changed", "condition", "ok"]]);
});

test("moving a call between exception paths or out of a callback changes when it runs", () => {
  for (const [before, after] of [
    ["try { send(); } catch {}", "try {} catch { send(); }"],
    ["try { log(); send(); } finally { stop(); }", "try { log(); } finally { send(); stop(); }"],
    ["try { log(); } catch { send(); }", "try { log(); } catch {} send();"],
    ["items.forEach(item => { log(); send(); });", "items.forEach(item => { log(); }); send();"],
    ["if (ok) { ready(() => { send(); }); }", "if (ok) { ready(() => {}); } send();"],
    ["ready(() => { send(); }, () => {});", "ready(() => {}, () => { send(); });"],
  ] as const) {
    const wrap = (body: string) => `function f() { ${body} }`;
    assert.deepEqual(brief(list(wrap(before), wrap(after))), [["moved", "call", "send()"]], before);
  }
  assert.deepEqual(list("ready(function () { send(); });", "ready((() => { send(); }));"), []);
});

test("handlers and calls inside JSX move when the condition around them changes", () => {
  const page = (inside: string, outside = "") =>
    `const A = () => <p>{ok && <div><X />${inside}</div>}${outside}</p>;`;
  const rows = (before: string, after: string) =>
    brief(listOperations([[{ path: "src/a.tsx", before, after }]]));
  assert.deepEqual(rows(page("<B a={get(1)} />"), page("<B a={get(2)} />")), [
    ["changed", "call", "get(1)"],
  ]);
  const handler = "<B onClick={() => { send(); }} />";
  for (const after of [page("", handler), page(handler.replace("onClick", "onBlur"))])
    assert.deepEqual(rows(page(handler), after), [["moved", "call", "send()"]]);
  assert.deepEqual(rows(page("<B a={get()} />"), page("", "<B a={get()} />")), [
    ["moved", "call", "get()"],
  ]);
  assert.deepEqual(rows(page(handler), page(handler.replace("()", "(event)"))), []);
  assert.deepEqual(brief(list("x ??= get();", "x = get();")), [["moved", "call", "get()"]]);

  const set = "x.onload = () => { send(); };";
  const [moved, ...others] = list(`if (ok) { log(); ${set} }`, `if (ok) { log(); } ${set}`);
  assert.deepEqual([moved?.status, moved?.code, others], ["moved", "send()", []]);
  // A named helper runs where it's called, and a function called right where it's written runs in place.
  const helper = "const go = () => { send(); };";
  assert.deepEqual(list(`if (ok) { ${helper} go(); }`, `${helper} if (ok) { go(); }`), []);
  assert.deepEqual(list("log(); send();", "log(); (() => { send(); })();"), []);
});

test("a new early exit lists the first operation it can skip", () => {
  const loop = (body: string) => `for (const x of xs) { ${body} }`;
  for (const [before, after, code] of [
    ["log(); send(); more();", "log(); if (!ok) return; send(); more();", "send()"],
    ["log(); send(); more();", "log(); if (!ok) { warn(); throw 1; } send(); more();", "send()"],
    ["if (ok) { log(); } send();", "if (ok) { log(); if (a) return; } send();", "send()"],
    [loop("log(); send();"), loop("log(); if (!ok) continue; send();"), "send()"],
    // An exit at the end of a loop decides how often it runs. A continue there does nothing.
    [loop("send();"), loop("send(); if (ok) break;"), "xs"],
    [loop("send();"), loop("send(); if (ok) return;"), "xs"],
    [loop("send();") + " more();", loop("send(); if (ok) continue;") + " more();", undefined],
    [loop("send();") + " more();", loop("send(); if (ok) return;") + " more();", "more()"],
    [
      "switch (k) { case 1: log(); } send();",
      "switch (k) { case 1: log(); if (ok) break; } send();",
      undefined,
    ],
    // An exit that replaces another is listed already.
    ["if (!ok) return; send();", "if (!ready) return; send();", "!ok"],
    ["if (!ok) return; if (!a) return; send();", "if (!ok || !a) return; send();", "!ok,!a"],
  ] as const) {
    const wrap = (body: string) => `function f() { ${body} }`;
    const codes = list(wrap(before), wrap(after)).map((o) => o.code);
    assert.equal(codes.join() || undefined, code, after);
  }
});

test("an early exit skips only operations on the path that would have continued", () => {
  for (const [body, jump, expected] of [
    ["try { prepare(); HERE } finally { cleanup(); } commit();", "return", "commit()"],
    ["try { prepare(); HERE } finally { cleanup(); }", "return", undefined],
    ["if (ok) { try { prepare(); HERE } finally { cleanup(); } return 1; } commit();", "return", undefined],
    ["if (ok) { prepare(); HERE return save(); } commit();", "return", "save()"],
    ["try { prepare(); HERE } finally { cleanup(); return; } commit();", "return", undefined],
    ["try { prepare(); HERE } catch (e) { record(e); } commit();", "return", "commit()"],
    ["if (ok) { prepare(); HERE } else { record(); } commit();", "return", "commit()"],
    ["try { HERE save(); } catch (e) { record(e); } commit();", "throw err", "save()"],
    ["try { prepare(); HERE } catch (e) { record(e); } commit();", "throw err", undefined],
    ["try { prepare(); } catch (e) { HERE } finally { cleanup(); } commit();", "throw e", "commit()"],
    ["switch (k) { case 0: prepare(); HERE case 1: save(); break; }", "break", "save()"],
    ["switch (k) { case 0: prepare(); HERE break; case 1: save(); }", "break", undefined],
    ["outer: { if (ok) { prepare(); HERE } save(); } commit();", "break outer", "save()"],
    ["outer: { if (ok) { prepare(); HERE } } commit();", "break outer", undefined],
    [
      "for (const x of xs) { try { prepare(); HERE } catch { warn(); } finally { tick(); } save(x); }",
      "continue",
      "save(x)",
    ],
  ] as const) {
    const wrap = (edit: string) => `function run(stop) { ${body.replace("HERE", edit)} }`;
    assert.deepEqual(
      brief(list(wrap(""), wrap(`if (stop) ${jump};`))),
      expected ? [["moved", "call", expected]] : [],
      body,
    );
  }
});

test("a lost return, throw or rethrow counts as a change", () => {
  const wrap = (body: string) => `function f(a) { ${body} }`;
  for (const [before, after, code] of [
    ["return save(a);", "save(a);", "save(a)"],
    ["throw new Error(a);", "return new Error(a);", "new Error(a)"],
    ["try { go(); } catch (e) { log(e); throw e; }", "try { go(); } catch (e) { log(e); }", "throw e;"],
    ["if (a) throw a; go();", "go();", "a"],
    ["save(a);", "void save(a);", undefined],
    ["return save(a);", "const saved = save(a); return saved;", undefined],
  ] as const) {
    const codes = list(wrap(before), wrap(after)).map((o) => o.code);
    assert.equal(codes.join() || undefined, code, before);
  }
});

test("discarding a call result changes the operation, but returning it through a local does not", () => {
  const wrap = (body: string) => `async function f() { ${body} }`;
  const before = wrap("return save();");
  for (const body of [
    "return void save();",
    "const saved = save(); return false;",
    "const saved = save();",
  ])
    assert.deepEqual(brief(list(before, wrap(body))), [["changed", "call", "save()"]], body);
  assert.deepEqual(brief(list(wrap("throw fail();"), wrap("throw void fail();"))), [
    ["changed", "call", "fail()"],
  ]);
  assert.deepEqual(list(before, wrap("const saved = (save() as number); return (saved);")), []);
  assert.deepEqual(list("const f = () => save();", "const f = () => { return save(); };"), []);
  assert.deepEqual(list(wrap("save();"), wrap("void (save());")), []);
});

test("what a loop goes through is listed, and so is a lost for await", () => {
  const [items, ...others] = list("for (const x of xs) tick();", "for (const x of ys) tick();");
  assert.deepEqual([items?.status, items?.code, edits(items), others], ["changed", "xs", ["xs => []"], []]);
  for (const [before, code] of [
    ["for await (const x of xs) tick();", "xs"],
    ["for await (const x of read()) tick();", "read()"],
  ] as const)
    assert.equal(list(before, before.replace(" await", ""))[0]?.code, code);
});

test("moving a loop's list into a variable lists nothing", () => {
  const wrap = (body: string) => `async function f(xs) { ${body} }`;
  for (const items of ["read()", "xs ?? []", "ready && xs"]) {
    const after = wrap(`const all = ${items}; for (const x of all) {}`);
    assert.deepEqual(list(wrap(`for (const x of ${items}) {}`), after), []);
    assert.equal(list(wrap(`for await (const x of ${items}) {}`), after).length, 1);
  }
});

test("a fallback iterable keeps its loop kind and await modifier in one operation", () => {
  const loop = (form: string) =>
    `async function f(xs) { ${form} (const x of (xs ?? [])) result.push(typeof x); }`;
  const rows = list(loop("for await"), loop("for"));
  assert.deepEqual(brief(rows), [["changed", "condition with several parts", "xs ?? []"]]);
  assert.deepEqual(edits(rows[0]), ["xs ?? [] => []", "xs ?? [] => xs"]);
  assert.deepEqual(list(loop("for await"), loop("for await").replace("(xs ?? [])", "xs ?? []")), []);
  for (const items of ["(xs ?? [])", "read()"]) {
    const before = `for (const x of ${items}) {}`;
    assert.deepEqual(
      list(before, before.replace(" of ", " in ")).map((o) => o.code),
      [items === "read()" ? items : "xs ?? []"],
    );
  }
});

test("code that doesn't parse can't hang the script", () => {
  assert.equal(
    list("function f(a) { if (a) return 1; }", "function f(a) { if () return 1; }")[0]?.code,
    "a",
  );
  assert.deepEqual(
    operations(path, "while () tick();").flatMap((o) => o.changes.map((c) => c.from)),
    ["tick()"],
  );
});

test("rewriting one repeated guard leaves its unchanged calls in place", () => {
  for (const [before, after] of [
    ["if (a) first(); if (a) second();", "if (a) first(); if (b) second();"],
    ["if (a) first(); if (b) second();", "if (b) first(); if (b) second();"],
    ["while (a) read(); while (a) flush();", "while (a) read(); while (b) flush();"],
  ] as const) {
    assert.deepEqual(brief(list(before, after)), [["changed", "condition", "a"]], before);
    assert.deepEqual(brief(list(after, before)), [["changed", "condition", "b"]], after);
  }
});

test("loop conditions include properties, identifiers and calls without forcing the loop to run", () => {
  for (const before of [
    "while (state.ready) tick();",
    "do { tick(); } while (state.ready);",
    "for (; state.ready; ) tick();",
  ]) {
    const rows = list(before, before.replace("state.ready", "state.pending"));
    assert.deepEqual(brief(rows), [["changed", "condition", "state.ready"]]);
    assert.deepEqual(edits(rows[0]), ["state.ready => false"]);
  }
  assert.equal(list("while (ok) tick();", "while (!ok) tick();")[0]?.code, "ok");
  assert.deepEqual(
    operations(path, "while (ready()) tick();").map((o) => o.code),
    ["ready()", "tick()"],
  );
  assert.deepEqual(
    operations(path, "for (;;) tick();").map((o) => o.code),
    ["tick()"],
  );
});

test("grouping that ends optional chaining changes the operation", () => {
  for (const [before, after] of [
    ["user?.profile.name()", "(user?.profile).name()"],
    ["user?.profile.name()", "(user?.profile.name)()"],
    ["show(user?.profile[key])", "show((user?.profile)[key])"],
    ["user?.get()()", "(user?.get())()"],
  ] as const) {
    assert.deepEqual(brief(list(before, after)), [["changed", "call", before]]);
  }
  assert.deepEqual(list("user?.profile.name()", "((user?.profile.name()))"), []);
  assert.deepEqual(list("user?.profile?.name()", "(user?.profile)?.name()"), []);
});

test("the alignment table only covers the unmatched middle", (t) => {
  const prefix = Array.from({ length: 250 }, (_, i) => `record(${i});`).join("\n");
  const wrap = (middle: string) => `function f() { ${prefix}\n${middle}\nfinish(); }`;
  const tables = t.mock.method(globalThis, "Uint32Array");
  assert.deepEqual(brief(list(wrap("pay(1);"), wrap("pay(2);"))), [["changed", "call", "pay(1)"]]);
  assert.deepEqual(brief(list(wrap("pay(1);"), wrap(""))), [["changed", "call", "pay(1)"]]);
  assert.deepEqual(
    tables.mock.calls.map((c) => c.arguments),
    [[4]],
  );
});

test("a regex and a string with the same text are different arguments", () => {
  const before = 'name.replace(/abc/g, "");';
  assert.deepEqual(brief(list(before, 'name.replace("/abc/g", "");')), [
    ["changed", "call", before.slice(0, -1)],
  ]);
});

test("a repeated or reordered check is matched by its position", () => {
  const before = `function f(a, b) {
  if (b === 0) return "";
  const one = a.length > 2 ? "x" : "";
  const two = a.length > 2 ? "x" : "";
  if (!a) throw new TypeError("a");
  if (!b) return one;
  return two;
}`;
  for (const [name, line] of [
    ["one", 3],
    ["two", 4],
  ] as const) {
    const after = before
      .replace("b === 0", "b == 0")
      .replace(name + " = a.length > 2", name + " = a.length > 3")
      .replace("!b", "b");
    const lines = list(before, after).map((o) => o.line);
    assert.deepEqual(lines.toSorted(), [2, line, 6]);
  }
  const guard = '  if (!a) throw new TypeError("a");\n';
  const swapped = list(before, before.replace(guard, "").replace("  return two", guard + "  return two"));
  assert(swapped.length > 0 && swapped.every((o) => o.status === "moved"));
});

test("changed operations come before moved ones, in a fixed order of kinds", () => {
  const before = `function f(a, b) {
  send(a, b);
  if (a) stop(1);
  if (a && b) stop(2);
  if (a > 1) stop(3);
}
function g(c) { if (c < 4) stop(4); }`;
  const after = `function f(a, b) {}
function h(c) { if (c < 4) stop(4); }`;
  const rows = list(before, after);
  assert.deepEqual(
    rows.filter((o) => o.kind !== "call").map((o) => [o.status, o.code]),
    [
      ["changed", "a > 1"],
      ["changed", "a && b"],
      ["changed", "a"],
      ["moved", "c < 4"],
    ],
  );
  assert.deepEqual(
    rows.map((o) => o.id),
    rows.map((_, i) => i + 1),
  );
});

test("behavior accepts every change, and applying one puts its operation on the list", () => {
  for (const file of ["src/review/faults.ts", "src/trim/selector.ts", "scripts/match-weakening.mjs"]) {
    const text = readFileSync(resolve(file), "utf8");
    const found = operations(file, text);
    assert(found.length > 50);
    for (const o of found.filter((_, i) => i % 7 === 0))
      for (const change of o.changes) {
        const [fault] = planFaults({ [file]: text }, [file], [], focusOf([]), [change], 1).faults;
        assert(fault);
        const after = text.slice(0, fault.offset) + fault.to + text.slice(fault.offset + fault.from.length);
        const rows = listOperations([[{ path: file, before: text, after }]]);
        assert(
          rows.some((r) => r.status === "changed" && r.code === o.code),
          file + ":" + o.line + " " + change.from,
        );
      }
  }
});

const run = (repo: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [script, "--repo", repo, ...args], { encoding: "utf8" });
  return { status: r.status, out: r.stdout, error: r.stderr };
};

test("the command reads a commit or the working tree and never overwrites a file", (t) => {
  const suite = 'import { invoice } from "./a";\n';
  const { repo, base, write, commit } = fixture(t, {
    [path]: original,
    "src/a.test.ts": suite + "check(invoice(1), 2);\n",
    "vite.config.ts": "defineConfig(1);\n",
  });
  assert.match(run(repo).out, /No condition or call in the original code changed/);
  write(path, extracted("subtotal > 100"));
  write("src/a.test.ts", suite);
  write("vite.config.ts", "defineConfig(2);\n");
  const local = JSON.parse(run(repo, "--json").out);
  assert.equal(local.base, base);
  assert.deepEqual(brief(local.operations), [["changed", "ordered comparison", "subtotal >= 100"]]);

  const broken = commit("broken");
  write(path, extracted("subtotal >= 100"));
  const correct = commit("correct");
  const out = join(repo, "operations.json"),
    faults = join(repo, "first.json");
  const args = ["--base", base, "--head", correct, "--head", broken, "--out", out, "--faults", faults];
  assert.equal(run(repo, ...args).status, 0);
  const { operations: rows } = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(Object.keys(rows[0]), ["id", "path", "line", "function", "kind", "code", "changes"]);
  assert.deepEqual(JSON.parse(readFileSync(faults, "utf8")), [rows[0].changes[0]]);
  const again = run(repo, ...args);
  assert.equal(again.status, 2);
  assert.match(again.error, /EEXIST/);
  assert.equal(run(repo, "--head", "missing").status, 2);
});

test("the printed command preserves literal route parameters", (t) => {
  const route = "src/routes/$id.ts";
  const { repo, write } = fixture(t, {
    [route]: original,
    "src/route.test.ts": 'import {invoice} from "./routes/$id";',
  });
  write(route, original.replace(">=", ">"));
  const result = run(repo, "--faults", join(repo, "first.json"));
  assert.equal(result.status, 0, result.error);
  assert.ok(result.out.includes("--target 'src/routes/$id.ts'"), result.out);
});

test("the printed command uses each file's closest tests, even behind an index file", (t) => {
  const limit = (name: string) => `export const ${name} = (n: number) => n > 1;\n`;
  const { repo, base, write } = fixture(t, {
    "src/one.ts": limit("one"),
    "src/two.ts": limit("two"),
    "src/three.ts": limit("three"),
    "src/index.ts": 'export * from "./one";\nexport * from "./two";\n',
    "src/a-index.test.ts": 'import { two } from "./index";\n',
    "src/b-far.test.ts": 'import "./helper";\n',
    "src/helper.ts": 'import { two } from "./index";\nexport { two };\n',
    "src/one.test.ts": 'import { one } from "./one";\n',
    "src/other.test.ts": "export {};\n",
    // behavior can't read this one. It must be named and must not hide the others.
    "src/binary.test.ts": 'import { one } from "./one";\nimport data from "./data.json";\n',
    "src/data.json": '"\0"',
  });
  for (const name of ["one", "two", "three"]) write(`src/${name}.ts`, limit(name).replace(">", "<"));
  const faults = join(repo, "first.json");
  const { out } = run(repo, "--faults", faults);
  const files = ["src/one.test.ts", "src/a-index.test.ts"],
    targets = ["src/one.ts", "src/two.ts"];
  const chosen = [...files.map((f) => " --file " + f), ...targets.map((f) => " --target " + f)].join("");
  assert(out.includes(` --base ${base} --head ${base}${chosen} --faults `), out);
  assert.match(out, /covers 2 of 3 operations, with the closest 2 of 3 test files that reach them/);
  assert.match(
    out,
    /rerun it with\n {2}the tests further away, up to 12 at a time: src\/b-far\.test\.ts\./,
  );
  assert.match(out, /can't follow an import from any test to src\/three\.ts/);
  assert.match(out, /can't read what these tests need: src\/binary\.test\.ts/);
  const saved: Change[] = JSON.parse(readFileSync(faults, "utf8"));
  assert.deepEqual(
    saved,
    targets.map((path) => ({ path, from: "n > 1", to: "n >= 1", line: 1 })),
  );
  const plan = behavior(project(repo, base, base), {
    file: files,
    target: targets,
    faults: saved,
    limit: 2,
  });
  assert("faults" in plan && plan.faults.length === 2);

  // Without a usable test, the list still appears and no file is written.
  for (const name of ["one", "two"]) write(`src/${name}.ts`, limit(name));
  const alone = run(repo, "--faults", join(repo, "none.json"));
  assert.equal(alone.status, 0);
  assert.match(alone.out, /1\. src\/three\.ts:1/);
  assert.match(alone.out, /nothing was saved/);
  assert(!existsSync(join(repo, "none.json")));
});

test("a direct importer cannot hide a boundary test behind a re-export", (t) => {
  const { repo, write } = fixture(t, {
    [path]: original,
    "src/index.ts": 'export { invoice } from "./a";',
    "src/one.test.ts": 'import { invoice } from "./a"; check(invoice(99), 99);',
    "src/two.test.ts": 'import { invoice } from "./index"; check(invoice(100), 90);',
  });
  write(path, extracted("subtotal > 100"));
  const file = join(repo, "operations.json");
  const { out } = run(repo, "--faults", join(repo, "first.json"), "--out", file);
  assert.match(out, /--file src\/one\.test\.ts --target src\/a\.ts/);
  assert.match(out, /Before calling its operation unprotected, rerun it .*: src\/two\.test\.ts\./s);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).tests, {
    [path]: ["src/one.test.ts", "src/two.test.ts"],
  });
});

test("an indirect rerun uses only the targets and saved changes its tests reach", (t) => {
  const { repo, base, write } = fixture(t, {
    [path]: original,
    "src/b.ts": original,
    "src/index.ts": 'export { invoice } from "./a";',
    "src/a.test.ts": 'import { invoice } from "./a"; check(invoice(99), 99);',
    "src/b.test.ts": 'import { invoice } from "./b"; check(invoice(99), 99);',
    "src/barrel.test.ts": 'import { invoice } from "./index"; check(invoice(100), 90);',
  });
  for (const file of [path, "src/b.ts"]) write(file, original.replace(">=", ">"));
  const faults = join(repo, "first.json");
  const result = run(repo, "--faults", faults, "--json");
  assert.equal(result.status, 0, result.error);
  const saved: Change[] = JSON.parse(readFileSync(faults, "utf8"));
  assert.deepEqual(
    saved.map((c) => c.path),
    [path, "src/b.ts"],
  );
  const { reruns } = JSON.parse(result.out);
  assert.equal(reruns?.length, 1);
  const [next] = reruns;
  assert.deepEqual(next.files, ["src/barrel.test.ts"]);
  assert.deepEqual(next.targets, [path]);
  assert.equal(next.limit, 1);
  const subset = JSON.parse(readFileSync(next.faults, "utf8"));
  assert.deepEqual(subset, saved.slice(0, 1));
  const commands = result.error.split("\n").filter((s) => s.includes("node dist/src/cli.js behavior"));
  assert.equal(commands.length, 2);
  const rerun = commands[1]?.trim();
  assert(rerun);
  assert.equal(rerun, next.command);
  assert.match(rerun, /--file src\/barrel\.test\.ts --target src\/a\.ts --faults /);
  assert(rerun.includes(next.faults));
  assert.match(rerun, /--limit 1 --execute$/);
  const plan = behavior(project(repo, base, base), {
    file: next.files,
    target: next.targets,
    faults: subset,
    limit: next.limit,
  });
  assert("faults" in plan && plan.faults.length === 1);
  assert.equal(plan.faults[0]?.path, path);

  // An existing rerun file must not leave a new first pass beside stale changes.
  const fresh = join(repo, "again.json");
  write("again.json.rerun-1.json", "keep");
  const collision = run(repo, "--faults", fresh);
  assert.equal(collision.status, 2);
  assert.match(collision.error, /EEXIST/);
  assert.equal(readFileSync(fresh + ".rerun-1.json", "utf8"), "keep");
  assert(!existsSync(fresh));
});

test("the test cap leaves a named, inconclusive remainder", (t) => {
  const { repo, write, commit } = fixture(t, { [path]: original });
  for (let i = 0; i < 13; i++)
    write(`src/t${String(i).padStart(2, "0")}.test.ts`, 'import { invoice } from "./a";');
  commit();
  write(path, extracted("subtotal > 100"));
  const { out } = run(repo, "--faults", join(repo, "first.json"));
  assert.equal(out.match(/ --file /g)?.length, 13);
  const commands = out.split("\n").filter((s) => s.includes("node dist/src/cli.js behavior"));
  assert.deepEqual(
    commands.map((s) => s.match(/ --file /g)?.length),
    [12, 1],
  );
  assert.match(out, /the closest 12 of 13 test files/);
  assert.match(out, /Before calling its operation unprotected, rerun it .*: src\/t12\.test\.ts\./s);
  assert.match(out, /inconclusive while oldBase passes/);
  const json = run(repo, "--faults", join(repo, "second.json"), "--json");
  assert.equal(JSON.parse(json.out).operations.length, 1);
  assert.match(json.error, /rerun it .*: src\/t12\.test\.ts\./s);
});

test("files take turns at the 12 tests, and only the next 12 are named", (t) => {
  const { repo, write, commit } = fixture(t, { [path]: original, "src/z.ts": original });
  const names = Array.from({ length: 26 }, (_, i) => `src/t${String(i).padStart(2, "0")}.test.ts`);
  for (const name of names) write(name, 'import { invoice } from "./a";');
  write("src/z.test.ts", 'import { invoice } from "./z";');
  commit();
  for (const file of [path, "src/z.ts"]) write(file, extracted("subtotal > 100"));
  const file = join(repo, "operations.json");
  const { out } = run(repo, "--faults", join(repo, "first.json"), "--out", file);
  assert.match(out, / --file src\/z\.test\.ts /);
  assert.match(out, /the closest 12 of 27 test files/);
  assert(out.includes(names.slice(11, 23).join(", ") + " and 3 more"), out);
  assert(!out.includes("src/t23.test.ts"));
  assert.match(out, /JSON includes all 2 commands under reruns/);
  const { reruns } = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(reruns.length, 2);
  assert.deepEqual(reruns[0].files, names.slice(11, 23));
  assert.deepEqual(reruns[1].files, names.slice(23));
  assert.match(reruns[1].command, /--file src\/t23\.test\.ts .*--target src\/a\.ts --faults /);
  assert.deepEqual(reruns[1].targets, [path]);
  assert.equal(reruns[0].faults, reruns[1].faults);
  assert.equal(reruns[1].limit, 1);
});
