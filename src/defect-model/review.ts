import type { Evidence } from "./evidence.js";
import { lambda, type Block } from "./logistic.js";
import type { OperationProfile } from "./operations.js";
import type { ContextProfile } from "./context.js";

// The only text feature outside the diff is the first line of the original
// Git message. Keep just these bits. No people, project names, dates or links.
export function intent(subject: string) {
  return {
    maintenance: Number(
      /\b(?:chore|build|ci|bump|release|dependency|deps?|versions?|upgrade|bot|publish|update)\b/i.test(
        subject,
      ),
    ),
    documentation: Number(
      /\b(?:docs?|tests?|examples?|spec|readme|website|typo|lint|documentation|changeset|snapshot)\b/i.test(
        subject,
      ),
    ),
    fix: Number(
      /\b(?:fix(?:es|ed)?|bugfix|regression|revert|correct|restore|resolve|handle|avoid|prevent|broken|crash|wrong|missing|ensure|patch|bug|errors?|fails?|failure)\b/i.test(
        subject,
      ),
    ),
    refactor: Number(
      /\b(?:refactor|cleanup|tidy|style|simplify|migrate|rename|remove|drop)\b/i.test(subject),
    ),
    feature: Number(
      /\b(?:feat|feature|new|add|support|allow|introduce|implement|enable|change|improve|use)\b/i.test(
        subject,
      ),
    ),
    breaking: Number(/\b(?:break|breaking|deprecat\w+|major|minor)\b/i.test(subject)),
  };
}

export type Review = {
  profile: OperationProfile;
  title: ReturnType<typeof intent>;
  context?: ContextProfile;
};
export const editModels = {
  changeBase: ["changeSize", "changeAlerts"],
  changeTokens: ["changeSize", "changeAlerts", "changeContent"],
  changeContext: ["changeSize", "changeAlerts", "changeTitle"],
  changeVolume: ["changeSize", "changeAlerts", "changeTitle", "changeCounts"],
  changeModel: ["changeSize", "changeAlerts", "changeTitle", "changeContent"],
  changeFull: ["changeSize", "changeAlerts", "changeTitle", "changeCounts", "changeContent"],
  changeOnly: ["changeContent"],
} as const;
const environment = ["changeSize", "changeAlerts", "changeTitle", "changeEnvironment"] as const;
export const contextModels = {
  contextBase: environment,
  contextVolume: [...environment, "changeCounts"],
  contextEdits: [...environment, "changeContent"],
  contextOnly: [...environment, "changeSurroundings"],
  contextModel: [...environment, "changeContent", "changeSurroundings"],
  contextFull: [...environment, "changeCounts", "changeContent", "changeSurroundings"],
} as const;
export const variations = { ...editModels, ...contextModels };
export type Measurement = (typeof variations)[keyof typeof variations][number];

export function measurements(
  channel: Measurement,
  review: Review,
  evidence: Evidence,
): Record<string, number> {
  const {
    size,
    groups: { new: fresh, existing, tests, support },
    changes,
    clipped,
  } = review.profile;
  switch (channel) {
    case "changeSize":
      return {
        added: size.added,
        primary: size.primary,
        primaryFiles: size.primaryFiles,
        files: size.files,
        primaryChars: existing.chars,
        newChars: fresh.chars,
        testChars: tests.chars,
        supportChars: support.chars,
        removedChars: existing.removedChars,
        supportDeleted: support.removed,
        clipped: Number(clipped),
      };
    case "changeAlerts":
      return {
        blocking: evidence.blocking,
        total: evidence.total,
        ...Object.fromEntries(
          ["new-conditional", "protected", "growth", "weakened"].map((k) => [
            k,
            Number(evidence.flags.includes(k)),
          ]),
        ),
      };
    case "changeTitle":
      return review.title;
    case "changeCounts":
      return {
        main: existing.tokens,
        new: fresh.tokens,
        test: tests.tokens,
        support: support.tokens,
        deleted: existing.removedTokens,
      };
    case "changeContent":
      return changes;
    case "changeEnvironment":
    case "changeSurroundings": {
      if (!review.context) throw new Error("Missing source context");
      if (channel === "changeEnvironment") return review.context.size;
      const { counts, usage } = review.context;
      return {
        partialOperations: counts.operations.partial,
        partialNames: counts.names.partial,
        knownControl: counts.control.known,
        knownPatterns: counts.all.known,
        uses: usage,
        newOperations: counts.operations.unseen,
        newControl: counts.control.unseen,
      };
    }
  }
}

// Multiplying standardized predictors by this constant is equivalent to
// ridge regularization C=0.001 with the summed-loss solver. Separate offsets
// absorb differences in reporting rate across the training projects. Omit
// the offsets at prediction time, including for the deployment weights.
export const reviewScale = Math.sqrt(lambda * 0.001);
export function projectOffsets(training: string[]): Block {
  const projects = new Map([...new Set(training)].map((repo, i) => [repo, i]));
  return {
    width: projects.size,
    rows: training.map((repo) => ({
      index: Uint32Array.of(projects.get(repo)!),
      value: Float64Array.of(5 * reviewScale),
    })),
  };
}

export function activity(profile: OperationProfile) {
  const {
    changes,
    groups: { existing, new: fresh, tests },
  } = profile;
  const combine = (value: number, support: number) => Math.log1p(value) + 0.25 * Math.log1p(support);
  return {
    activity: combine(changes.byFile, changes.testNames),
    activityLines: combine(existing.lines + fresh.lines, tests.lines),
    activityChars: combine(existing.chars + fresh.chars, tests.chars),
    activityCount: combine(existing.tokens + fresh.tokens, tests.tokens),
    activityFiles: combine(existing.files + fresh.files, tests.files),
    changedOperations: changes.added,
    operationKinds: changes.byFile,
  };
}

// One fixed, training-free ranking. Give extra weight to changed behavior
// in replacement hunks. A mild line discount reduces the review cost of
// the queue. Controls use exactly the same discount and test weight.
export function editPriority(profile: OperationProfile, lines: number) {
  const {
    changes,
    groups: { existing, new: fresh, tests },
  } = profile;
  const discount = 0.3 * Math.log1p(lines / 100);
  const combine = (code: number, test: number) => Math.log1p(code) + 0.35 * Math.log1p(test) - discount;
  return {
    editPriority: combine(changes.added + changes.replaced, changes.testNames),
    editCharacters: combine(existing.chars + fresh.chars, tests.chars),
    editLines: combine(existing.lines + fresh.lines, tests.lines),
    editCount: combine(existing.tokens + fresh.tokens, tests.tokens),
    editFiles: combine(existing.files + fresh.files, tests.files),
  };
}
