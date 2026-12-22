// Optional standalone tokenizer. Keep the vocabulary out of the review
// commands, which don't require a BPE encoder.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { rolldown } from "rolldown";

const licenses = ["LICENSE", "node_modules/gpt-tokenizer/LICENSE", "node_modules/zod/LICENSE"];
const notices = licenses
  .map((name) => name + "\n" + readFileSync(name, "utf8").replaceAll("\r\n", "\n"))
  .join("\n")
  .replaceAll("*/", "* /");
const output = process.argv[2] ?? "reports/token-defects";
const bundler = await rolldown({
  input: resolve("dist/src/bpe.js"),
  platform: "node",
  treeshake: { moduleSideEffects: false },
});
try {
  const next = await bundler.generate({ format: "esm", banner: "/*\n" + notices + "\n*/" });
  assert.equal(next.output.length, 1);
  const [chunk] = next.output;
  assert.equal(chunk.type, "chunk");
  assert.deepEqual(chunk.exports.toSorted(), ["decode", "encode", "ngrams", "tokenizeBpeDiff"]);
  assert(chunk.imports.every(isBuiltin));
  assert.equal(chunk.dynamicImports.length, 0);
  for (const id of Object.keys(chunk.modules)) {
    const path = id.replaceAll("\\", "/");
    assert(/\/(?:node_modules\/(?:gpt-tokenizer|zod)|dist\/src)\//.test(path), "Check licensing for " + id);
  }
  assert(!chunk.code.includes(resolve(".").replaceAll("\\", "/")));
  mkdirSync(output, { recursive: true });
  const target = join(output, "bpe.mjs");
  writeFileSync(target, chunk.code);
  console.log(target, Buffer.byteLength(chunk.code), "bytes");
} finally {
  await bundler.close();
}
