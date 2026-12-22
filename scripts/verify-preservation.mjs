// Trusted, reviewed fixtures only. This executes source and tests with the user's access.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { hash, read, save, prepare, variants, verifyRuns } from "./benchmark-preservation.mjs";

// The Vitest exit code alone cannot distinguish a deliberately killed fault from a crash.
const reporter = String.raw`
import {writeFileSync} from "node:fs";
export default class {
  rows=[];
  onTestCaseResult(t){
    const {state,errors=[]}=t.result();
    this.rows.push({file:t.module.moduleId,name:t.name,state,errors:errors.map(e=>({name:e.name,message:e.message,stack:e.stack}))});
  }
  onTestRunEnd(modules,errors,reason){
    writeFileSync("results.json",JSON.stringify({rows:this.rows,reason,errors:errors.map(e=>e.message),
      modules:modules.map(m=>({file:m.moduleId,errors:m.errors().map(e=>e.message)}))}),{flag:"wx"});
  }
}`;

export function observe(tests, text, expectedTitle) {
  assert(tests?.length, "Missing test executions");
  const names = tests.map((t) => t.name).sort();
  assert.equal(new Set(names).size, names.length, "Duplicate test title");
  const matches = (name) =>
    expectedTitle.endsWith("%s") ? name.startsWith(expectedTitle.slice(0, -2)) : name === expectedTitle;
  assert(names.some(matches), "Missing target test");
  let failure = null;
  for (const t of tests) {
    if (t.state === "passed" && !t.errors.length) continue;
    assert(
      t.state === "failed" && t.errors.length === 1 && !failure,
      "Skipped test or unexpected failures",
    );
    const e = t.errors[0];
    assert.equal(e.name, "AssertionError", e.message);
    assert(matches(t.name), "Unexpected failing test");
    const pos = e.stack.match(/unit\.test\.ts:(\d+):(\d+)/);
    assert(pos, "Missing test failure location");
    const line = Number(pos[1]);
    assert(text.split("\n")[line - 1]?.includes("expect("), "Failure outside assertion");
    failure = { name: t.name, line, column: Number(pos[2]) };
  }
  return { names, failure };
}

function run(root, rows, cases) {
  mkdirSync(root);
  const files = new Map();
  const outcomes = rows.map(() => ({}));
  for (const [i, { project, fault, tests }] of rows.entries()) {
    for (const label of variants) {
      // Vitest workers finish in any order. Keep the frozen JSON deterministic.
      outcomes[i][label] = { original: null, mutant: null };
      for (const side of ["original", "mutant"]) {
        const dir = join(root, "c" + files.size);
        mkdirSync(dir);
        save(join(dir, "package.json"), { type: project.type, private: true });
        for (const f of project.files) {
          const path = join(dir, f.path);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, side === "mutant" && f.path === project.entry ? fault : f.content, {
            flag: "wx",
          });
        }
        const test = join(dir, "unit.test.ts");
        writeFileSync(test, tests[label], { flag: "wx" });
        files.set(relative(root, test), { i, label, side });
      }
    }
  }
  const config = {
    envDir: false,
    cacheDir: join(root, "cache"),
    test: {
      include: ["c*/unit.test.ts"],
      isolate: true,
      cache: false,
      globals: false,
      environment: "node",
      pool: "threads",
      maxWorkers: 4,
      allowOnly: false,
      retry: 0,
      update: false,
    },
  };
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "run.config.mjs"), "export default " + JSON.stringify(config));
  writeFileSync(join(root, "observe.mjs"), reporter);
  const result = spawnSync(
    process.execPath,
    [
      resolve("node_modules/vitest/vitest.mjs"),
      "run",
      "--root",
      root,
      "--config",
      "run.config.mjs",
      "--reporter=./observe.mjs",
      "--no-color",
    ],
    {
      cwd: root,
      windowsHide: true,
      timeout: 600000,
      maxBuffer: 4000000,
      encoding: "utf8",
      env: {
        CI: "1",
        NODE_ENV: "test",
        TZ: "UTC",
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
    },
  );
  assert(
    !result.error && result.status === 1,
    result.error?.message || result.stderr || "Expected failing mutation tests",
  );
  const data = read(join(root, "results.json"));
  assert.deepEqual(data.errors, []);
  assert.equal(data.reason, "failed");
  assert.equal(data.modules.length, files.size, "Missing files");
  const byFile = Map.groupBy(data.rows, (t) => relative(root, t.file));
  for (const m of data.modules) {
    const path = relative(root, m.file);
    assert.deepEqual(m.errors, [], path);
    const entry = files.get(path);
    assert(entry && files.delete(path), "Unexpected or duplicate test file");
    const { i, label, side } = entry;
    const text = rows[i].tests[label];
    assert.equal(readFileSync(join(root, path), "utf8"), text);
    const expected = label.endsWith("Renamed") ? cases[i].renamed : cases[i].title;
    outcomes[i][label][side] = observe(byFile.get(path), text, expected);
    byFile.delete(path);
  }
  assert.equal(byFile.size + files.size, 0, "Incomplete run");
  return outcomes;
}

if (import.meta.main) {
  const [, , input, output, ...extra] = process.argv;
  assert(
    input && output && !extra.length,
    "Usage: node scripts/verify-preservation.mjs TRUSTED_STUDY.json NEW_DIRECTORY",
  );
  const root = resolve(output);
  const study = read(input),
    { rows, packet } = prepare(study);
  const runtime = {
    node: process.version,
    vitest: read("node_modules/vitest/package.json").version,
    lock: hash(read("package-lock.json")),
  };
  mkdirSync(root);
  const runs = [];
  for (const n of [1, 2]) {
    const result = run(join(root, "run" + n), rows, study.cases);
    save(join(root, "observations" + n + ".json"), result);
    runs.push(result);
    console.log("Finished repeat", n);
  }
  verifyRuns(runs, study.cases);
  const frozen = { study, runtime, runs };
  save(join(root, "frozen.json"), frozen);
  save(join(root, "packet.json"), packet);
  console.log("Verified 30 behaviors, 120 edits, 600 executions. Frozen digest", hash(frozen));
}
