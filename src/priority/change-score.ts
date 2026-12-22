import { editTokens } from "../edit-tokens.js";
import type { Observation } from "./tokenizer.js";
import type { RegionCounts } from "./regions.js";

// The rule is for comparing changes within a project. Coefficients are
// fixed before the new study. No scores or outcome labels from the current
// repository are required, including when it has no previous changes.
export function changeTokens(input: Pick<Observation, "counts">, regions: RegionCounts) {
  const { units, effects: edit } = editTokens(input);
  const n = (k: string) => {
    const x = Object.hasOwn(input.counts, k) ? input.counts[k]! : 0;
    if (!Number.isFinite(x) || x < 0) throw new Error("Invalid change measurement " + k);
    return x;
  };
  if (!Number.isSafeInteger(regions.repeatedActionRegions) || regions.repeatedActionRegions < 0)
    throw new Error("Invalid regional count");
  const log = (k: string) => Math.log1p(n(k));
  const effects = {
    scope:
      log("file.ext") +
      0.5 * Math.log1p(n("file.edited") + n("file.dir")) +
      0.5 * (log("file.root") - log("file.docs.n")) +
      0.25 * (log("file.edited") - log("new.n")),
    size: 0.25 * (Math.log1p(Math.min(128, n("added"))) + Math.log1p(Math.min(256, n("lines")))),
    activity: 0.5 * (log("past.folder.peak") - log("past.src.n")),
    message:
      0.5 * (log("title") + log("title.distinct")) +
      0.25 * (log("body.distinct") + log("details.cases")) +
      0.5 * (n("subject.infra") - n("subject.maintenance")) +
      0.25 * (n("subject.cond") + n("subject.bound") + n("subject.tooling")),
    repeatedMessage: -4 * n("past.title.nearest") - n("past.body.weighted") - n("past.body.nearest"),
    repeatedPaths:
      n("past.path.rCommon") - n("past.path.rMost") - 2 * n("past.path.nearest") - 2 * n("past.file.rHot"),
    repeatedCode: edit.repeatedCode,
    actions: edit.actions,
    names: edit.names,
    tests: edit.tests,
    revisited: 0.25 * Math.log1p(regions.repeatedActionRegions),
  };
  const score = Object.values(effects).reduce((sum, value) => sum + value, 0);
  if (!Number.isFinite(score)) throw new Error("Invalid change score");
  return { score, units, regions, effects };
}
