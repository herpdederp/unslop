import { digest, requireThat } from "../core.js";
import type { Policy } from "../policy.js";
import type { Journal } from "../records/store.js";
import { initialize, type State } from "../line/state.js";
import { reconcilePolicy } from "../line/governance.js";
import { tick } from "../line/schedule.js";
import { scheduleInspections } from "../inspection/probes.js";
import { effectiveLevels, type Levels } from "../line/exposure.js";
import { canEnforce, type Pilot } from "../line/phases.js";
import type { Store } from "./records.js";

export type Runtime = {
  initial: Policy;
  profile: string;
  externalDigest: () => string;
  key: string;
  challengeKey: string;
  webhookSecret: string;
  mode: "measure" | "check" | "land";
  sessionDirectory: string;
};
export type Transaction = { s: State; pilot: Pilot; j: Journal; at: number };
export class Transactions {
  constructor(
    readonly db: Store,
    readonly config: Runtime,
    readonly clock: () => number = Date.now,
  ) {}
  async run<T>(event: string, fn: (tx: Transaction) => Promise<T>) {
    return this.db.locked(async (j) => {
      const at = this.clock();
      const existing = await j.latest<State>("line"),
        s = existing ?? initialize(this.config.initial);
      const recorded = await j.latest<Pilot>("pilot"),
        pilot = recorded ?? { exits: [] };
      const previous = existing ? digest(s) : "",
        baseline = recorded ? digest(pilot) : "";
      if (existing)
        requireThat(s.policy.product.id === this.config.initial.product.id, "database-product-mismatch");
      reconcilePolicy(s, this.config.externalDigest(), at);
      tick(s, this.config.key, at);
      const result = await fn({ s, pilot, j, at });
      scheduleInspections(s, pilot, at);
      const levels = effectiveLevels(
        s,
        at,
        this.config.mode === "land" && canEnforce(s, pilot, this.config.profile),
      );
      const previousLevels = await j.latest<Levels>("levels");
      if (!previousLevels || digest(previousLevels) !== digest(levels))
        await j.save("levels", event, levels, at);
      if (previous !== digest(s)) await j.save("line", event, s, at);
      if (baseline !== digest(pilot)) await j.save("pilot", event, pilot, at);
      return result;
    });
  }
}
