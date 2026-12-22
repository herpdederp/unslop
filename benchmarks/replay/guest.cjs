"use strict";
// Runs only in a disposable restricted container. Payload stays on stdin.
// A fresh, time-limited context separates each module instance per call.
const fs = require("node:fs"),
  vm = require("node:vm");
const { isDeepStrictEqual: same } = require("node:util");
const { bodies, probes } = JSON.parse(fs.readFileSync(0, "utf8"));
function probe(text, fn, args, op, want, access) {
  if (!text) return "-";
  const snippet =
    '"use strict";\nconst exports = Object.create(null);\n' +
    "(function (exports) {\n" +
    text +
    "\n})(exports);\n" +
    "(" +
    String(function verify(name, inputs, fields) {
      "use strict";
      const value = exports[name];
      if (!Object.hasOwn(exports, name) || typeof value !== "function") return null;
      let answer = value(...JSON.parse(inputs));
      for (const k of JSON.parse(fields)) {
        if (answer === undefined || answer === null || !Object.hasOwn(answer, k)) return "x";
        answer = answer[k];
      }
      // Accept direct JSON-compatible results and a top-level undefined only.
      if (answer === undefined) return "u";
      function plain(x, left = 20) {
        if (!left) return false;
        if (x === null || typeof x === "boolean" || typeof x === "string") return true;
        if (typeof x === "number") return Number.isFinite(x) && !Object.is(x, -0);
        if (typeof x !== "object" || Object.getOwnPropertySymbols(x).length) return false;
        const keys = Object.keys(x);
        if (Array.isArray(x)) {
          if (keys.length !== x.length || keys.some((k, i) => k !== String(i))) return false;
        } else if (Object.getPrototypeOf(x) !== Object.prototype) return false;
        return keys.every(
          (k) => Object.hasOwn(Object.getOwnPropertyDescriptor(x, k), "value") && plain(x[k], left - 1),
        );
      }
      if (!plain(answer)) return "x";
      const encoded = JSON.stringify(answer);
      return encoded.length > 80000 ? "x" : "v" + encoded;
    }) +
    ")(" +
    JSON.stringify(fn) +
    "," +
    JSON.stringify(JSON.stringify(args)) +
    "," +
    JSON.stringify(JSON.stringify(access ?? [])) +
    ")";
  let result;
  try {
    result = vm.runInNewContext(snippet, Object.create(null), {
      timeout: 380,
      contextCodeGeneration: { strings: false, wasm: false },
      microtaskMode: "afterEvaluate",
    });
    if (result === null) return "m";
    if (typeof result !== "string") return "?";
    if (result === "x" || result.length > 80001) return "?";
    if (result !== "u" && !result.startsWith("v")) return "?";
    const actual = result === "u" ? undefined : JSON.parse(result.slice(1));
    const expected = op === "toBeUndefined" ? undefined : want;
    if (op === "assert.equal" || op === "assert.deepEqual") {
      // A type mismatch might still pass a coercing assertion.
      if (!same(actual, expected)) return "?";
    }
    if ((op === "toBe" || op === "assert.strictEqual") && expected && typeof expected === "object")
      return "?";
    return same(actual, expected) ? "p" : "f";
  } catch {
    return "e";
  }
}
const rows = [];
for (const { keys, fn, args, op, want, access } of probes) {
  const run = () => keys.map((key) => probe(bodies[key], fn, args, op, want, access)).join("");
  const first = run(),
    second = run();
  rows.push(first === second ? first : "????");
}
process.stdout.write(JSON.stringify(rows));
