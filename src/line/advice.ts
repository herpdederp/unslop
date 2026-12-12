import { z } from "zod";
import { match } from "../analysis/duplicates.js";
import { unique } from "../core.js";
import type { Records } from "../records/contract.js";
import type { Change, State } from "./state.js";
import type { Decision } from "./verdict.js";

export function requestImprovements(s: State, c: Change, d: Decision, records: Records) {
  const messages: string[] = [];
  function request(code: string, text: string) {
    const tag = "request/" + code;
    if (c.advice.includes(tag)) return;
    c.advice.push(tag);
    messages.push(text);
    s.notices.push({
      at: d.at,
      reason: text,
      reference: d.execution,
      recipients: unique([s.policy.authority.maintainer, c.sponsor]),
    });
  }
  if (d.findings.includes("duplicate")) {
    const copies = z
      .array(z.object({ match }))
      .safeParse(records.build?.checks.find((k) => k.check === "duplicates")?.detail);
    const existing = copies.data?.[0]?.match;
    const symbol = existing?.symbol && /^[\w$]+$/.test(existing.symbol) ? " (" + existing.symbol + ")" : "";
    request(
      "duplicate",
      "Check for reuse" +
        (existing
          ? " in " + existing.path + " at line " + existing.line + symbol
          : " in the symbol index") +
        ".",
    );
  }
  if (d.findings.some((f) => f.startsWith("zero-kill/")))
    request(
      "zero-kill",
      "Improve the changed tests that cover five or more mutants without killing any. Check the expected behavior.",
    );
  return messages;
}
