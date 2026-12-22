import { calibrate } from "../audit/calibration.js";
import { signals } from "../audit/factories.js";
import { landings, type Revision } from "../audit/history.js";
import { checkEvidence } from "../evidence/check.js";
import { gitTests } from "../evidence/test-context.js";

// Same first-parent check, context and calibration as audit(). Never inspect
// a later revision, attribution, claim, fix, or end-of-window resolution.
export function* detect(repo: string, rows: Revision[]) {
  const tests = gitTests(repo);
  for (const { changes, commit, parent, skipped, committedAt, subject } of landings(repo, rows)) {
    if (skipped.length || !changes.length) throw new Error("Incomplete or empty landing " + commit);
    const { findings, counts, blocking } = checkEvidence(changes, [], false, [], {
      subject,
      skipped: 0,
      lookup: tests(parent),
    });
    const calibration = calibrate(changes, findings);
    const flags = signals({ committedAt, findings, skipped, calibration });
    const kinds = [...new Set(findings.map((f) => f.severity + "/" + f.kind))].sort();
    yield {
      commit,
      flags: flags.sort(),
      kinds,
      blocking,
      total: findings.length,
      incomplete: counts.incomplete,
      partialImports: !!counts.partialImportTargets?.length,
    };
  }
}

export type Evidence = ReturnType<typeof detect> extends Generator<infer T> ? T : never;
