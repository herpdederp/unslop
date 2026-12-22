import { lambda, logistic, type Block } from "../defect-model/logistic.js";
import { transform, type Model, type Channel, type Group } from "./scorer.js";
import type { Observation } from "./tokenizer.js";

export type TrainingRow = Observation & { project: string; positive: boolean };
export type Recipe = { fields: [Group, string][]; words: boolean };

// Use the existing solver. Rescaling all inputs by sqrt(lambda / 500)
// sets the effective penalty to 500 on the standardized coefficients.
const scale = Math.sqrt(lambda / 500);
const wordScale = scale * 0.75;
const offsetScale = scale * 3;
const channels: Channel[] = ["title", "path", "body"];

function vocabulary(samples: TrainingRow[], area: Channel) {
  const seen = new Map<string, { n: number; repos: Set<string> }>();
  const minimum = Math.max(25, Math.ceil(0.006 * samples.length));
  for (const row of samples) {
    // The tokenizer has already deduplicated terms within each channel.
    for (const word of row.terms[area]) {
      const entry = seen.get(word) ?? { n: 0, repos: new Set<string>() };
      entry.n++;
      if (entry.repos.size < 10) entry.repos.add(row.project);
      seen.set(word, entry);
    }
  }
  return [...seen]
    .filter(([, v]) => v.n >= minimum && v.n < 0.9 * samples.length && v.repos.size >= 10)
    .map(([w]) => w)
    .sort();
}

export function train(samples: TrainingRow[], recipe: Recipe) {
  const n = samples.length;
  if (!n) throw new Error("Empty training set");
  const projects = new Map([...new Set(samples.map((r) => r.project))].sort().map((p, i) => [p, i]));
  const fields: Model["fields"] = recipe.fields.map(([area, key]) => {
    let total = 0,
      squares = 0;
    for (const row of samples) {
      const raw = Math.log1p(row.counts[key] ?? 0);
      total += raw;
      squares += raw * raw;
    }
    const mean = total / n;
    return [area, key, mean, Math.sqrt(Math.max(0.05 ** 2, squares / n - mean * mean)), 0];
  });
  const terms: Model["terms"] = [];
  const lookup = {
    title: new Map<string, number>(),
    path: new Map<string, number>(),
    body: new Map<string, number>(),
  };
  if (recipe.words)
    for (const area of channels) {
      for (const word of vocabulary(samples, area)) {
        lookup[area].set(word, fields.length + projects.size + terms.length);
        terms.push([area, word, 0]);
      }
    }
  const width = fields.length + projects.size + terms.length;
  const block: Block = {
    width,
    rows: samples.map((row) => {
      const index: number[] = [],
        value: number[] = [];
      for (const [j, [, key, center, spread]] of fields.entries()) {
        const x = transform(row.counts[key] ?? 0, center, spread);
        if (x) {
          index.push(j);
          value.push(scale * x);
        }
      }
      index.push(fields.length + projects.get(row.project)!);
      value.push(offsetScale);
      if (recipe.words)
        for (const area of channels) {
          for (const word of row.terms[area]) {
            const i = lookup[area].get(word);
            if (i !== undefined) {
              index.push(i);
              value.push(wordScale);
            }
          }
        }
      return { index: Uint32Array.from(index), value: Float64Array.from(value) };
    }),
  };
  const targets = samples.map((r) => Number(r.positive));
  const { weights, steps } = logistic([block], targets);
  for (const [i, field] of fields.entries()) field[4] = scale * weights[1 + i]!;
  for (const [i, term] of terms.entries())
    term[2] = wordScale * weights[1 + fields.length + projects.size + i]!;
  const model: Model = {
    version: 1,
    training: n,
    cases: targets.reduce((a, b) => a + b, 0),
    projects: projects.size,
    intercept: weights[0]!,
    fields,
    terms,
  };
  return { model, steps };
}
