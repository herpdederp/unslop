# How the edit tokenizer was developed

The [independent test](token-defects.md) comes after these experiments. The choice of features, weights and the two review limits used the projects on this page. The results below describe those choices. For the earlier fitted models, see [patch and history results](token-patch-study.md).

## Development results with two limits

We tried several ways of counting edits, setting the line contribution and using recent history. **Both earlier patch cohorts informed this design.** The earlier patch and history experiments below retain their original conclusions. The [new protocol](../benchmarks/field-protocol.md) sets a separate test for the rule and the amount of improvement attributable to the tokens themselves.

The entries below are documented cases reached with the same number of PRs and the same 10% ceiling on changed lines **in each project**. These are sensitivity checks on development data. They do not estimate the number of defects a reviewer would have prevented.

| Ranking | 45 projects, 6,950 reviews | 99 projects, 15,021 reviews |
|---|---:|---:|
| Unslop findings | 257 | 514 |
| Findings, volume and file mix | 318 | 622 |
| Fitted patch tokenizer | 364 | 646 |
| Fitted history tokenizer | 363 | 637 |
| Edit rule with ordinary token counts | 337 | 639 |
| Edit rule with character counts | 342 | 634 |
| Ordinary counts with test vocabulary retained | 333 | 639 |
| Edit rule omitting code repetition | 347 | 661 |
| Three edit counts alone | 314 | 592 |
| **Fixed edit rule** | **351** | **670** |
| All linked cases | 1,316 | 2,630 |

The fixed rule used 7,671,644 of 8,212,171 allowed lines on the 45 projects and 8,735,033 of 8,997,129 on the 99. Compared with findings plus volume, the changes in recall were +2.51 percentage points (paired 95% interval +0.64 to +4.28) and +1.83 (+0.44 to +3.40). Compared with ordinary token counts the corresponding gains were +1.06 (−0.47 to +2.82) and +1.18 (+0.30 to +2.07). These intervals resample projects. They do not account for choosing the rule on these data.

On the 99 projects the edit rule gained 84 and lost 53 cases versus ordinary counts. It did better in 27 projects with reports, worse in 10, and tied in 57. Five had no reports. Leaving out any one project, the change in recall was between +1.02 and +1.35 points. The gains over counts were smaller on the 2026 subsets, with 229 versus 224 on the 45 projects and 479 versus 476 on the 99.

| What changes when we vary the outcome or budget? | Fixed edit rule | Findings + volume | Ordinary counts |
|---|---:|---:|---:|
| 45 projects, product failures under both limits | 272 | 239 | 260 |
| 99 projects, product failures under both limits | 532 | 477 | 496 |
| 45 projects, named follow-up replaced an added line | 153 | 134 | 144 |
| 99 projects, named follow-up replaced an added line | 278 | 243 | 256 |
| 45 projects, any fix-titled landing replaced an added line | 1,396 | 1,330 | 1,412 |
| 99 projects, any fix-titled landing replaced an added line | 2,648 | 2,636 | 2,701 |
| 45 projects, 10% of PRs with no line limit | 399 | 386 | 393 |
| 99 projects, 10% of PRs with no line limit | 786 | 767 | 784 |

The line checks also use both limits. The specific follow-ups intersected 471 and 879 PRs respectively. The broader fix-title check intersected 5,451 and 11,237. The latter favors ordinary counts and includes edits with no evidence that the first PR caused the later problem. Under a PR limit alone, the 99-project difference from raw counts was just two cases. With a single combined cost of opening and reading, the fixed rule reached 526 cases versus 635 for findings plus volume on those projects. **The choice of review budget matters.**

### Does the original BPE idea work with the same context?

The BPE test uses `o200k_base` on additions to JS/TS files. It counts sequences of two, three and four consecutive tokens separately within source and tests. Each distinct sequence contributes the square root of its frequency. This discounts repetition. A token window never crosses a hunk or a file. The tokenizer produces tokens and a separate counting pass builds the windows.

For the last three BPE variants below, keep the edit rule's scope, original message and all history terms. Replace the three edit contributions together with one measurement of additions. All three use the same log transform, with the scales recorded in the [benchmark guide](../benchmarks/README.md#fixed-edit-rule). These development comparisons hold the PR and line limits fixed.

