import { z } from "zod";
import type { Evidence } from "./evidence.js";
import type { Classifier } from "./model.js";
import { contextModels, measurements, reviewScale, type Review } from "./review.js";

// Persist only the fixed numeric transform and coefficients. The intercept
// is for an unseen repository. Training project offsets are never exported.
export const weights = z.strictObject({
  version: z.literal(1),
  intercept: z.number(),
  groups: z.array(
    z.strictObject({
      channel: z.enum(contextModels.contextModel),
      // Feature name, mean, standard deviation with floor, fitted weight.
      terms: z.array(z.tuple([z.string(), z.number(), z.number().positive(), z.number()])),
    }),
  ),
});
export type Weights = z.infer<typeof weights>;

export function exportWeights(fitted: Classifier): Weights {
  if (fitted.name !== "contextModel") throw new Error("Expected context model");
  let offset = 1;
  const groups = fitted.encoders.map((e) => {
    if (!("columns" in e)) throw new Error("Expected numeric features");
    return { channel: e.type, terms: e.columns.map((c) => [...c, fitted.weights[offset++]]) };
  });
  if (offset !== fitted.weights.length) throw new Error("Wrong number of coefficients");
  return weights.parse({ version: 1, intercept: fitted.weights[0], groups });
}

export function scoreReview(model: Weights, review: Review, evidence: Evidence) {
  let logit = model.intercept;
  const channels = contextModels.contextModel;
  if (model.groups.length !== channels.length) throw new Error("Incomplete context model");
  const effects: Record<string, number> = {};
  for (const [i, { channel, terms }] of model.groups.entries()) {
    if (channel !== channels[i]) throw new Error("Wrong model channel");
    const values = measurements(channel, review, evidence);
    const names = Object.keys(values).sort();
    if (terms.length !== names.length) throw new Error("Incomplete model measurements");
    let effect = 0;
    for (const [j, [name, mean, scale, coefficient]] of terms.entries()) {
      if (name !== names[j]) throw new Error("Unexpected model measurement");
      const z = (Math.log1p(values[name]!) - mean) / scale;
      const contribution = Math.max(-4, Math.min(4, z)) * reviewScale * coefficient;
      logit += contribution;
      effect += contribution;
    }
    effects[channel] = effect;
  }
  if (!Number.isFinite(logit)) throw new Error("Invalid context score");
  return { score: 1 / (1 + Math.exp(-logit)), effects };
}
