import type { Evidence } from "./evidence.js";
import type { Features } from "./tokens.js";
import { logistic, predictRow, type Block, type Vector } from "./logistic.js";
import { profileFeatures } from "./roles.js";
import { measurements, reviewScale, variations, type Measurement, type Review } from "./review.js";

export type Input = { evidence: Evidence; tokens: Features; review?: Review };
type Lexicon = "bpe" | "syntax";
type Numeric =
  | Measurement
  | "size"
  | "rules"
  | "volume"
  | "edits"
  | "compactSize"
  | "alerts"
  | "length"
  | "roles"
  | "extent"
  | "findings"
  | "distribution"
  | "content"
  | "counts"
  | "paths"
  | "tokenCounts"
  | "patternCounts";
type Channel = Lexicon | Numeric;
export const minimumDocuments = 5;
export const gramScale = 4;

export const models = {
  size: ["size"],
  detectors: ["rules"],
  baseline: ["size", "rules"],
  bpe: ["bpe"],
  syntax: ["syntax"],
  grams: ["bpe", "syntax"],
  addBpe: ["size", "rules", "bpe"],
  addSyntax: ["size", "rules", "syntax"],
  addGrams: ["size", "rules", "bpe", "syntax"],
  volume: ["size", "rules", "volume"],
  edits: ["edits"],
  addEdits: ["size", "rules", "volume", "edits"],
  all: ["size", "rules", "volume", "edits", "bpe", "syntax"],
  compactBase: ["compactSize", "alerts"],
  compactVolume: ["compactSize", "alerts", "length"],
  compact: ["compactSize", "alerts", "roles"],
  detailedSize: ["extent", "distribution"],
  detailed: ["extent", "findings", "distribution"],
  withLength: ["extent", "findings", "distribution", "counts"],
  withSymbols: ["extent", "findings", "distribution", "content"],
  patternBase: ["extent", "findings", "paths"],
  patternVolume: ["extent", "findings", "paths", "tokenCounts"],
  patternModel: ["extent", "findings", "paths", "patternCounts"],
  ...variations,
} as const satisfies Record<string, readonly Channel[]>;
export type ModelName = keyof typeof models;

type Column = [name: string, center: number, scale: number];
type Vocabulary = { type: Lexicon; index: Map<number, number>; idf: number[]; unseen: number };
type Dense = { type: Numeric; columns: Column[] };
export type Encoder = Dense | Vocabulary;

// Expose only landing-time measurements. Labels, URLs, timestamps, IDs,
// cohort, historical flags and repository membership cannot enter X.
function numeric(input: Input, kind: Numeric) {
  const { size, volumes, edits, operations, additions, symbols } = input.tokens,
    { blocking, total, flags, kinds } = input.evidence;
  function values(): Record<string, number> {
    switch (kind) {
      case "size":
      case "compactSize":
        return { ...size, lines: size.added + size.removed };
      case "alerts":
      case "findings":
        return {
          blocking,
          total,
          weakened: Number(flags.includes("weakened")),
          growth: Number(flags.includes("growth")),
        };
      case "length":
        return { tokens: additions.tokens, ...volumes };
      case "roles":
        return { distinct: additions.distinct, call: edits.call, ...operations };
      case "volume":
        return volumes;
      case "edits":
        return edits;
      case "rules":
        return { blocking, total };
      case "distribution":
        return symbols.distribution;
      case "extent": {
        const d = symbols.distribution;
        return {
          lines: size.added + size.removed,
          added: size.added,
          code: additions.lines,
          characters: additions.characters,
          files: d["all.files"]!,
          mainLines: d["primary.lines"]!,
          mainChars: d["primary.characters"]!,
          mainFiles: d["primary.files"]!,
          testLines: d["test.lines"]!,
          testFiles: d["test.files"]!,
        };
      }
      case "content": {
        const { scope, shapes, common, exposure } = symbols;
        return { mass: additions.mass, added: operations.added, scope, shapes, common, exposure };
      }
      case "counts":
        return { tokens: additions.tokens, ...volumes };
      case "paths":
      case "tokenCounts":
      case "patternCounts":
        return profileFeatures(input.tokens.profile, kind);
      default:
        if (!input.review) throw new Error("Missing operation features");
        return measurements(kind, input.review, input.evidence);
    }
  }
  const x = new Map(Object.entries(values()).map(([k, v]) => [k, Math.log1p(v)]));
  if (kind === "rules") for (const flag of [...flags, ...kinds]) x.set("flag/" + flag, 1);
  return x;
}

const detailed = (kind: Numeric) =>
  [
    "extent",
    "findings",
    "distribution",
    "content",
    "counts",
    "paths",
    "tokenCounts",
    "patternCounts",
  ].includes(kind);
const compact = (kind: Numeric) =>
  detailed(kind) || ["compactSize", "alerts", "length", "roles"].includes(kind);
function fitDense(kind: Numeric, data: Input[]): Dense {
  const rows = data.map((row) => numeric(row, kind));
  const columns: Column[] = [];
  const keys = new Set(rows.flatMap((r) => [...r.keys()]));
  for (const key of [...keys].sort()) {
    const mean = rows.reduce((s, r) => s + (r.get(key) ?? 0), 0) / rows.length;
    const sd = Math.sqrt(rows.reduce((s, r) => s + ((r.get(key) ?? 0) - mean) ** 2, 0) / rows.length);
    if (kind.startsWith("change")) columns.push([key, mean, Math.max(0.3, sd)]);
    else if (sd >= 1e-9 || compact(kind))
      columns.push([key, mean, compact(kind) ? Math.max(0.25, sd) : key.startsWith("flag/") ? 1 : sd]);
  }
  return { type: kind, columns };
}

