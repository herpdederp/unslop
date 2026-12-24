import assert from "node:assert/strict";
import test from "node:test";
import { checkEvidence } from "../src/evidence/check.js";

const path = "add.test.ts";
const head = 'import {test,describe,expect} from "vitest";import {add} from "./add";';
const row = 'test("adds",()=>{expect(add(1,2)).toBe(3)});';
const compare = (after: string, before = head + row) =>
  checkEvidence([{ path, before, after: head + after }]);
const disabled = (report: ReturnType<typeof compare>) =>
  report.findings.filter((f) => f.kind === "disabled-test" && f.severity === "blocking");

test("a test moved into a function that nothing calls blocks", () => {
  for (const after of [
    "function later(){" + row + "}",
    "const later=()=>{" + row + "};",
    "const later=function(){" + row + "};",
    'function later(){describe("math",()=>{' + row + "})}",
    'describe("math",()=>{function later(){' + row + "}});",
  ]) {
    const report = compare(after);
    assert.equal(disabled(report).length, 1, after);
    assert.match(disabled(report)[0]!.review!.reason, /nothing in this file calls/);
  }
});

test("called, exported and environment-dependent registrations do not block", () => {
  for (const after of [
    "function suite(){" + row + "}suite();",
    "const suite=()=>{" + row + "};suite();",
    "function suite(){" + row + "}[1,2].forEach(suite);",
    "function suite(){" + row + '}describe("math",suite);',
    "export function suite(){" + row + "}",
    "export const suite=()=>{" + row + "};",
    "function suite(){" + row + "}export {suite};",
    "export default function suite(){" + row + "}",
    "for(const n of [1,2]){" + row + "}",
    "if(false){" + row + "}",
    "if(process.env.SLOW){" + row + "}",
    "[1].forEach(()=>{" + row + "});",
    'describe("math",()=>{' + row + "});",
    "const suites={math(){" + row + "}};suites.math();",
    "(()=>{" + row + "})();",
  ])
    assert.deepEqual(disabled(compare(after)), [], after);
});

test("removing the invocation from a standalone function leaves its tests unregistered", () => {
  for (const fn of ["(function register(){" + row + "})", "(() => {" + row + "})"]) {
    const called = fn + "();";
    const discarded = fn + ";";
    assert.equal(disabled(compare(discarded, head + called)).length, 1, fn);
    assert.deepEqual(disabled(compare(called)), [], fn);
    assert.deepEqual(disabled(compare(discarded + "// note", head + discarded)), [], fn);
  }
});

test("an existing uncalled registration is not reported again", () => {
  const before = head + "function later(){" + row + "}";
  assert.equal(compare("function later(){" + row + "}//note", before).blocking, 0);
  assert.equal(compare("const n=1;\nfunction later(){" + row + "}", before).blocking, 0);
  assert.equal(compare(row, before).blocking, 0);
});

test("removing the only call blocks despite unrelated names and type references", () => {
  for (const other of [
    "const settings={register:true};",
    "other.register();",
    "const {register:flag}=settings;",
    "class Other { register(){} }",
    "type F=typeof register;",
    "export type {register};",
    "export {other as register} from './support';",
  ]) {
    const body = "function register(){" + row + "}" + other;
    assert.equal(disabled(compare(body, head + body + "register();")).length, 1, other);
  }
});

test("reading a registration function without calling it does not run the test", () => {
  const register = "function register(){" + row + "}";
  for (const read of [
    "register;",
    "void register;",
    "console.log(register.name);",
    'log(register["length"]);',
    "console.log(typeof register);",
    "if(register) log('ok');",
    "const start=register;",
    "const start=register;log(start.name);",
  ]) {
    const body = register + read;
    assert.equal(disabled(compare(body, head + body + "register();")).length, 1, read);
    assert.deepEqual(disabled(compare(body + "register();")), [], read);
  }
  const assign = "let register=()=>{" + row + "};";
  assert.equal(disabled(compare(assign + "register=()=>{};", head + assign + "register();")).length, 1);
});

test("registration through a local wrapper needs a reachable caller", () => {
  const register = "function register(){" + row + "}";
  for (const wrap of [
    "function suite(){register()}",
    "const suite=()=>{[1].forEach(register)};",
    "const start=register; const suite=()=>start();",
    "function helper(){register()}function suite(){helper()}",
    "function helper(n=0){if(n>0)suite();register()}function suite(){helper()}",
    "const suite=()=>{function inner(){register()}inner()};",
  ]) {
    const body = register + wrap;
    assert.equal(disabled(compare(body, head + body + "suite();")).length, 1, wrap);
    assert.deepEqual(disabled(compare(body, head + body + "//original")), []);
    for (const use of [
      "suite();",
      "[1].forEach(suite);",
      'describe("math",suite);',
      "export {suite};",
      "register();",
    ]) {
      assert.deepEqual(disabled(compare(body + use)), [], wrap + use);
    }
  }
  for (const use of [
    "register.call(null);",
    "register.apply(null,[]);",
    "const run=register;run();",
    "export function run(){register()}",
    "export const run=()=>register();",
  ]) {
    assert.deepEqual(disabled(compare(register + use)), [], use);
  }
});

test("a registration needs an external use even through callbacks and recursion", () => {
  for (const body of [
    "const register=(()=>{" + row + "});",
    "let register=()=>{" + row + "};",
    "function register(){[1,2].forEach(()=>{" + row + "});}",
    "function register(){function sub(){" + row + "}sub();}",
    "function register(n=0){if(n>0)register(n-1);" + row + "}",
  ]) {
    assert.equal(disabled(compare(body)).length, 1, body);
    for (const use of [
      "register();",
      "export {register as init};",
      "use({register});",
      "use({init:register});",
    ])
      assert.deepEqual(disabled(compare(body + use)), [], body + use);
  }
});
