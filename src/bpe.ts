import { parseArgs } from "node:util";
import { encode as encodeBpe } from "gpt-tokenizer/encoding/o200k_base";
import { ngrams, tokenizeDiff } from "./edit-api.js";

export { decode } from "gpt-tokenizer/encoding/o200k_base";
export { ngrams };

// Use the benchmark vocabulary and treat special-token spellings as data.
// These functions return IDs, before any clipping, hashing or scoring.
const ordinary = { disallowedSpecial: new Set<string>() };
export function encode(text: string) {
  return encodeBpe(text, ordinary);
}

export function tokenizeBpeDiff(file: Parameters<typeof tokenizeDiff>[0]) {
  return tokenizeDiff(file, encode);
}

const limit = 128 * 1024;
async function input() {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let text = "";
  for await (const chunk of process.stdin) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > limit) throw new Error("Input exceeds 131072 UTF-16 code units");
  }
  return text + decoder.decode();
}

async function main() {
  const { values } = parseArgs({
    options: { path: { type: "string" }, windows: { type: "boolean" }, help: { type: "boolean" } },
  });
  if (values.help || process.stdin.isTTY) {
    console.log(
      "node bpe.mjs [--path FILE] [--windows] < input\n" +
        "Read UTF-8 text on stdin, or one unified diff when --path is set.\n" +
        "Outputs o200k_base token IDs and optionally overlapping 2-4 token windows.\n" +
        "Input limit is 131072 UTF-16 code units. Token IDs can reveal the input.",
    );
    return;
  }
  const view = (ids: number[]) => (values.windows ? { ids, windows: [...ngrams(ids)] } : { ids });
  const text = await input();
  const encoding = "o200k_base";
  if (values.path === undefined) {
    console.log(JSON.stringify({ encoding, ...view(encode(text)) }));
    return;
  }
  const hunks = tokenizeBpeDiff({ path: values.path, diff: text }).map(({ removed, added }) => ({
    removed: view(removed),
    added: view(added),
  }));
  console.log(JSON.stringify({ encoding, hunks }));
}

if (import.meta.main)
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : "Could not tokenize input");
    process.exitCode = 1;
  });
