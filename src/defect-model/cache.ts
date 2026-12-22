import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { endianness } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Revision } from "../audit/history.js";
import { ruleset } from "../audit/factories.js";
import { cohort, type Label, type Project } from "./cohort.js";
import { detect } from "./evidence.js";
import { patches, tokenize } from "./tokens.js";
import { type Sample } from "./evaluate.js";

// Store untrained counts only. Refit vocabularies, transformations and
// classifiers for each fold, including when replaying a cached extraction.
function version() {
  const id = createHash("sha256").update(ruleset([])).update(endianness());
  for (const file of ["tokens", "diff", "roles", "edits", "symbols", "evidence", "cache"])
    id.update(readFileSync(new URL(file + ".js", import.meta.url)));
  return id.update(readFileSync(new URL("../../../package-lock.json", import.meta.url))).digest("hex");
}
function encode(a: Uint32Array) {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
}
function decode(value: string) {
  const bytes = Buffer.from(value, "base64");
  if (bytes.byteLength % 8 || bytes.toString("base64") !== value) throw new Error("Invalid gram counts");
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

export async function writeCache(path: string, rows: AsyncIterable<Sample> | Iterable<Sample>) {
  const tmp = path + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx");
  const hash = createHash("sha256");
  try {
    try {
      for await (const { tokens, evidence } of rows) {
        const line =
          JSON.stringify({
            evidence,
            tokens: { ...tokens, bpe: encode(tokens.bpe), syntax: encode(tokens.syntax) },
          }) + "\n";
        hash.update(line);
        writeFileSync(fd, line);
      }
      writeFileSync(fd, hash.digest("hex") + "\n");
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    unlinkSync(tmp);
    throw err;
  }
}

export async function readCache(path: string, labels: Label[]) {
  const hash = createHash("sha256");
  const out: Sample[] = [];
  let sealed = false;
  const input = createReadStream(path);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (sealed) throw new Error("Unexpected trailing data in feature cache");
      const label = labels[out.length];
      if (!label) {
        if (line !== hash.digest("hex")) throw new Error("Feature checksum mismatch");
        sealed = true;
        continue;
      }
      hash.update(line + "\n");
      const { tokens, evidence } = JSON.parse(line);
      if (evidence.commit !== label.commit) throw new Error("Feature order mismatch");
      out.push({
        tokens: { ...tokens, bpe: decode(tokens.bpe), syntax: decode(tokens.syntax) },
        evidence,
        label,
      });
    }
    if (!sealed) throw new Error("Incomplete feature cache");
    return out;
  } finally {
    input.destroy();
  }
}

export function* extract(repo: string, rows: Revision[], labels: Label[]): Generator<Sample> {
  const scan = detect(repo, rows);
  let i = 0;
  for (const { commit, files } of patches(
    repo,
    rows.map((r) => r.commit),
  )) {
    const next = scan.next(),
      label = labels[i],
      row = rows[i]!;
    if (
      next.done ||
      next.value.commit !== commit ||
      label?.commit !== commit ||
      row.files.length !== files.length ||
      files.some((f, j) => row.files[j]?.path !== f.path)
    )
      throw new Error("Misaligned Git data for " + commit);
    yield { label, tokens: tokenize(files), evidence: next.value };
    i++;
  }
  if (i !== labels.length || !scan.next().done) throw new Error("Incomplete inputs");
}

export const cachePath = (directory: string, pin: Project) =>
  join(directory, pin.digest + "-" + version() + ".jsonl");

export async function samples(repo: string, pin: Project, directory: string) {
  const { selected, labels } = cohort(repo, pin);
  mkdirSync(directory, { recursive: true });
  const path = cachePath(directory, pin);
  if (!existsSync(path)) await writeCache(path, extract(repo, selected, labels));
  return readCache(path, labels);
}
