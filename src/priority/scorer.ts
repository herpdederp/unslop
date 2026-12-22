import { z } from "zod";
import type { Observation } from "./tokenizer.js";

const channel = z.enum(["title", "path", "body"]);
const group = z.enum(["change", "volume", "message", "code", "tests", "findings"]);
export type Group = z.infer<typeof group>;
export type Channel = z.infer<typeof channel>;
export const modelSchema = z.strictObject({
  version: z.literal(1),
  training: z.int().positive(),
  cases: z.int().positive(),
  projects: z.int().positive(),
  intercept: z.number(),
  fields: z.array(z.tuple([group, z.string().min(1), z.number(), z.number().positive(), z.number()])),
  terms: z.array(z.tuple([channel, z.string().regex(/^[a-z]{2,22}$/), z.number()])),
});
export type Model = z.infer<typeof modelSchema>;

export function transform(raw: number, center: number, spread: number) {
  if (!Number.isFinite(raw) || raw < 0) throw new Error("Invalid token measurement");
  return Math.max(-5, Math.min(5, (Math.log1p(raw) - center) / spread));
}

// A compact, local linear score. The training-only project offsets are
// deliberately absent. The CLI emits aggregate effects, never source terms.
export function scorer(input: unknown) {
  const model = modelSchema.parse(input);
  if (model.cases >= model.training) throw new Error("Invalid model contrast");
  const weights = {
    title: new Map<string, number>(),
    path: new Map<string, number>(),
    body: new Map<string, number>(),
  };
  for (const [area, word, value] of model.terms) {
    if (weights[area].has(word)) throw new Error("Repeated vocabulary entry");
    weights[area].set(word, value);
  }
  const seen = new Set<string>();
  for (const [, key] of model.fields) {
    if (seen.has(key)) throw new Error("Repeated measurement " + key);
    seen.add(key);
  }
  return ({ counts, terms }: Observation) => {
    const effects = {
      intercept: model.intercept,
      change: 0,
      volume: 0,
      message: 0,
      code: 0,
      tests: 0,
      findings: 0,
      title: 0,
      body: 0,
      path: 0,
    };
    for (const [name, key, center, spread, w] of model.fields) {
      const raw = Object.hasOwn(counts, key) ? counts[key]! : 0;
      effects[name] += w * transform(raw, center, spread);
    }
    for (const area of ["title", "body", "path"] as const) {
      for (const term of terms[area]) effects[area] += weights[area].get(term) ?? 0;
    }
    const score = Object.values(effects).reduce((a, b) => a + b, 0);
    if (!Number.isFinite(score)) throw new Error("Nonfinite token score");
    return { score, effects };
  };
}

// Cost is one PR plus its changed lines divided by the setup allowance.
// With setup equal to the mean size of the queue, the total cost has two
// equal parts. The resulting score orders by model odds per unit of work.
export function byEffort(score: number, lines: number, setup: number) {
  if (
    !Number.isFinite(score) ||
    !Number.isSafeInteger(lines) ||
    lines < 0 ||
    !Number.isFinite(setup) ||
    setup < 1
  )
    throw new Error("Invalid review cost");
  return score - Math.log1p(lines / setup);
}
export function setupLines(sizes: readonly number[]) {
  if (!sizes.length || sizes.some((n) => n < 0 || !Number.isSafeInteger(n)))
    throw new Error("Invalid queue sizes");
  return Math.max(1, sizes.reduce((s, n) => s + n, 0) / sizes.length);
}
