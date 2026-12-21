import { canonical } from "../core.js";
import { accepts } from "./domains.js";
import { execute, type Observation, type Results, type Scenario } from "./execute.js";
import { engineOf, type Plan, type Target } from "./plans.js";
import type { Data, Recorder } from "./model.js";

function ok(result: Observation) {
  return result.kind === "return" || result.kind === "undefined";
}
function comparable(a: Observation, b: Observation) {
  return (ok(a) && ok(b)) || (ok(a) && b.kind === "throw") || (ok(b) && a.kind === "throw");
}
function example(s: Scenario, outcomes: Observation[]) {
  return { mode: s.mode, inputs: s.calls, outcomes };
}
function orderNeutral(value: Data): Data {
  if (Array.isArray(value)) return value.map((v) => canonical(orderNeutral(v))).sort();
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, orderNeutral(v)]));
  return value;
}
type Match = { rule: string; title: string; assumption: string; priority: number; witness: Data };
function assess(p: Plan, results: Results, peer: Results | undefined, r: Recorder) {
  const { target: t, technique, scenarios } = p;
  const engine = engineOf(technique),
    stat = r.metrics[engine];
  const matches = new Map<string, Match>();
  function add(m: Match) {
    const current = matches.get(m.rule);
    if (
      !current ||
      m.priority > current.priority ||
      (m.priority === current.priority && canonical(m.witness).length < canonical(current.witness).length)
    )
      matches.set(m.rule, m);
  }
  const good = results.findIndex((steps) => steps.every(ok));
  const control = good < 0 ? undefined : example(scenarios[good]!, results[good]!);
  let agreements = 0,
    comparisons = 0;
  const supports = (target: Target, key: string, actual: Observation) => {
    const ex = target.examples.get(key);
    if (
      ex?.expected === undefined ||
      actual.kind !== "return" ||
      canonical(ex.expected) !== canonical(actual.value)
    )
      return;
    return { assertion: ex.loc, expected: ex.expected };
  };
  for (let i = 0; i < results.length; i++) {
    const seq = results[i]!,
      s = scenarios[i]!,
      a = seq[0]!;
    switch (technique) {
      case "property": {
        if (a.kind === "unsupported") {
          stat.skipped++;
          break;
        }
        stat.checks++;
        const failure = example(s, seq);
        const witness: Data = { failure };
        const seed = t.examples.get(canonical(s.calls[0]));
        if (seed) witness.example = seed.loc;
        if (seed?.expected !== undefined && !supports(t, canonical(s.calls[0]), a)) {
          add({
            rule: "test-example-disagrees",
            title: "Extracted implementation disagrees with a literal test expectation",
            assumption:
              "Run the original suite. The example can rely on mocks, setup, or a different module environment.",
            priority: 91,
            witness: { failure, assertion: seed.loc, expected: seed.expected },
          });
        }
        if (control) witness.control = control;
        if (a.kind === "nonfinite") {
          add({
            rule: "non-finite",
            title: "Produced " + a.number + " at " + a.path,
            priority: seed?.expected !== undefined ? 80 : control ? 57 : 35,
            assumption:
              "Numeric results should be finite. Check the valid input range and any documented sentinel.",
            witness,
          });
        } else if (a.kind === "throw") {
          if (control && ["TypeError", "RangeError", "ReferenceError"].includes(a.name))
            add({
              rule: "exception",
              title: a.name + " for a type-compatible input",
              priority: seed?.expected !== undefined ? 85 : a.name === "TypeError" ? 73 : 40,
              assumption:
                "An implicit runtime error may signal a missed edge case. Verify call-site preconditions and intentional rejection.",
              witness,
            });
        } else if (
          t.domain.output &&
          !accepts(t.domain.output, a.kind === "return" ? a.value : undefined)
        ) {
          const valid = results.findIndex(
            ([o]) => o && ok(o) && accepts(t.domain.output!, o.kind === "return" ? o.value : undefined),
          );
          add({
            rule: "return-shape",
            title: "Result contradicts the declared return type",
            priority: seed?.expected !== undefined ? 94 : t.public && valid >= 0 ? 77 : 64,
            assumption:
              "The explicit TypeScript return annotation is the contract. Check the result in the complete module.",
            witness: {
              failure,
              ...(seed ? { example: seed.loc } : {}),
              expected: t.domain.output,
              ...(valid >= 0 ? { control: example(scenarios[valid]!, results[valid]!) } : {}),
            } as Data,
          });
        }
        break;
      }
      case "differential": {
        const b = peer![i]![0]!;
        if (!comparable(a, b)) {
          stat.skipped++;
          break;
        }
        stat.checks++;
        comparisons++;
        if (canonical(a) === canonical(b)) {
          agreements++;
          break;
        }
        const key = canonical(s.calls[0]);
        const left = supports(t, key, a),
          right = supports(p.peer!, key, b);
        const claim = left ?? right;
        const witness: Data = { input: s.calls[0]!, left: a, right: b };
        if (left) witness.leftExample = left;
        if (right) witness.rightExample = right;
        const affirmative =
          claim && claim.expected !== null && claim.expected !== false && claim.expected !== "";
        add({
          rule: "implementations-disagree",
          title:
            left && right
              ? "Different expectations in both test suites"
              : claim
                ? "Peer differs on a reproduced test example"
                : "Matching input signatures produce different outcomes",
          priority:
            left && right
              ? 25
              : affirmative && t.public && p.peer!.public
                ? 96
                : affirmative
                  ? 77
                  : claim
                    ? 65
                    : 60,
          assumption:
            "The names and input types suggest a common rule. Confirm that both implementations should agree.",
          witness,
        });
        break;
      }
      case "idempotence": {
        const b = seq[1];
        if (
          a.kind !== "return" ||
          !b ||
          !accepts(t.domain.params[0]!.shape, a.value) ||
          !comparable(a, b)
        ) {
          stat.skipped++;
          break;
        }
        stat.checks++;
        if (canonical(a) !== canonical(b))
          add({
            rule: "not-idempotent",
            title: "A second normalization changes the result",
            priority: t.domain.params.length === 1 && b.kind === "return" && b.value !== null ? 82 : 62,
            assumption:
              "A normalized result is usually stable on reapplication. Confirm that this function is intended to normalize in one pass.",
            witness: example(s, seq),
          });
        break;
      }
      case "symmetry":
      case "permutation": {
        const j = ++i,
          b = results[j]![0]!;
        if (!comparable(a, b)) {
          stat.skipped++;
          break;
        }
        const comparator = technique === "symmetry" && /^compare/.test(t.loc.name);
        if (
          comparator &&
          (a.kind !== "return" ||
            b.kind !== "return" ||
            typeof a.value !== "number" ||
            typeof b.value !== "number")
        ) {
          stat.skipped++;
          break;
        }
        stat.checks++;
        const equal =
          comparator && a.kind === "return" && b.kind === "return"
            ? Math.sign(a.value as number) === -Math.sign(b.value as number)
            : canonical(a) === canonical(b);
        if (
          !equal &&
          !(technique === "permutation" && canonical(orderNeutral(a)) === canonical(orderNeutral(b)))
        )
          add({
            rule:
              technique === "permutation"
                ? "order-sensitive"
                : comparator
                  ? "inconsistent-comparator"
                  : "asymmetric",
            title:
              technique === "permutation"
                ? "Reordering the same records changes the result"
                : "Swapping the inputs changes the expected relation",
            priority: comparator ? 85 : technique === "permutation" ? 79 : 78,
            assumption:
              technique === "permutation"
                ? "The operation appears order independent. Check explicit ordering, ties, floating point rounding and list presentation."
                : comparator
                  ? "A comparator should reverse its sign when arguments swap."
                  : "An equality, overlap or distance check is usually symmetric.",
            witness: { original: example(s, seq), transformed: example(scenarios[j]!, results[j]!) },
          });
        break;
      }
      case "sequence": {
        const shape = t.domain.params[0]!.shape;
        if (a.kind !== "return" || !accepts(shape, a.value)) {
          stat.skipped++;
          break;
        }
        for (const [step, outcome] of seq.entries()) {
          if (outcome.kind === "unsupported") {
            stat.skipped++;
            break;
          }
          stat.checks++;
          if (outcome.kind === "throw") {
            if (step > 0 && ["TypeError", "RangeError"].includes(outcome.name))
              add({
                rule: "event-sequence-exception",
                priority: 86,
                title: "A later event raises " + outcome.name,
                assumption: "Check whether this sequence is allowed and whether retries must be handled.",
                witness: example({ ...s, calls: s.calls.slice(0, step + 1) }, seq.slice(0, step + 1)),
              });
            break;
          }
          if (outcome.kind !== "return" || !accepts(shape, outcome.value)) {
            add({
              rule: "state-domain",
              priority: 82,
              title: "The next state cannot be used as input to this transition",
              assumption:
                "The result appears intended as the next state. Check for terminal values or a different return contract.",
              witness: example({ ...s, calls: s.calls.slice(0, step + 1) }, seq.slice(0, step + 1)),
            });
            break;
          }
        }
        break;
      }
      case "concurrency": {
        const serial = results[i + 1]!,
          reverse = results[i + 2]!;
        i += 2;
        if ([seq, serial, reverse].some((steps) => steps.length !== 2 || !steps.every(ok))) {
          stat.skipped++;
          break;
        }
        stat.checks++;
        if (canonical(seq) !== canonical(serial) && canonical(seq) !== canonical(reverse.toReversed()))
          add({
            rule: "non-serializable-result",
            title: "Overlapping operations match neither serial order",
            assumption:
              "Check whether these operations share state and should behave as one of the two serial orders.",
            priority: 92,
            witness: {
              concurrent: example(s, seq),
              firstThenSecond: example(scenarios[i - 1]!, serial),
              secondThenFirst: example(scenarios[i]!, reverse),
            },
          });
        break;
      }
      case "history": {
        const coldA = results[i + 1]![0]!,
          coldB = results[i + 2]![0]!;
        i += 2;
        if (!ok(coldA) || !(ok(coldB) || coldB.kind === "throw") || canonical(coldA) !== canonical(a)) {
          stat.skipped++;
          break;
        }
        for (const [j, cold] of [
          [1, coldB],
          [2, coldA],
        ] as const) {
          const warm = seq[j];
          if (warm?.kind === "throw" && cold.kind === "throw" && canonical(cold) === canonical(warm))
            continue;
          if (!warm || !comparable(cold, warm)) {
            stat.skipped++;
            break;
          }
          stat.checks++;
          if (canonical(cold) !== canonical(warm)) {
            add({
              rule: j === 2 && coldB.kind === "throw" ? "state-after-failure" : "prior-call-changes-result",
              title:
                j === 2 && coldB.kind === "throw"
                  ? "A failed call changes a later retry"
                  : "The same input changes after another call",
              priority: 84,
              assumption:
                "Check for stale or cross-record state. Counters and explicitly stateful APIs can differ intentionally.",
              witness: {
                sequence: example({ ...s, calls: s.calls.slice(0, j + 1) }, seq.slice(0, j + 1)),
                fresh: { input: s.calls[j]!, outcome: cold },
              },
            });
            break;
          }
        }
        break;
      }
    }
  }
  for (const m of matches.values()) {
    const evidence = (target: Target) => ({ hash: target.slice.hash, files: target.slice.files });
    const witness: Data = { observations: m.witness, source: evidence(t) };
    if (p.peer) {
      witness.peer = evidence(p.peer);
      witness.agreements = agreements;
      witness.comparisons = comparisons;
    }
    r.emit({
      ...m,
      engine,
      subject: t.loc,
      related: p.peer ? [p.peer.loc] : [],
      evidence: "repeated",
      priority:
        p.peer && (!agreements || agreements * 2 < comparisons) ? Math.min(m.priority, 42) : m.priority,
      witness,
    });
  }
}

