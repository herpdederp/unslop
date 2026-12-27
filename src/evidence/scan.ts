import { readFileSync } from "node:fs";
import { z } from "zod";
import { hash, reason } from "../core.js";
import { checkEvidence } from "./check.js";
import { loadProfile } from "./profile.js";
import { logFindings } from "./log.js";
import { workingChanges } from "./worktree.js";
import { relatedChanges } from "./context.js";
import { gitTests } from "./test-context.js";
import { workingAreas } from "./package-index.js";
import { patchCoverage } from "./patch-coverage.js";
import { patchMutation } from "./patch-mutation.js";

export function scan(options: {
  repo: string;
  base: string;
  file?: string[];
  protect?: string[];
  unprotect?: string[];
  profile?: string;
  declarations?: string;
  log?: string;
  task?: string;
  coverage?: string;
  coverageRevision?: string;
  mutation?: string;
  mutationRevision?: string;
}) {
  const { protect, unprotect, reporters, profileDigest } = loadProfile(
    options.repo,
    options.profile,
    options.protect,
    options.unprotect,
  );
  const declarations =
    options.declarations === undefined
      ? []
      : z
          .array(z.strictObject({ edit: hash, reason }))
          .parse(JSON.parse(readFileSync(options.declarations, "utf8")));
  const { root, base, changes } = workingChanges(options.repo, options.base, options.file);
  const partial = !!options.file?.length;
  const lookup = gitTests(root)(base, partial);
  const areaOf = workingAreas(root, base, changes);
  const context = { unprotect, reporters, lookup, areaOf };
  let report = checkEvidence(changes, declarations, partial, protect, context);
  if (
    partial &&
    report.findings.some((f) =>
      [
        "test-deletion",
        "assertion-removed",
        "test-setup-changed",
        "mock",
        "file-moved",
        "test-moved",
        "test-moved-unverified",
        "test-renamed",
      ].includes(f.kind),
    )
  ) {
    const related = relatedChanges(root, base, changes);
    if (related.length)
      report = checkEvidence(changes, declarations, true, protect, { ...context, related });
  }
  const log = options.log ? logFindings(options.log, root, base, report, options.task) : undefined;
  const coverage =
    options.coverage !== undefined
      ? patchCoverage(root, base, changes, options.coverage, options.coverageRevision, options.repo)
      : undefined;
  const mutation =
    options.mutation !== undefined
      ? patchMutation(root, base, changes, options.mutation, options.mutationRevision, options.repo)
      : undefined;
  return {
    root,
    changes,
    report: {
      base,
      profileDigest,
      ...report,
      log,
      ...(coverage && { patchCoverage: coverage }),
      ...(mutation && { patchMutation: mutation }),
    },
  };
}
