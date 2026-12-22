import { intentScores, type EditIntent } from "./intent.js";
import { DAY } from "../core.js";
import { horizon, type Label } from "./cohort.js";
import { block, fit, fitChannels, models, rawScores, type Input, type ModelName } from "./model.js";
import { predictRow } from "./logistic.js";
import { patternScores } from "./roles.js";
import { activity, contextModels, editPriority, projectOffsets, variations } from "./review.js";
import { exportWeights, scoreReview } from "./weights.js";

export type Sample = Input & { label: Label; editIntent?: EditIntent };
export type Prediction = Pick<Label, "commit" | "repo" | "time" | "cohort"> & {
  positive: boolean;
  product: boolean | null;
  clipped: boolean;
  code: boolean;
  incomplete: boolean;
  supported?: boolean;
  scores: Record<string, number>;
};
export type Fold = { name: string; train: Sample[]; test: Sample[]; cutoff?: number };

export function* leaveOneOut(data: Sample[]) {
  for (const [name, test] of Map.groupBy(data, (r) => r.label.repo))
    yield { name, train: data.filter((r) => r.label.repo !== name), test };
}

export function* forward(training: Sample[], evaluation: Sample[], from: number, until: number) {
  for (let cutoff = from; cutoff < until; cutoff += 7 * DAY) {
    const test = evaluation.filter(
      (r) => r.label.time >= cutoff && r.label.time < Math.min(until, cutoff + 7 * DAY),
    );
    if (test.length)
      yield {
        name: new Date(cutoff).toISOString().slice(0, 10),
        cutoff,
        train: training.filter((r) => r.label.time + horizon < cutoff),
        test,
      };
  }
}

export function split({ train, test, cutoff }: Fold, mixed = false) {
  if (!test.length) throw new Error("Empty evaluation");
  const commits = new Set([...test, ...train].map((r) => r.label.commit));
  if (commits.size !== train.length + test.length) throw new Error("Duplicate commit");
  if (
    cutoff !== undefined &&
    (train.some((r) => r.label.time + horizon >= cutoff) || test.some((r) => r.label.time < cutoff))
  )
    throw new Error("Training/test time overlap");
  const patches = new Set(test.map((r) => r.tokens.fingerprint).filter(Boolean));
  const other = mixed ? new Set(test.map((r) => r.tokens.profile.fingerprint).filter(Boolean)) : null;
  return train.filter(
    (r) =>
      (!r.tokens.fingerprint || !patches.has(r.tokens.fingerprint)) &&
      (!other || !r.tokens.profile.fingerprint || !other.has(r.tokens.profile.fingerprint)),
  );
}

export function evaluate(
  fold: Fold,
  endpoint: "defect" | "product" = "defect",
  names = Object.keys(models).filter(
    (k) => !k.startsWith("pattern") && !Object.hasOwn(variations, k),
  ) as ModelName[],
) {
  const operations = names.some((k) => Object.hasOwn(variations, k));
  const surrounding = names.some((k) => Object.hasOwn(contextModels, k));
  const mixed = operations || names.includes("patternBase");
  const train = split(fold, mixed);
  const target = (r: Sample) => {
    const value = r.label[endpoint];
    if (value === null) throw new Error("Outcome not assessed");
    return value;
  };
  const labels = train.map((r) => Number(target(r)));
  const events = labels.reduce((sum, y) => sum + y, 0);
  if (!events || events === train.length) throw new Error("No training contrast in " + fold.name);
  const channels = fitChannels(train, names);
  const offsets = operations ? projectOffsets(train.map((r) => r.label.repo)) : undefined;
  const classifiers = names.map((name) =>
    fit(name, channels, labels, Object.hasOwn(variations, name) ? offsets : undefined),
  );
  const encoder = channels.get("bpe")?.encoder;
  const vocab = encoder?.type === "bpe" ? encoder : undefined;
  const fitted = classifiers.find((c) => c.name === "contextModel");
  const model = fitted ? exportWeights(fitted) : undefined;
  const rows: Prediction[] = [];
  // Reuse the same test vectors for each ablation without holding the whole
  // evaluation set's TF-IDF matrices in memory.
  for (let start = 0; start < fold.test.length; start += 128) {
    const batch = fold.test.slice(start, start + 128);
    const vectors = new Map([...channels].map(([key, { encoder }]) => [key, block(encoder, batch)]));
    const scoring = classifiers.map((c) => ({
      ...c,
      inputs: models[c.name].map((key) => vectors.get(key)!),
    }));
    for (const [i, input] of batch.entries()) {
      const { commit, repo, time, cohort } = input.label;
      const scores: Record<string, number> = { prior: events / train.length, ...rawScores(input, vocab) };
      if (mixed) {
        // This study can discard n-grams after extraction.
        delete scores.repetition;
        Object.assign(scores, patternScores(input.tokens.profile));
      }
      if (operations) Object.assign(scores, activity(input.review!.profile));
      if (surrounding) Object.assign(scores, editPriority(input.review!.profile, scores.lines!));
      if (input.editIntent)
        Object.assign(scores, intentScores(input.editIntent, input.review!.profile, input.evidence.flags));
      for (const c of scoring) scores[c.name] = predictRow(c.inputs, i, c.weights);
      if (model && scoreReview(model, input.review!, input.evidence).score !== scores.contextModel)
        throw new Error("Exported context model disagrees with benchmark");
      rows.push({
        commit,
        repo,
        time,
        cohort,
        positive: target(input),
        product: input.label.product,
        clipped: operations
          ? input.review!.profile.clipped ||
            !!input.editIntent?.clipped ||
            (surrounding && !!(input.review!.context!.size.capped || input.review!.context!.size.clipped))
          : mixed
            ? input.tokens.profile.clipped
            : input.tokens.additions.clipped,
        ...(mixed && {
          supported: operations ? !!input.review!.profile.size.primary : !!input.tokens.profile.fingerprint,
        }),
        code: !!input.tokens.fingerprint,
        incomplete: input.evidence.incomplete || input.evidence.partialImports,
        scores,
      });
    }
  }
  return {
    name: fold.name,
    ...(model && { model }),
    training: train.length,
    events,
    duplicatePatches: fold.train.length - train.length,
    maxTrainingTime: new Date(Math.max(...train.map((r) => r.label.time))).toISOString(),
    features: Object.fromEntries([...channels].map(([k, v]) => [k, v.block.width])),
    steps: Object.fromEntries(classifiers.map((c) => [c.name, c.steps])),
    rows,
  };
}