export function vocabulary(kind: Lexicon, data: Input[]): Vocabulary {
  const frequency = new Map<number, number>();
  for (const row of data) {
    const pairs = row.tokens[kind];
    for (let i = 0; i < pairs.length; i += 2) {
      const key = pairs[i]!;
      frequency.set(key, (frequency.get(key) ?? 0) + 1);
    }
  }
  const index = new Map<number, number>(),
    idf: number[] = [];
  for (const [key, df] of frequency)
    if (df >= minimumDocuments) {
      index.set(key, idf.length);
      idf.push(1 + Math.log((data.length + 1) / (df + 1)));
    }
  return { type: kind, index, idf, unseen: 1 + Math.log(data.length + 1) };
}

export function vector(input: Input, encoder: Encoder): Vector {
  if ("columns" in encoder) {
    const x = numeric(input, encoder.type);
    return {
      index: Uint32Array.from(encoder.columns, (_, i) => i),
      value: Float64Array.from(encoder.columns, ([key, mean, scale]) => {
        const z = ((x.get(key) ?? 0) - mean) / scale;
        if (encoder.type.startsWith("change")) return Math.max(-4, Math.min(4, z)) * reviewScale;
        return compact(encoder.type)
          ? (Math.max(-3, Math.min(3, z)) * 0.25) /
              Math.sqrt((detailed(encoder.type) ? 4 : 3) * encoder.columns.length)
          : z;
      }),
    };
  }
  const pairs = input.tokens[encoder.type];
  const index: number[] = [],
    value: number[] = [];
  let norm = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const j = encoder.index.get(pairs[i]!);
    if (j === undefined) continue;
    const v = (1 + Math.log(pairs[i + 1]!)) * encoder.idf[j]!;
    index.push(j);
    value.push(v);
    norm += v * v;
  }
  const factor = norm ? gramScale / Math.sqrt(norm) : 0;
  return { index: Uint32Array.from(index), value: Float64Array.from(value, (x) => x * factor) };
}

export function block(encoder: Encoder, data: Input[]): Block {
  return {
    width: "columns" in encoder ? encoder.columns.length : encoder.idf.length,
    rows: data.map((r) => vector(r, encoder)),
  };
}

export function fitChannels(train: Input[], names: readonly ModelName[]) {
  const channels = new Set<Channel>();
  for (const name of names) for (const id of models[name]) channels.add(id);
  return new Map(
    [...channels].map((id) => {
      const encoder = id === "bpe" || id === "syntax" ? vocabulary(id, train) : fitDense(id, train);
      return [id, { encoder, block: block(encoder, train) }];
    }),
  );
}
export type Classifier = {
  name: ModelName;
  encoders: Encoder[];
  weights: Float64Array;
  steps: number;
  loss: number;
};

export function fit(
  name: ModelName,
  channels: ReturnType<typeof fitChannels>,
  labels: number[],
  offsets?: Block,
): Classifier {
  const inputs = models[name].map((id) => channels.get(id)!);
  const blocks = inputs.map((c) => c.block);
  const fitted = logistic(offsets ? [...blocks, offsets] : blocks, labels);
  const width = 1 + blocks.reduce((sum, b) => sum + b.width, 0);
  return {
    name,
    encoders: inputs.map((c) => c.encoder),
    ...fitted,
    weights: fitted.weights.slice(0, width),
  };
}

export function classify(classifier: Classifier, input: Input) {
  return predictRow(
    classifier.encoders.map((e) => block(e, [input])),
    0,
    classifier.weights,
  );
}

// No outcome labels. Rare and common rank the same n-grams in opposite
// directions. Code-free changes have no token evidence in either direction.
export function rawScores(input: Input, vocab?: Vocabulary) {
  const { bpe, size, edits, volumes, additions, symbols } = input.tokens;
  const flag = (key: string) => Number(input.evidence.flags.includes(key));
  let information = 0,
    total = 0;
  for (let i = 0; i < bpe.length; i += 2) {
    total += bpe[i + 1]!;
    if (vocab) {
      const j = vocab.index.get(bpe[i]!);
      information += j === undefined ? 1 : (vocab.idf[j]! - 1) / (vocab.unseen - 1);
    }
  }
  const rare = bpe.length ? information / (bpe.length / 2) : 0;
  return {
    lines: size.added + size.removed,
    added: size.added,
    net: size.added - size.removed,
    codeAdded: additions.lines,
    characters: additions.characters,
    primaryCharacters: symbols.distribution["primary.characters"]!,
    scope: symbols.scope,
    shapes: symbols.shapes,
    addedLength: additions.tokens,
    diversity: additions.distinct,
    mass: additions.mass,
    files: size.files,
    growth: flag("growth"),
    blocked: flag("blocked"),
    weakened: flag("weakened"),
    calibrated: flag("calibrated-blocked"),
    bpeLength: volumes.bpeTokens,
    repetition: total ? 1 - bpe.length / 2 / total : 0,
    ...(vocab && { rare, common: bpe.length ? 1 - rare : 0 }),
    contexts: edits.sourceAdded + edits.sourceRemoved,
    operations: edits.branch + edits.call + edits.exit + edits.async + edits.write,
  };
}
