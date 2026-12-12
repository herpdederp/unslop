import { classes, DAY, deletionClasses, digest, risks, type Class, type Level } from "../core.js";
import { suspended } from "./schedule.js";
import type { State } from "./state.js";

export type Levels = Record<Class, Level>;
// Class-wide authority as of a controller transition. An individual candidate
// can still require a stricter review, e.g. for a full-history session.
export function effectiveLevels(s: State, at: number, enabled: boolean): Levels {
  const levels = {} as Levels;
  const off =
    !enabled || !s.enrolled || s.phase < 4 || s.pauses.length > 0 || s.incidents.some((i) => !i.closed);
  for (const tag of classes) {
    const decoy = s.decoys[tag];
    const stale =
      deletionClasses.some((k) => k === tag) &&
      (s.blockedInventory ||
        !decoy?.pass ||
        decoy.version !== digest([s.approved, s.policy.risk.inventory]) ||
        at - decoy.at >= 7 * DAY);
    const level = s.tracks[tag]?.earned ?? 0;
    levels[tag] =
      off || !level || stale || suspended(s, tag, at) ? 0 : (Math.min(level, risks[tag][1]) as Level);
  }
  return levels;
}
export function levelExposure(rows: { at: number; data: Levels }[], from: number, now: number) {
  const intervals = [...rows].sort((a, b) => a.at - b.at);
  const result = {} as Record<Class, { daysL0: number; daysL1: number; daysL2: number }>;
  for (const tag of classes) {
    const days: [number, number, number] = [0, 0, 0];
    for (const [i, row] of intervals.entries()) {
      const start = Math.max(from, row.at),
        end = Math.min(now, intervals[i + 1]?.at ?? now);
      if (end > start) days[row.data[tag] ?? 0] += (end - start) / DAY;
    }
    result[tag] = { daysL0: days[0], daysL1: days[1], daysL2: days[2] };
  }
  return result;
}
