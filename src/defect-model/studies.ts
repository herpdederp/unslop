import { evaluate, forward, leaveOneOut, type Fold, type Sample } from "./evaluate.js";
import { type ModelName } from "./model.js";
import { contextModels, editModels } from "./review.js";

export type Run = ReturnType<typeof evaluate>;
export const second: ModelName[] = [
  "detectors",
  "size",
  "baseline",
  "compact",
  "compactBase",
  "compactVolume",
  "detailedSize",
  "detailed",
  "withLength",
  "withSymbols",
];
export const third: ModelName[] = [...second, "patternBase", "patternVolume", "patternModel"];
export const fourth: ModelName[] = [
  "detectors",
  "size",
  "baseline",
  "detailed",
  "patternBase",
  "patternVolume",
  "patternModel",
  ...(Object.keys(editModels) as (keyof typeof editModels)[]),
];
export const fifth: ModelName[] = [
  ...fourth,
  ...(Object.keys(contextModels) as (keyof typeof contextModels)[]),
];
const weeks = (dev: Sample[], test: Sample[]) =>
  forward(dev, test, Date.parse("2026-10-01"), Date.parse("2026-11-19"));

// The extra review used a second, disjoint set of landings from three
// development projects. Exclude the entire project from the fitting set.
// Keep the first and second experiments separate after the new review
// has been used for feature selection.
export function* development(dev: Sample[], extra: Sample[]) {
  for (const fold of leaveOneOut(dev)) {
    const more = extra.filter((r) => r.label.repo === fold.name);
    yield evaluate({ ...fold, test: fold.test.concat(more) });
  }
}

export function* temporal(dev: Sample[], test: Sample[]) {
  for (const fold of weeks(dev, test)) yield evaluate(fold);
}

export function testProject(train: Sample[], test: Sample[], name: string, models?: ModelName[]) {
  const projects = new Set(test.map((s) => s.label.repo));
  if (train.some((s) => projects.has(s.label.repo))) throw new Error("Training includes test project");
  const fold: Fold = { name, train, test };
  return evaluate(fold, "defect", models);
}
