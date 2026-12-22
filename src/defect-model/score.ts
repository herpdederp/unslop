import { type Patch } from "./diff.js";
import { type Method, patternMetrics, queue } from "./queue.js";
import { scoreAdditions } from "./tokens.js";

// Optional comparisons with the earlier JS/TS scanner and BPE experiments.
export function measure(files: Patch[], method: Method = "patterns") {
  const p = patternMetrics(files, method);
  const { additions, symbols } = scoreAdditions(files.filter((f) => !f.binary && !f.nonRegular));
  return {
    ...p,
    scope: symbols.scope,
    shapes: symbols.shapes,
    mass: additions.mass,
    codeAdded: additions.lines,
    characters: additions.characters,
    bpeTokens: additions.tokens,
    clipped: method === "patterns" || method === "incomingPatterns" ? p.clipped : additions.clipped,
    bpeClipped: additions.clipped,
  };
}

export function score(
  repo: string,
  head: string,
  after: string | undefined,
  method: Method,
  base?: string,
) {
  return queue(
    repo,
    head,
    after,
    (files) => {
      const metrics = measure(files, method);
      return { ...metrics, score: metrics[method] };
    },
    base,
  );
}
