import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sha256 } from "../src/core.js";
import { behavior } from "../src/review/behavior.js";
import { temporary } from "../src/source.js";
import { code, execution, policy, spec, suite, weaker } from "./review-fixture.js";

test("historical scoring binds a reproduced loss to exactly one matching input and receipt", (t) => {
  const tmp = temporary("history-score");
  t.after(tmp.close);
  const fault = { from: ">= 18", to: "> 18" };
  const row = {
    id: "sample",
    repo: "demo",
    base: "a".repeat(40),
    edit: "b".repeat(40),
    fix: "c".repeat(40),
    source: { path: code, text: policy },
    support: {},
    files: [{ path: spec, before: suite, after: weaker }],
    faults: [{ kind: "historical", ...fault }],
    auto: 0,
  };
  const entry = (value: string) => ({
    value,
    id: sha256(value),
    regular: true,
    size: Buffer.byteLength(value),
  });
  const revision = (version: string, source: string) => ({
    version,
    entries: new Map([
      [code, entry(policy)],
      [spec, entry(source)],
    ]),
  });
  const report = behavior(
    {
      repo: tmp.path,
      base: revision(row.base, suite),
      head: revision(row.edit, weaker),
      changes: row.files,
      omitted: [],
    },
    { file: [spec], target: [code], faults: [{ path: code, ...fault }], limit: 1, execution: execution() },
  );
  const receipt = { id: row.id, input: sha256(JSON.stringify(row)), report };
  const input = join(tmp.path, "input.json");
  const output = join(tmp.path, "receipts.ndjson");
  writeFileSync(input, JSON.stringify([row]));
  function score(...receipts: unknown[]) {
    writeFileSync(output, receipts.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return spawnSync(process.execPath, ["scripts/benchmark-history.mjs", "score", input, output], {
      encoding: "utf8",
      windowsHide: true,
    });
  }
  const result = score(receipt);
  assert.equal(result.status, 0, result.stderr);
  const { rows } = JSON.parse(result.stdout);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, row.id);
  assert.equal(rows[0].flagged, true);
  assert.equal(rows[0].trials.length, 1);
  assert.equal(rows[0].trials[0].kind, "historical");
  assert.equal(rows[0].trials[0].outcome, "lost");

  for (const rejected of [
    score(),
    score(receipt, receipt),
    score({ ...receipt, input: sha256("other") }),
  ]) {
    assert.ok(rejected.status && rejected.status > 0, "expected scoring to reject mismatched evidence");
  }
});
