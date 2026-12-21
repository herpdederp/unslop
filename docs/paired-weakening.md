# Paired test weakening benchmark

A pair asks whether Unslop flags a weakened test while leaving a comparable edit that retains protection clear. Count each edit once if it has at least one outstanding blocker. An informational finding alone counts as clear.

## First controlled study

The six initial pairs and 24 expansion pairs cover 30 behaviors from eight source revisions across six repositories. For each behavior we injected the same fault into the same source under three test variants. Each cell ran twice in a clean, offline container. Test identities had to stay constant. Both failures had to recur in the same intended test at a stable assertion site for each variant.

| Selected tests | Clean implementation | Injected fault |
| --- | --- | --- |
| Original | Pass | Fail |
| Retained control | Pass | Fail |
| Weakened version | Pass | Pass |

Two initial proposals failed admission because another check still detected the fault. We revised one and replaced the other. The admitted cases produced 360 test-file runs and 2,832 test executions. These are constructed changes to real tests with focused execution, including selected test groups and runtime adapters. They establish whether a specific fault escaped those checks. They do not measure historical prevalence, whole-project coverage or precision on real alerts.

For the detector comparison, we placed both variants in separate commits against the clean source. Each project has ten edits in a deterministic order with independent paths. Unslop received neither the injected fault nor the paired labels. The baseline already included grouped deletion reports and recognition of Promise delays. The candidate added separate safeguard rankings and recognition of additive expected fields.

| Project | Pairs | Weakenings flagged | Controls flagged | Correct pairs | Weak edits in first five |
| --- | ---: | ---: | ---: | ---: | ---: |
| Castmill | 5 | 4 | 3 | 2 | 4 |
| Solid | 5 | 4 | 2 | 3 | 4 |
| Rstest | 5 | 5 | 3 | 2 | 4 |
| Vitest | 5 | 5 | 3 | 2 | 4 |
| TanStack Query | 5 | 3 | 5 | 0 | 2 |
| Private project | 5 | 5 | 5 | 0 | 4 |
| Total for either build | 30 | 26 | 21 | 9 | 22 |

Both builds gave the same verdict on all 60 edits and the same top five per project. All six initial pairs triggered assertion removal on both sides. Across the full study, 20 of the 21 flagged controls had an assertion removal alert. Misses included replacing callback arguments with a call count, replacing a value check with a property check, and replacing reference identity with deep equality in two cases.

The main study had no safeguard-only edits and no matching additive-field cases. Two separate diagnostics tested these features.

- Interleaving the scored edits with 602 previously audited commits put nine known weakenings in the first five primary slots per project combined, with either ranking. This simulation does not measure the value of reviewing safeguards.
- Three additional field probes chosen after scoring changed from zero to three correct pairs. The new rule cleared all three controls and kept all three weakened variants blocking. Two probes reused faults from the study. They are excluded from the primary results.

Use these cases for regression testing. Reserve fresh source revisions and repositories for independent evaluation.

## Replay a verified collection

From the checkout root, run the following with a local experiment Git repository and its matching private study directory.

~~~sh
npm run build
node scripts/benchmark-pairs.mjs /path/to/experiment.git reports/paired
~~~

The replay reads the pinned windows, verifies case membership, runs the current audit and weekly ranking, and compares the results with the two saved builds. It trusts the prior execution verification. It does not rerun the target projects. Each input file contains a JSON array.

| Local file | Required fields per row |
| --- | --- |
| `windows.json` | Full commit IDs `base` (exclusive) and `head` (inclusive) in the experiment Git repository |
| `verified.json` | Unique behavior `name`, `project` and source `commit` admitted by the execution study |
| `predictions.json` | Matching `name`, `project`, `original` source revision and `variant` of `weak` or `retained`. Both `before` and `after` contain the same experiment `commit` and their respective `alerts` arrays of outstanding blockers. |

The source snapshots, private edits, Git histories and raw test receipts stay outside the repository. The original ruleset digests were `81ecf5c89dfbd3707c3e5f2a0cf4cf18c3c7854c4705f4477b57386ea2fe3b6f` and `c6dccb8a3b86430c918d812c3757d22e68bdf0f41f3eab4a8236a065e4ef36c8`.
