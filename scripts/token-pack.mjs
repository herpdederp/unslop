// Package a local ranker as one executable ES module. The project's
// pinned Vite install supplies Rolldown. Only Node builtins remain external.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, resolve } from "node:path";
import { rolldown } from "rolldown";

const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const history = process.argv[3] === "history";
const changes = process.argv[3] === "changes";
const edits = changes || process.argv[3] === "edits";
assert([undefined, "history", "edits", "changes", "tokens"].includes(process.argv[3]), "Unknown ranker");
const input = resolve(
  changes
    ? "dist/src/rank-changes.js"
    : edits
      ? "dist/src/rank-edits.js"
      : history
        ? "dist/src/rank-history.js"
        : "dist/src/priority/cli.js",
);
const name = changes
  ? "rank-changes.mjs"
  : edits
    ? "rank-edits.mjs"
    : history
      ? "rank-history.mjs"
      : "rank-tokens.mjs";
const source = resolve("dist/src/priority/queue.js");
const output = process.argv[2] ?? "reports/token-defects";
const path = history ? "benchmarks/history-fits.json" : "benchmarks/priority-model.json";
const text = edits ? "" : read(path);
const model = history ? JSON.stringify(JSON.parse(text).full.tokenPast) : text;
const digest = createHash("sha256").update(text).digest("hex");
if (!edits)
  assert.equal(
    digest,
    JSON.parse(read(history ? "benchmarks/history-lock.json" : "benchmarks/priority-lock.json")).digests[
      path
    ],
  );
const notice = [
  "Unslop · offline review priority · Node 24 and Git",
  edits ? "Hand-written edit rule. No fitted model." : "Source weights SHA-256 " + digest,
  read("LICENSE"),
  "Zod",
  read("node_modules/zod/LICENSE"),
]
  .join("\n\n")
  .replaceAll("*/", "* /");

const bundler = await rolldown({
  input,
  platform: "node",
  treeshake: { moduleSideEffects: false },
  plugins: [
    {
      name: "inline-priority-model",
      transform(code, id) {
        if (resolve(id) === input) {
          if (edits)
            return (
              code.replace(
                changes ? "npm run --silent rank:changes --" : "npm run --silent rank:edits --",
                "node " + name,
              ) +
              (changes ? '\nexport {createChangeTokenizer,operationWindows} from "./edit-api.js";' : "") +
              '\nexport { createEditTokenizer, createReviewSelector, ngrams, selectEditReviews, splitIdentifier, tokenizeCode, tokenizeDiff } from "./edit-api.js";\n'
            );
          if (!history) return code.replace("npm run --silent rank:tokens --", "node " + name);
          const loader =
            /const weights = new URL\("\.\.\/\.\.\/benchmarks\/history-fits\.json", import\.meta\.url\);\s+return scorer\(JSON\.parse\(readFileSync\(weights, "utf8"\)\)\.full\.tokenPast\);/;
          assert(loader.test(code), "Unexpected history model loader");
          return code
            .replace(loader, () => "return scorer(" + model + ");")
            .replace("npm run --silent rank:history --", "node " + name);
        }
        if (history || edits) return;
        if (resolve(id) !== source) return;
        // Fail the build on a changed loader. Keep the tokenizer, CLI
        // argument handling and all scoring code from the source build.
        const loader =
          /const model = new URL\("\.\.\/\.\.\/\.\.\/benchmarks\/priority-model\.json", import\.meta\.url\);\s+const predict = scorer\(JSON\.parse\(readFileSync\(model, "utf8"\)\)\);/;
        assert(loader.test(code), "Unexpected priority model loader");
        return code.replace(loader, () => "const predict = scorer(" + model + ");");
      },
    },
  ],
});
try {
  const result = await bundler.generate({ format: "esm", banner: "/*\n" + notice + "\n*/" });
  assert.equal(result.output.length, 1);
  const [chunk] = result.output;
  assert.equal(chunk.type, "chunk");
  assert(chunk.imports.every(isBuiltin));
  assert.equal(chunk.dynamicImports.length, 0);
  if (edits)
    assert.deepEqual(chunk.exports.toSorted(), [
      ...(changes ? ["changeQueue", "createChangeTokenizer"] : []),
      "createEditTokenizer",
      "createReviewSelector",
      ...(changes ? [] : ["editQueue"]),
      "ngrams",
      ...(changes ? ["operationWindows"] : []),
      "selectEditReviews",
      "splitIdentifier",
      "tokenizeCode",
      "tokenizeDiff",
    ]);
  for (const id of Object.keys(chunk.modules)) {
    const path = id.replaceAll("\\", "/");
    assert(path.includes("/node_modules/zod/") || path.includes("/dist/src/"), "Check licensing for " + id);
  }
  assert(!chunk.code.includes("priority-model.json"));
  assert(!chunk.code.includes("history-fits.json"));
  assert(!chunk.code.includes(resolve(".").replaceAll("\\", "/")));
  const target = join(output, name);
  mkdirSync(output, { recursive: true });
  writeFileSync(target, chunk.code);
  console.log(target, Buffer.byteLength(chunk.code), "bytes");
} finally {
  await bundler.close();
}
