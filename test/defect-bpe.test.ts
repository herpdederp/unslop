import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decode, encode, ngrams, tokenizeBpeDiff } from "../src/bpe.js";
import { scoreAdditions } from "../src/defect-model/tokens.js";

const diff = [
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,2 +1,2 @@",
  " context",
  "-old",
  "+hello world",
  "@@ -9 +9,2 @@",
  "-gone",
  "+++x",
  "+hello world",
  "\\ No newline at end of file",
  "",
].join("\r\n");

test("raw o200k_base IDs are reversible and special spellings are literal data", () => {
  assert.deepEqual(encode("hello world"), [24912, 2375]);
  assert.deepEqual(encode("--- café こんにちは"), [10356, 30469, 220, 95839]);
  assert.deepEqual(encode("<|endoftext|>"), [27, 91, 419, 1440, 919, 91, 29]);
  const sentence = "\uFEFF🐡 hello\r\nunité <|endoftext|>";
  assert.equal(decode(encode(sentence)), sentence);
  assert.deepEqual(
    [...ngrams([1, 2, 3, 4])],
    [
      [1, 2],
      [1, 2, 3],
      [1, 2, 3, 4],
      [2, 3],
      [2, 3, 4],
      [3, 4],
    ],
  );
});

test("BPE hunk boundaries and windows reproduce the benchmark's raw addition score", () => {
  const file = { path: "a.ts", diff, added: 3, removed: 2 };
  const parts = tokenizeBpeDiff(file);
  assert.deepEqual(
    parts.map(({ added, removed }) => [decode(removed), decode(added)]),
    [
      ["old\n", "hello world\n"],
      ["gone\n", "++x\nhello world\n"],
    ],
  );
  const counts = new Map<string, number>();
  for (const part of parts)
    for (const ids of ngrams(part.added)) {
      const k = ids.join(",");
      counts.set(k, 1 + (counts.get(k) ?? 0));
    }
  const measured = scoreAdditions([file]).additions;
  assert.equal(measured.tokens, parts.flatMap((part) => part.added).length);
  assert.equal(measured.distinct, counts.size);
  const mass = [...counts.values()].reduce((s, n) => s + Math.sqrt(n), 0) / 3;
  assert(Math.abs(measured.mass - mass) < 1e-12);
  assert.deepEqual(tokenizeBpeDiff({ ...file, binary: true }), []);
  assert.throws(() => tokenizeBpeDiff({ ...file, added: 4 }), /counts/);
});

function cli(input: Buffer | string, ...args: string[]) {
  return spawnSync(process.execPath, [fileURLToPath(new URL("../src/bpe.js", import.meta.url)), ...args], {
    encoding: "utf8",
    input,
  });
}

test("BPE command preserves whitespace and exposes windows only on request", () => {
  const text = "\uFEFFhello world\r\n";
  const raw = cli(text);
  assert.equal(raw.status, 0, raw.stderr);
  assert.deepEqual(JSON.parse(raw.stdout), { encoding: "o200k_base", ids: encode(text) });
  const patch = cli(diff, "--path", "a.ts", "--windows");
  assert.equal(patch.status, 0, patch.stderr);
  const view = (ids: number[]) => ({ ids, windows: [...ngrams(ids)] });
  assert.deepEqual(
    JSON.parse(patch.stdout).hunks,
    tokenizeBpeDiff({ path: "a.ts", diff }).map(({ added, removed }) => ({
      added: view(added),
      removed: view(removed),
    })),
  );
});

test("BPE command rejects broken input without emitting a partial result", () => {
  for (const result of [
    cli(Buffer.from([0xc3])),
    cli("x".repeat(131073)),
    cli("@@ -1 +1 @@\n-only left\n", "--path", "a.ts"),
  ]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert(result.stderr.length > 0);
  }
});