| Ranking | 45 projects | 99 projects |
|---|---:|---:|
| BPE token count alone | 244 | 516 |
| BPE sequence frequencies alone | 268 | 564 |
| Edit rule context without the three edit terms | 315 | 602 |
| Context with addition lengths | 314 | 604 |
| Context with BPE token count | 308 | 600 |
| Context with BPE sequence frequencies | 312 | 608 |
| Full code-aware edit rule | 351 | 670 |

With the same context, the recall difference for sequences versus BPE token counts was +0.30 percentage points on both groups. The paired intervals were −0.40 to +1.02 and −0.34 to +1.07. The code-aware rule had a larger lead over sequence frequencies, +2.96 (+1.22 to +4.51) and +2.36 (+1.14 to +3.71). That comparison changes several things, including deletion handling and which files count. The smaller differences against ordinary code token counts in the main table are more informative about the effect of the particular edit units.

### Compare directly with current Unslop flags

For each project, first take all PRs carrying a given flag. Give the fixed edit rule exactly that number of reviews, with no line cap. This compares reviewing a flagged set with reranking the entire project. The existing flags enforce evidence and policy checks. A successful ranking does not make them redundant.

| Sample and flag | Reviews each | Cases in the flagged set | Cases in the edit queue | Lines in the flagged set | Lines in the edit queue |
|---|---:|---:|---:|---:|---:|
| 45 projects, blocking | 19,022 | 589 | 777 | 65,235,018 | 51,054,057 |
| 45 projects, calibrated blocking | 18,946 | 586 | 777 | 65,197,029 | 51,035,335 |
| 45 projects, growth | 13,608 | 497 | 651 | 70,416,572 | 46,476,251 |
| 45 projects, weakened tests | 5,984 | 261 | 356 | 42,346,379 | 23,851,272 |
| 99 projects, blocking | 29,954 | 1,026 | 1,377 | 49,988,512 | 49,202,389 |
| 99 projects, calibrated blocking | 29,785 | 1,018 | 1,373 | 49,862,607 | 49,089,243 |
| 99 projects, growth | 27,528 | 1,233 | 1,342 | 66,466,493 | 50,984,285 |
| 99 projects, weakened tests | 9,682 | 425 | 622 | 23,670,177 | 27,852,792 |

Under the blocking budget on the 99 projects, the fixed rule gained 653 cases and missed 302 that the flag reached. Its net change was +13.35 recall points (+10.39 to +16.63). The comparison with weakened tests there used more lines. None of these rows compares equal line budgets. The harder comparisons above give the fitted baselines both the findings and information about the scope of each change.

### Are the gains just from choosing bigger changes?

As another check, match every case to other PRs in the same project with the **exact same number of changed lines** and the same JS/TS source coverage indicator. Use only controls without a known failure. Give half credit for scores that tie and the same weight to each case. The question here is whether a case scores above a matched control. It does not measure recall at a review cutoff.

| Sample and match | Cases with matches | Edit rule | Findings + volume | Ordinary counts |
|---|---:|---:|---:|---:|
| 45 projects, exact line count | 795 | 64.30% | 61.37% | 63.95% |
| 99 projects, exact line count | 1,363 | 61.59% | 58.08% | 60.18% |
| 45 projects, within 90 days and 10% of size | 1,255 | 61.98% | 59.37% | 61.18% |
| 99 projects, within 90 days and 10% of size | 2,483 | 59.38% | 56.80% | 58.31% |

The exact-size gain over ordinary counts was +0.34 points (−1.59 to +2.38) on the 45 projects and +1.41 (+0.16 to +2.55) on the 99. Matching does not control for differences in reporting practices within a project, or the visibility and difficulty of each change.

### What if reviews happen only at the end of each week?

