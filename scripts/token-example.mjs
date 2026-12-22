// The browser and portable CLI share the implementation in edit-api.
// Bundle only the pure in-memory API. No imports or evaluation of a
// submitted patch are needed when opening the standalone document.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { rolldown } from "rolldown";

const out = process.argv[2] ?? "reports/token-defects";
const entry = resolve("scripts/token-example-view.mjs");
const read = (p) => readFileSync(p, "utf8").replaceAll("\r\n", "\n");
const template = read("scripts/token-example.html");
const bundle = await rolldown({
  input: entry,
  platform: "browser",
  transform: { define: { "import.meta.main": "false", process: "undefined" } },
  external: (k) => isBuiltin(k) || k === "typescript",
  treeshake: { moduleSideEffects: false },
});
try {
  const { output } = await bundle.generate({ format: "esm" });
  assert.equal(output.length, 1);
  const [chunk] = output;
  assert.equal(chunk.type, "chunk");
  assert.equal(chunk.dynamicImports.length, 0);
  assert.equal(chunk.exports.length, 0);
  // Rolldown can list tree-shaken external IDs in chunk.imports. Check
  // the emitted module itself and restrict every module that emitted code.
  for (const [id, m] of Object.entries(chunk.modules)) {
    if (!m.renderedLength) continue;
    const path = id.replaceAll("\\", "/");
    assert(
      id === entry || /\/(?:node_modules\/(?:gpt-tokenizer|zod)|dist\/src)\//.test(path),
      "Unexpected code in " + id,
    );
  }
  const code = chunk.code.replaceAll("\r\n", "\n").replace(/<(?=\/?script|!--)/gi, "\\x3c");
  assert(!/\brequire\(|\bBuffer\.|\bprocess\.|import\.meta/.test(code));
  assert(!/<\/script/i.test(code));
  assert(!/^(?:import|export)\b/m.test(code));
  assert(!code.includes(resolve(".").replaceAll("\\", "/")));
  const check = createHash("sha256").update(code).digest("base64");
  const html = template
    .replace("SCRIPT_HASH", () => check)
    .replace(/<script>\s*TOKENIZER_BUNDLE;?\s*<\/script>/, () => "<script>" + code + "</script>")
    .replace("COPYRIGHT_NOTICE", () =>
      ["LICENSE", "node_modules/gpt-tokenizer/LICENSE", "node_modules/zod/LICENSE"]
        .map((name) => name + "\n" + read(name))
        .join("\n")
        .replaceAll("--", "—"),
    );
  assert(html.includes("<script>" + code + "</script>"));
  mkdirSync(out, { recursive: true });
  const destination = join(out, "tokenizer.html");
  writeFileSync(destination, html);
  console.log(destination, Buffer.byteLength(html), "bytes");
} finally {
  await bundle.close();
}
