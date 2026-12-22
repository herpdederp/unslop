// Rebuild the exact literal calls and source from public Git objects.
// Host processing stops at text, parsing, compilation and digest checks.
import assert from "node:assert/strict";
import ts from "typescript";
import { git, readBlobs } from "../../dist/src/source.js";
import { repositories } from "../../scripts/token-data.mjs";
import { extract } from "./examples.mjs";
import { closure } from "./closure.mjs";
import { digest, study, expand } from "./verify.mjs";

function compile(source, fileName) {
  if (!source || source.length > 265000 || source.includes("\0")) return null;
  const r = ts.transpileModule(source, {
    fileName: fileName.replace(/\.[mc]([jt]sx?)$/, ".$1"),
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      allowJs: true,
      esModuleInterop: true,
      noCheck: true,
      jsx: ts.JsxEmit.React,
      removeComments: true,
      useDefineForClassFields: true,
      sourceMap: false,
      inlineSourceMap: false,
      inlineSources: false,
    },
  });
  if (r.diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error)) return null;
  if (
    /\brequire\s*\(|\bimport\s*[(.]|\b(?:process|global|globalThis|module|WebAssembly|fetch|XMLHttpRequest|eval|Function|Reflect|SharedArrayBuffer|Atomics|Worker|WebSocket|Proxy)\b|\bDate\s*\.\s*now\b|Math\s*\.\s*random\b/.test(
      r.outputText,
    )
  )
    return null;
  return r.outputText;
}

function objects(repo, rows) {
  const specs = new Set();
  for (const { original, repair, path, test } of rows) {
    for (const ref of [original + "^1", original, repair + "^1", repair]) specs.add(ref + ":" + path);
    for (const ref of [repair + "^1", repair]) specs.add(ref + ":" + test);
  }
  const names = [...specs];
  const info = git(
    repo,
    ["--no-lazy-fetch", "cat-file", "--batch-check"],
    Buffer.from(names.join("\n") + "\n"),
  )
    .toString()
    .trimEnd()
    .split(/\r?\n/);
  assert.equal(info.length, names.length);
  const ids = new Map();
  for (const [i, k] of names.entries()) {
    const entry = info[i];
    if (entry === k + " missing") {
      ids.set(k, null);
      continue;
    }
    const match = /^([a-f0-9]{40}) blob (\d+)$/.exec(entry);
    assert(match && Number(match[2]) <= 16777216, k);
    ids.set(k, match[1]);
  }
  const text = readBlobs(repo, [...new Set(ids.values())].filter(Boolean), true);
  return { ids, text };
}

function reconstruct(path, rows, compiled, probes) {
  const { ids, text } = objects(path, rows);
  const tests = new Map();
  for (const row of rows) {
    const { repair, original, path, test, fn, line, run, hash, scope } = row;
    const keys = [original + "^1", original, repair + "^1", repair].map((oid, i) => {
      const id = ids.get(oid + ":" + path);
      assert.equal(id, row.ids[i], oid + ":" + path);
      if (!id || run[i] === "-") return null;
      const key = id + "." + path.split(".").at(-1) + (scope === "module" ? "" : "." + fn);
      if (!compiled.has(key)) {
        const source = text.get(id);
        const content = scope === "module" ? source : closure(source, path)(fn);
        const output = compile(content, path);
        assert(output, key);
        compiled.set(key, output);
      }
      return key;
    });
    const pair = JSON.stringify([repair, path, test]);
    if (!tests.has(pair)) {
      const before = text.get(ids.get(repair + "^1:" + test));
      const after = text.get(ids.get(repair + ":" + test));
      assert(after);
      tests.set(pair, extract({ path: test, before, after }, [path]));
    }
    const examples = tests.get(pair).filter((x) => x.line === line && x.fn === fn);
    const calls = examples
      .map(({ args, access, op, want }) => ({ fn, op, args, want, keys, access }))
      .filter((probe) => digest(JSON.stringify([probe, keys.map((k) => k && compiled.get(k))])) === hash);
    assert.equal(calls.length, 1, repair + ":" + test + ":" + line);
    probes.set(row, calls[0]);
  }
}

export function prepare(file) {
  assert.equal(ts.version, study.typescript);
  const repos = repositories(file),
    rows = expand();
  const compiled = new Map(),
    probes = new Map();
  for (const [name, items] of Map.groupBy(rows, (t) => t.repo)) {
    assert(Object.hasOwn(repos, name), name);
    reconstruct(repos[name], items, compiled, probes);
    console.log("Verified", name, items.length);
  }
  let offset = 0;
  const result = study.batches.map((batch) => {
    const records = rows.slice(offset, offset + batch.calls);
    offset += batch.calls;
    const selected = records.map((t) => probes.get(t));
    const bodies = {};
    for (const { keys } of selected) for (const k of keys.filter(Boolean)) bodies[k] = compiled.get(k);
    const input = JSON.stringify({ bodies, probes: selected });
    assert.equal(digest(input), batch.inputSha256, batch.name);
    console.log("Exact input", batch.name, batch.calls, batch.inputSha256);
    return { input, expected: records.map((t) => t.run) };
  });
  assert.equal(offset, rows.length);
  return result;
}

if (import.meta.main) {
  const [file, ...other] = process.argv.slice(2);
  assert(file && !other.length, "Pass the JSON path map of previously fetched Git mirrors");
  prepare(file);
}
