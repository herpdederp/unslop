import { readFileSync } from "node:fs";
import { z } from "zod";
import { hash, reason } from "../core.js";
import { checkEvidence } from "./check.js";
import { logFindings } from "./log.js";
import { workingChanges } from "./worktree.js";

export function scan(options: {
  repo: string;
  base: string;
  file?: string[];
  declarations?: string;
  log?: string;
  task?: string;
}) {
  const declarations =
    options.declarations === undefined
      ? []
      : z
          .array(z.strictObject({ edit: hash, reason }))
          .parse(JSON.parse(readFileSync(options.declarations, "utf8")));
  const { root, base, changes } = workingChanges(options.repo, options.base, options.file);
  const report = checkEvidence(changes, declarations, !!options.file?.length);
  const log = options.log ? logFindings(options.log, root, base, report, options.task) : undefined;
  return { root, changes, report: { base, ...report, log } };
}