Both limits reset every week for each project. The [weekly replay](../benchmarks/README.md#review-after-a-week-closes) counts only cases first reported **after** the review decision. It keeps already reported changes in the pool. Weekly rounding means a different total number of reviews. The number of changed lines is often well below the ceiling because a single PR must fit entirely within the remaining allowance.

| Development projects | Weeks with changes | Reviews | Cases already public | Cases still undisclosed | Edit rule | Findings + volume | Ordinary counts |
|---|---:|---:|---:|---:|---:|---:|---:|
| 45 | 3,198 | 8,149 | 683 | 633 | 152 | 157 | 160 |
| 99 | 8,266 | 18,241 | 1,635 | 995 | 209 | 205 | 187 |

For example, on the 99 projects the edit rule included another 293 PRs with a report already public. None received credit. Its net gain over findings plus volume was four of the remaining 995 cases, +0.40 points (−1.44 to +2.23). The 45-project change was −0.79 points (−4.62 to +3.49). The weekly comparison does not support a consistent advantage over that baseline. Waiting a week would miss the chance for an early warning on over half the documented cases in each group.

### Is the tokenizer predicting which PRs get mentioned?

Any accepted case had to be mentioned in a later public record. The [reference check](../benchmarks/README.md#references-without-a-confirmed-failure) compares it with PRs that also received a reference. These include links in release notes and routine follow-ups. The same line-count and source constraints apply to both sides. Each row shows the fraction of times a linked failure outranked its matched controls, averaged over failures with matches.

| Projects and controls | Cases with matches | Edit rule | Findings + volume | Ordinary counts |
|---|---:|---:|---:|---:|
| 45, other referenced PRs with the same line count | 501 | 60.03% | 56.46% | 60.78% |
| 99, other referenced PRs with the same line count | 683 | 57.70% | 53.07% | 58.34% |
| 45, referenced PRs within 90 days and 10% of size | 1,018 | 57.57% | 55.63% | 58.04% |
| 99, referenced PRs within 90 days and 10% of size | 1,866 | 56.00% | 54.38% | 54.98% |

The 99-project exact-size difference was +4.63 points (+1.30 to +8.06) versus findings plus volume and −0.64 (−3.27 to +1.72) versus ordinary counts. Limiting the sample further to PRs with at least one reference naming no other eligible PR left 372 matched cases. The rates were 57.92%, 56.12% and 60.06%.

Visibility matters. Among changes with **no accepted failure report**, we also tested whether a score favored changes that would later be mentioned. Compared with an equally sized unmentioned change, the edit rule favored a mentioned one 51.95% of the time on the 45 projects and 55.06% on the 99. Ordinary counts gave 50.92% and 53.87%. Some of the signal could reflect what people discuss or release. Conditioning on future publicity changes the sample again. Neither comparison identifies the unreported defects.

### Sensitivity to public references

Keeping the selected PRs fixed, change which reports receive credit. An unshared follow-up cites only one accepted change in the ledger. The stricter repair set also requires a landed PR or Git commit. This use of "repair" describes the reference, independently of the line checks. Each cell gives cases reached by the fixed edit rule, findings plus volume and ordinary token counts, in that order.

| Definition | 45 projects | 99 projects |
|---|---:|---:|
| Any accepted unshared follow-up | 335 / 302 / 322 | 612 / 565 / 584 |
| Unshared landed follow-up | 282 / 253 / 271 | 540 / 498 / 516 |
| Unshared follow-up at least one day later | 231 / 211 / 228 | 351 / 314 / 338 |
| Includes an issue report | 69 / 64 / 69 | 127 / 113 / 120 |
| Include uncertain references too | 394 / 362 / 381 | 819 / 743 / 786 |

The unshared comparison on the 99 projects kept 2,395 cases. The recall gain over findings plus volume was +1.96 points (+0.39 to +3.69), and over ordinary counts +1.17 (+0.20 to +2.16). The evidence from issues is less decisive. Among 410 cases with an issue, the gain over counts was +1.71 (−0.33 to +3.94). Different definitions can include the same PRs.

### Two decisions in the same repository

Both examples below are from the [Botpress](https://github.com/botpress/botpress) development sample. Under both limits, the fixed edit rule and ordinary counts selected opposite PRs. The [published ledger](../benchmarks/defects-external-review.csv) and line trace provide a way to check the outcome in each direction.

- The edit rule selected [#15170](https://github.com/botpress/botpress/pull/15170), a 61-line SDK change. [#15255](https://github.com/botpress/botpress/pull/15255) traced a user creation error back to that PR and replaced three lines it had introduced. The edit rule counted seven action hunks, eleven new name fragments and 22 terms in files categorized as tests. **Those 22 terms were from implementation code.** Both affected type files were under `packages/sdk/src/integration/client/`. The broad path heuristic recognizes `integration` even when it names an SDK feature. Count this as a hit, with caution about the explanation.
- Ordinary counts selected [#14140](https://github.com/botpress/botpress/pull/14140), a 77-line plugin update. [#14154](https://github.com/botpress/botpress/pull/14154) linked the failure of the file synchronizer deployment to the change and replaced six introduced lines. The edit rule saw no action hunks, just one new name fragment and no test terms. A repeated configuration adjustment can break a deployment even when it adds very little new vocabulary.

The test count is a count of words from **test-like paths**. It does not measure the number, coverage or quality of tests. An edit classified that way also leaves the action and identifier channels. The [path diagnostic](../scripts/token-paths.mjs) checks how much the full comparison depends on that heuristic.

### Do the test paths explain the gains?

The first check removes whole PRs, recalculates both limits and ranks the remaining changes. In each cell below, the three counts are cases reached by the fixed rule, findings plus volume and ordinary token counts. A PR can qualify for several exclusions.

| Exclusion | PRs removed, 45 projects | Cases reached | PRs removed, 99 projects | Cases reached |
|---|---:|---:|---:|---:|
| At least one path relying on `integration` or `unit` | 870 | 339 / 308 / 319 | 2,068 | 653 / 605 / 615 |
| Any path the tokenizer calls a test beyond [Unslop's narrower check](../src/analysis/syntax.ts) | 9,302 | 224 / 208 / 215 | 22,185 | 418 / 420 / 406 |
| Any test-like path | 26,436 | 115 / 104 / 113 | 52,119 | 225 / 221 / 219 |

The narrow exclusion includes both real tests and possible mistakes. The rule still reached more cases than findings plus volume after that exclusion. With the broader exclusion on the 99 projects, the difference changed to −0.11 recall points (−1.88 to +1.75). That cut removed 804 of 2,630 cases. Recalculating budgets and comparing a different population cannot tell us how individual PRs would score with a different path check.

A second check keeps **every PR and both budgets**. Only the contribution from test vocabulary changes. The counts below use the same queues as the main development comparisons. The intervals are paired differences in recall, in percentage points, for the full edit rule minus the listed variant.

| Treatment of added test terms | 45 projects | Difference (95% interval) | 99 projects | Difference (95% interval) |
|---|---:|---:|---:|---:|
| Keep the full rule | 351 | — | 670 | — |
| Drop this term on PRs flagged by the narrow check | 348 | +0.23 (0.00 to +0.51) | 658 | +0.46 (+0.19 to +0.74) |
| Drop it on PRs flagged by the broader check | 326 | +1.90 (+0.70 to +3.05) | 635 | +1.33 (+0.37 to +2.22) |
| Drop it everywhere | 347 | +0.30 (−1.00 to +1.37) | 638 | +1.22 (0.00 to +2.32) |
| Substitute added test lines | 352 | −0.08 (−0.88 to +0.54) | 667 | +0.11 (−0.27 to +0.52) |

For a flagged PR this removes the test contribution for the whole patch, including files on unambiguous paths. The size of that contribution matters, particularly on the 99 projects. Counting added test lines came close enough that the value of distinct test terms remains unclear.

### Repairs that also added assertions

We inspected the test files before and after each named follow-up that replaced at least one substantive line introduced by the original PR. The [test check](../scripts/token-repair-tests.mjs) requires a net increase in calls the existing assertion parser recognizes in JS/TS test files. A PR qualifies once if any such repair passes. One repair can refer to several PRs.

| Development projects | Named line replacements, distinct repairs | Repairs with an assertion increase | Qualifying PRs | Edit rule | Unslop findings | Findings + volume | Ordinary counts |
|---|---:|---:|---:|---:|---:|---:|---:|
| 45 | 490 | 183 | 178 | 64 | 51 | 55 | 60 |
| 99 | 888 | 430 | 441 | 150 | 140 | 127 | 135 |

Of the repairs, 271 and 558 respectively changed test files under the narrower Unslop rule. Two in the first sample had incomplete test analysis and received no credit for an increase. The 45-project recall differences versus findings plus volume and ordinary counts were +5.06 points (−3.64 to +12.85) and +2.25 (−1.61 to +5.97). In the 99 projects they were +5.22 (+2.09 to +9.57) and +3.40 (+1.05 to +6.78). Against findings alone the latter difference was +2.27 (−2.41 to +8.58).

This check favors failures that led to additional tests. It does not establish that the new assertions actually tested the affected code, failed before the repair or passed afterward.
