import { digest, requireThat, signed } from "../core.js";
import type { State } from "../line/state.js";
import type { Measurement } from "../policy.js";
import { receivePart } from "../records/transfers.js";
import { limits, parseJSON, proof, type Authorization, type Part } from "../transport.js";
import { envelope } from "./operations.js";
import type { Store } from "./records.js";

export function commandTransfer(store: Store, execute: (value: unknown) => Promise<unknown>) {
  return async (part: Part, bytes: Buffer, auth: Authorization) => {
    const result = await store.locked(async (j) => {
      const at = Date.now(),
        { actor, nonce, policy } = auth;
      const full = await j.latest<State>("line");
      const initial = full ? undefined : await j.latest<Measurement>("measurement");
      const key = full
        ? full.policy.authority.operators[actor]
        : initial?.maintainer === actor
          ? initial.publicKey
          : undefined;
      requireThat(
        key &&
          Math.abs(at - auth.at) < 300000 &&
          policy === (full?.approved ?? digest(initial)) &&
          signed(key, proof(part, bytes, auth), auth.signature),
        "invalid-operator",
        403,
      );
      requireThat(!(await j.latest("operator/" + nonce)), "command-replay", 409);
      return receivePart(j, "operator/" + actor, part, bytes, limits.commands, at, auth.at + 300000);
    });
    if (!Buffer.isBuffer(result)) return result;
    const value = envelope.parse(parseJSON(result));
    requireThat(
      value.actor === auth.actor &&
        value.nonce === auth.nonce &&
        value.policy === auth.policy &&
        value.at === auth.at,
      "unbound-command",
      403,
    );
    // Release the staging lock before taking the normal command transaction.
    // The command itself must still pass signature, replay and policy checks.
    return execute(value);
  };
}
