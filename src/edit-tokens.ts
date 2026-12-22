import type { Observation } from "./priority/tokenizer.js";

// A hand-written review order. It needs neither outcome labels nor a fitted
// vocabulary. Use the same bounded lexer in the CLI and the replay. In
// particular, add.sub is a set difference across both sides of the patch.
// A rename in a hundred places can still introduce just one new subword.
export function editTokens({ counts }: Pick<Observation, "counts">) {
  function count(k: string) {
    const value = Object.hasOwn(counts, k) ? counts[k]! : 0;
    if (!Number.isFinite(value) || value < 0) throw new Error("Invalid edit measurement " + k);
    return value;
  }
  const log = (key: string) => Math.log1p(count(key));
  const units = {
    actionHunks: count("edit.task"),
    newNameParts: count("add.sub"),
    testTerms: count("tests.distinct"),
  };
  const effects = {
    actions: 0.5 * Math.log1p(units.actionHunks),
    names: 0.5 * Math.log1p(units.newNameParts),
    tests: 0.25 * Math.log1p(units.testTerms),
    // Extra lines distinguish small changes. Stop crediting bulk additions
    // at 64. The other components still read up to the tokenizer's limits.
    scope:
      0.5 * (log("file.ext") + log("file.edited") - log("file.docs.n")) +
      0.25 * (log("file.root") + Math.log1p(Math.min(64, count("added")))),
    message:
      0.5 * (log("title.distinct") + count("subject.infra") - count("subject.maintenance")) +
      0.25 * (log("body.distinct") + log("details.cases") + count("subject.cond") + count("subject.bound")),
    activity: 0.25 * log("past.folder.peak") - 0.125 * log("past.src.n"),
    repeatedContext:
      -2 * count("past.title.nearest") -
      count("past.body.weighted") -
      count("past.path.nearest") -
      0.5 * count("past.file.rHot"),
    repeatedCode: -0.5 * (count("past.op.nearest") + count("past.pair.nearest")),
  };
  const score = Object.values(effects).reduce((a, b) => a + b, 0);
  if (!Number.isFinite(score)) throw new Error("Nonfinite edit score");
  return { score, units, effects };
}