export function experiments(plans: Plan[], r: Recorder) {
  const { runtime } = r;
  // Limit outstanding inputs and results; each subject runs twice, in new
  // contexts. Failed harness runs never become product findings.
  for (let start = 0; start < plans.length; start += 24) {
    const batch = plans.slice(start, start + 24);
    const jobs = batch.flatMap((p) =>
      (p.peer ? [p.target, p.peer] : [p.target]).map((t) => ({
        source: t.slice.source,
        scenarios: p.scenarios,
      })),
    );
    const results = execute(jobs, r.config.timeoutMs);
    let i = 0;
    for (const p of batch) {
      const left = results[i++]!,
        right = p.peer ? results[i++]! : undefined;
      const stat = r.metrics[engineOf(p.technique)];
      if ("failure" in left || (right && "failure" in right)) {
        stat.skipped += p.scenarios.length;
        const bad = "failure" in left ? left : right!;
        if ("failure" in bad) {
          if (bad.failure === "unstable") runtime.unstable++;
          runtime.incomplete.push({
            subject: bad === left ? p.target.loc : p.peer!.loc,
            reason: bad.failure,
          });
        }
        continue;
      }
      runtime.repeated += p.scenarios.length * (right ? 2 : 1);
      assess(p, left.results, right?.results, r);
    }
  }
}
