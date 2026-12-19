import { weakeningKinds } from "./calibration.js";
import { predict, type Prediction } from "./prediction.js";

type BlockingGroup = "weakening" | "otherBlocking" | "noBlocking";

// Classify each finding before aggregating. An informational test finding
// beside an unrelated blocker must never become a blocking test change.
export function blockingGroup(findings: { kind: string; severity: string }[]): BlockingGroup {
  let other = false;
  for (const finding of findings) {
    if (finding.severity !== "blocking") continue;
    if (weakeningKinds.has(finding.kind)) return "weakening";
    other = true;
  }
  return other ? "otherBlocking" : "noBlocking";
}

type Sample = { blocking: BlockingGroup; stratum: string; observed: string[] };

function contrast({ delta, relativeRisk, interval95, adjusted }: Prediction) {
  return { delta, relativeRisk, interval95, adjusted };
}

// Compare the two exposed groups separately to the same pool of landings
// without blockers. Matching may retain a different subset in each pair.
export function compareWeakening(rows: Sample[], outcomes: string[]) {
  function compare(id: string, group: Exclude<BlockingGroup, "noBlocking">) {
    const pair = rows
      .filter((r) => r.blocking === group || r.blocking === "noBlocking")
      .map((r) => ({ signals: [r.blocking], stratum: r.stratum, positive: r.observed.includes(id) }));
    return predict(pair, [group], false)[0]!;
  }
  return Object.fromEntries(
    outcomes.map((id) => {
      const weak = compare(id, "weakening");
      const other = compare(id, "otherBlocking");
      return [
        id,
        {
          weakening: weak.flagged,
          otherBlocking: other.flagged,
          noBlocking: weak.unflagged,
          vsNoBlocking: { weakening: contrast(weak), otherBlocking: contrast(other) },
        },
      ];
    }),
  );
}
