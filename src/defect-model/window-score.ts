// A small supervised baseline for the optional 2–4-token experiment.
// Inputs are packed (window hash, count) pairs produced by tokenize().
// Each window contributes at most one observation per PR during training.
// The edit tokenizer and its fixed review rule never load this table.
export type WindowWeights = {
  documents: number;
  cases: number;
  terms: [hash: number, documents: number, millionths: number][];
};

function checkPairs(pairs: Uint32Array) {
  if (pairs.length % 2) throw new Error("Expected packed window counts");
}

export function windowVocabulary(limit = 49_152, minimum = 4) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(minimum) || minimum < 1)
    throw new Error("Invalid vocabulary bounds");
  const docs = new Map<number, number>();
  function add(pairs: Uint32Array) {
    checkPairs(pairs);
    for (let i = 0; i < pairs.length; i += 2) {
      const key = pairs[i]!;
      if (!pairs[i + 1]) throw new Error("Empty window");
      docs.set(key, (docs.get(key) ?? 0) + 1);
    }
  }
  function finish() {
    const candidates = [];
    for (const [key, count] of docs) if (count >= minimum) candidates.push(key);
    candidates.sort((a, b) => docs.get(b)! - docs.get(a)! || a - b);
    return candidates.slice(0, limit).sort((a, b) => a - b);
  }
  return { add, finish };
}

// Preserve the relative odds from the frozen context model but match
// this TRAINING project's reporting rate. No new project is calibrated.
export function expectations(logits: number[], cases: number) {
  if (
    !Number.isSafeInteger(cases) ||
    cases < 0 ||
    cases > logits.length ||
    !logits.every((x) => Number.isFinite(x) && Math.abs(x) <= 100)
  )
    throw new Error("Invalid training group");
  if (!cases || cases === logits.length) return logits.map(() => Number(!!cases));
  const p = (logit: number, offset: number) => 1 / (1 + Math.exp(-logit - offset));
  let low = -160,
    high = 160;
  for (let step = 0; step < 60; step++) {
    const mid = (low + high) / 2;
    const sum = logits.reduce((a, s) => a + p(s, mid), 0);
    if (sum > cases) high = mid;
    else low = mid;
  }
  return logits.map((x) => p(x, (low + high) / 2));
}

const scale = 1_000_000;

export function countWindows(keys: number[]) {
  const dict = new Map<number, { documents: number; cases: number; expected: number }>();
  for (const key of keys) {
    if (key >>> 0 !== key || dict.has(key)) throw new Error("Invalid window ID");
    dict.set(key, { documents: 0, cases: 0, expected: 0 });
  }
  let documents = 0,
    cases = 0;
  function add(pairs: Uint32Array, positive: boolean, expected: number) {
    checkPairs(pairs);
    if (typeof positive !== "boolean" || !Number.isFinite(expected) || expected < 0 || expected > 1)
      throw new Error("Invalid training probability");
    documents++;
    cases += Number(positive);
    for (let i = 0; i < pairs.length; i += 2) {
      const entry = dict.get(pairs[i]!);
      if (!entry) continue;
      entry.documents++;
      entry.cases += Number(positive);
      entry.expected += expected;
    }
  }
  function finish(): WindowWeights {
    const terms: WindowWeights["terms"] = [];
    for (const [key, entry] of dict) {
      if (!entry.documents) continue;
      const weight = Math.log((entry.cases + 16) / (entry.expected + 16));
      terms.push([key, entry.documents, Math.round(weight * scale)]);
    }
    return { documents, cases, terms: terms.sort((a, b) => a[0] - b[0]) };
  }
  return { add, finish };
}

export function windowScore(model: WindowWeights) {
  if (
    !Number.isSafeInteger(model.documents) ||
    model.documents < 1 ||
    !Number.isSafeInteger(model.cases) ||
    model.cases < 0 ||
    model.cases > model.documents
  )
    throw new Error("Invalid training counts");
  const terms = new Map<number, { idf: number; weight: number }>();
  let previous = -1;
  for (const [key, n, weight] of model.terms) {
    if (
      key >>> 0 !== key ||
      key <= previous ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > model.documents ||
      !Number.isSafeInteger(weight) ||
      Math.abs(weight) > 40 * scale
    )
      throw new Error("Invalid window table");
    previous = key;
    terms.set(key, { idf: 1 + Math.log((model.documents + 1) / (n + 1)), weight });
  }
  return (pairs: Uint32Array) => {
    checkPairs(pairs);
    let used = 0,
      sum = 0,
      norm = 0,
      dot = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      const n = pairs[i + 1]!;
      if (!n) throw new Error("Empty window");
      const term = terms.get(pairs[i]!);
      if (!term) continue;
      used++;
      sum += term.weight;
      const tf = (1 + Math.log(n)) * term.idf;
      dot += term.weight * tf;
      norm += tf * tf;
    }
    return {
      used,
      distinct: pairs.length / 2,
      presence: used ? sum / (scale * Math.sqrt(used)) : 0,
      tfidf: norm ? dot / (scale * Math.sqrt(norm)) : 0,
    };
  };
}

// Control for the number and rarity of recognized windows. Collapse all
// fitted weights within a power-of-two band of training document counts.
// This preserves the vocabulary, normalization and per-term IDF. The
// scoring rule no longer sees which member of the band matched the PR.
export function frequencyControl(model: WindowWeights): WindowWeights {
  const bands = new Map<number, { sum: number; count: number }>();
  for (const [, n, weight] of model.terms) {
    const key = Math.floor(Math.log2(n));
    const bin = bands.get(key) ?? { sum: 0, count: 0 };
    bin.sum += weight;
    bin.count++;
    bands.set(key, bin);
  }
  return {
    documents: model.documents,
    cases: model.cases,
    terms: model.terms.map(([id, n]) => {
      const bin = bands.get(Math.floor(Math.log2(n)))!;
      return [id, n, Math.round(bin.sum / bin.count)];
    }),
  };
}
