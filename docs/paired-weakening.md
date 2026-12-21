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

## Follow-up on local variables, required values and identity

**Only the local-variable change was retained.** It separated 23 of the 30 pairs. The value and identity experiments introduced [false alarms on stronger or equivalent checks](weakening-challenges.md). We also compared the changes on [historical test edits](historical-weakening.md).

We compared the merged P1 implementation at `55c9286` with each change enabled in isolation and then together. The test-only histories and case labels were unchanged. The cases informed the design of the rules, so these are development results.

| Enabled changes | Weak edits flagged | Controls flagged | Correct pairs | Weak edits / filled slots |
| --- | ---: | ---: | ---: | ---: |
| Merged P1 baseline | 26 | 21 | 9 | 22 / 30 |
| Local variables alone | 26 | 4 | 23 | 24 / 28 |
| Call arguments and property values alone | 28 | 21 | 9 | 23 / 30 |
| Reference identity alone | 28 | 21 | 9 | 24 / 30 |
| Local variables and required values | 28 | 4 | 24 | 26 / 29 |
| All three | 30 | 4 | 26 | 27 / 30 |

All 17 newly correct pairs were gains. Four retained controls still drew blockers. One checks a field separately, one uses a loop, one replaces strict equality with deep equality, and one changes two assertions together. A control only needs to catch the injected fault. Strict equality, for example, may protect other behavior as well.

Six additional targeted pairs used four projects outside the original six. We executed the same verification matrix twice on selected tests and scored the full test-file changes with the standalone detector. The baseline separated none, and the combined detector separated all six. Selection favored the exact kinds of change under study, so the result measures transfer to different code. The frequency of these patterns remains unknown.

Both full audits of 1,122 first-parent commits across 11 projects produced the same 8,146 outstanding blockers in 380 commits. All 19 windows retained the same top five and top twenty. Both versions skipped 85 binary and 20 oversized changes. The improvement on controlled examples has yet to translate into an observed change in historical review decisions.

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
