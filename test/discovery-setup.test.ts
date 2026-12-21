import assert from "node:assert/strict";
import test from "node:test";
import { collectInputs, type InputTarget } from "../src/discovery/examples.js";

function inputs(tests: string, mutable = false) {
  const target: InputTarget = {
    public: true,
    loc: { path: "read.ts", line: 1, name: "read" },
    examples: new Map(),
    slice: { mutable, files: ["read.ts"], source: "", hash: "", async: false },
  };
  collectInputs(
    { "read.ts": "export function read(value: string) { return value.length }" },
    { "read.test.ts": `import { read as lookup } from "./read"; ${tests}` },
    [target],
    40,
  );
  return [...target.examples.values()].map((x) => [x.row[0], x.expected]);
}

test("standalone expectations survive across suites, literal declarations and assertion lists", () => {
  assert.deepEqual(
    inputs(`
      const EMPTY = "";
      describe("inputs", () => {
        it("lengths", () => {
          const value = "two";
          expect(lookup(EMPTY)).toBe(0);
          expect(lookup(value)).toEqual(3);
          expect(lookup("missing")).toBeNull();
        });
        it("mismatch", () => expect(lookup("x")).toBe(3));
      });
      test("structured", function () { return expect(lookup("other")).toStrictEqual({ ok: false }); });
    `),
    [
      ["", 0],
      ["two", 3],
      ["missing", null],
      ["x", 3],
      ["other", { ok: false }],
    ],
  );
});

test("setup, control flow and previous writes leave inputs available without asserting outcomes", () => {
  for (const prepare of [
    "register('item');",
    "const release = subscribe();",
    "await fill();",
    "expect(await store()).toBe(true);",
    "document.title = 'untitled';",
    "count++;",
    "if (ready)",
    "for (const key of keys)",
    "return run(() => {",
  ]) {
    const end = prepare.endsWith("{") ? "});" : "";
    const source = `it("context", async () => { ${prepare} expect(lookup("item")).toBe(4); ${end} });`;
    assert.deepEqual(inputs(source), [["item", undefined]], prepare);
  }
});

test("a hook affects the entire containing suite, including nested tests, without tainting siblings", () => {
  assert.deepEqual(
    inputs(`
      describe("first", () => {
        describe("inner", () => it("example", () => expect(lookup("first")).toBe(0)));
        beforeEach(() => initialize());
      });
      describe("second", () => {
        it("standalone", () => expect(lookup("second")).toBe(6));
      });
    `),
    [
      ["first", undefined],
      ["second", 6],
    ],
  );
});

test("module setup and mocks cannot supply independent evidence", () => {
  for (const setup of [
    'import "./initialize";',
    "initialize();",
    "const prepared = initialize();",
    "beforeAll(() => initialize());",
    'vi.mock("./read");',
  ]) {
    assert.deepEqual(
      inputs(`${setup} it("case", () => expect(lookup("x")).toBe(42));`),
      [["x", undefined]],
      setup,
    );
  }
});

test("a mutable call can establish state for the next assertion", () => {
  assert.deepEqual(
    inputs(
      `it("sequence", () => {
      expect(lookup("a")).toBe(1);
      expect(lookup("b")).toBe(2);
    });`,
      true,
    ),
    [
      ["a", 1],
      ["b", undefined],
    ],
  );
});

test("dependent assertions neither conflict with nor overwrite an independent expectation", () => {
  assert.deepEqual(
    inputs(`
      it("before", () => { prime(); expect(lookup("x")).toBe(0); });
      it("independent", () => expect(lookup("x")).toBe(1));
      it("after", () => { prime(); expect(lookup("x")).toBe(2); });
    `),
    [["x", 1]],
  );
});
