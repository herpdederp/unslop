# Patch and history studies

These studies tested earlier fitted models. The subsequent [edit tokenizer](token-defects.md) used both of these samples for [development](token-development.md). Keep the earlier results and their original decision rules separate from the later test.

## Fixed-budget replication on 99 new projects

**The original patch tokenizer missed its replication target.** Reviewers opening the first 10% of PRs in each project would reach 785 documented cases. The ranking based on Unslop's findings reached 720. Giving that ranking the same information on file mix, change size and token counts raised the figure to 767. The 18 additional cases over this stronger baseline were within the uncertainty of the experiment. Adding patch patterns to a ranking that already reads messages and paths netted just four cases.

The [decision rule](../benchmarks/external-protocol.md) required a positive lower endpoint against **both** Unslop comparisons at 10%. This rules out a success claim on this test. The results on average rank, other cutoffs and secondary models below cannot change that decision. The [first 45-project test](#patch-tokenizer-on-45-new-projects) was what prompted this independent replication.

The test includes 149,807 PRs with 2,630 linked cases, including 1,854 product cases. Opening 15,021 PRs with the original tokenizer reached **29.85%** of known cases and missed 1,845. Of the PRs it selected, 5.23% had a documented failure, compared with 1.76% across the sample. Many defects have no public report. These percentages do not establish the true chance of a defect.

| Ranking | Cases at 10% | Product cases | Changed lines opened | Mean fraction opened ↓ | Average precision | ROC area |
|---|---:|---:|---:|---:|---:|---:|
| SHA order | 232 | 168 | 9,008,763 | 50.85% | 3.73% | 0.500 |
| Largest changes | 658 | 464 | 71,175,894 | 32.38% | 8.42% | 0.684 |
| Unslop findings | 720 | 536 | 48,381,212 | 33.10% | 9.00% | 0.678 |
| Change + token counts + findings | 767 | 578 | 50,799,360 | 29.19% | 10.35% | 0.717 |
| Change + token counts | 766 | 581 | 50,587,829 | 29.48% | 10.37% | 0.714 |
| Counts + code and tests, without word vocabulary | 772 | 586 | 49,449,646 | 29.08% | 10.46% | 0.718 |
| Counts + messages and paths | 781 | 594 | 50,885,290 | 28.74% | 10.77% | 0.721 |
| Patch tokenizer without operation features | 798 | 605 | 50,250,810 | 28.60% | 10.66% | 0.723 |
| **Original patch tokenizer** | **785** | **599** | **49,727,285** | **28.53%** | **10.71%** | **0.723** |
| Patch tokenizer + findings | 788 | 599 | 49,577,960 | 28.44% | 10.61% | 0.724 |

| Original patch tokenizer versus control | Gained | Lost | Recall difference at 10%, points | Mean fraction saved, points |
|---|---:|---:|---:|---:|
| Findings | 282 | 217 | +2.47 (+0.51 to +4.46) | +4.57 (+3.33 to +6.14) |
| Counts + findings | 129 | 111 | +0.68 (−0.47 to +1.85) | +0.66 (+0.19 to +1.20) |
| Counts + messages and paths | 66 | 62 | +0.15 (−0.71 to +0.98) | +0.21 (+0.01 to +0.43) |
| Without operation features | 33 | 46 | −0.49 (−1.21 to +0.15) | +0.07 (−0.06 to +0.21) |

The 95% intervals resample the 94 repositories with cases in 4,000 paired draws, keeping the fitted scores fixed. All 99 projects consumed review slots. Versus counts plus findings, equal weight per contributing project gave −0.58 recall points (−4.11 to +2.97) and resampling project-weeks gave +0.68 (−0.55 to +1.95). Dropping one project at a time gave +0.50 to +0.95 points. The small gain in average rank reflects performance across the whole queue. It cannot guarantee a gain at a specific cutoff.

### How the 99-project result changes

- **Other budgets.** At 5%, 10% and 20%, the patch tokenizer reached 495, 785 and 1,269 cases. Counts plus findings reached 471, 767 and 1,236. Messages, paths and volume reached 479, 781 and 1,272. With weekly queues the 10% rule rounded up to 19,006 reviews. The corresponding counts were 795, 762 and 783.
- **Raw decisions.** Unslop blocked 29,954 PRs containing 1,026 cases. Giving the tokenizer those same numbers of slots per project reached 1,377. The calibrated rules reached 1,018 versus 1,369 with 29,785 slots. Weakening flags reached 425 versus 622 with 9,682 slots. Growth flags reached 1,233 versus 1,365 with 27,528 slots. With both the raw slot cap and a separate line cap, the tokenizer reached 1,373 cases in 45,702,975 changed lines, compared with 49,988,512 lines for raw blocks. These rules have different goals from predicting later reports.
- **Effort.** At 10% of a budget split equally between opening PRs and reading lines, the patch tokenizer reached 667 cases in 18,381 PRs and 6,826,808 lines. Findings reached 514, counts plus findings 635 and messages, paths and volume 674. Charging 100 lines per opened PR instead gave 974, 830, 937 and 990 cases respectively. Neither measure estimates actual minutes saved.
- **2026 only.** The separate fit restricted to completed pre-2026 outcomes reached 574 of 2,098 cases in 9,058 reviews of 90,167 PRs. Findings reached 531, counts plus findings 567 and messages, paths and volume 580. The recall difference versus counts plus findings was +0.33 points (−0.84 to +1.73).
- **Input quality.** There were 4,464 clipped inputs, 580 incomplete analyses and 32 repeated training fingerprints. Excluding their union and reranking left 144,917 PRs and 2,308 cases. The patch tokenizer reached 669, compared with 579, 625 and 656 for the three baselines. Among the 119,853 changes passing the raw checks it reached 457 of 1,604 versus 390, 452 and 467. Among 87,661 PRs touching primary source, it reached 540 of 2,117 versus 502, 523 and 532.
- **Evidence.** Requiring at least one unshared follow-up gave 722 cases reached versus 715 for messages, paths and volume. Requiring an unshared merged PR or first-parent commit gave 632 versus 630. Counting every uncertain reference gave 921 versus 912. Among the 410 cases with a qualifying issue, the rankings reached 157 and 153.

### BPE frequencies and matched sizes

On the same 15,021 reviews, untrained 2–4-token BPE frequencies reached **711** cases, raw token counts 693 and input length 690. The 37 gains and 19 losses against token counts gave a recall difference of +0.68 points (0.00 to +1.40). Against input length it was +0.80 points (+0.11 to +1.61). Both length controls stop at the same limit as BPE. The BPE score trailed the learned Unslop findings ranking by nine cases. The dated replay gave 543, 536, 541 and 531 respectively. On their own, these frequencies give little reason to replace the evidence checks.

For 1,363 cases there was at least one PR with exactly the same number of lines changed and the same primary-source indicator in the same repository. In 15,173 comparisons with 12,040 distinct unlinked PRs, weighting each matched case equally, the patch tokenizer ranked the case ahead **60.87%** of the time (59.01 to 62.80%). Ties count half. Findings scored 54.38%, counts plus findings 58.08% and messages, paths and volume 60.35%. The difference against counts plus findings was +2.79 points (+0.69 to +4.97). Against messages, paths and volume it was +0.52 (−0.99 to +2.04).

Allowing up to a 1.1-fold change in size and up to 90 days between changes covered 2,483 cases. The four rankings scored 58.61%, 53.29%, 56.80% and 58.13% respectively. With the 2026 fit and exact size matches, the advantage over counts plus findings shrank to +0.09 points (−2.31 to +2.88). All these checks are descriptive.

### Do the linked repairs touch the introduced code?

The [line trace](../scripts/token-trace.mjs) found a follow-up on the pinned first-parent chain for 2,359 linked PRs. In **879** cases the named follow-up removed or replaced a substantive JS/TS line that the linked PR had added. At 15,021 reviews the patch tokenizer reached **306** of those 879 cases, findings 326, counts plus findings 306 and messages, paths and volume 319. The difference versus findings was −2.28 recall points (−6.12 to +1.99). Limiting all queues to the 78,610 PRs with a trackable addition gave 209, 225, 219 and 213 cases respectively in 7,906 reviews.

The broader proxy found 11,237 PRs with a tracked addition later replaced by any fix-titled change. Only 845 had an accepted reference. In the full queue the patch tokenizer reached 3,628, findings 3,700, counts plus findings 3,744 and messages, paths and volume 3,673. The patch score **lost** 1.03 recall points (−1.71 to −0.41) against counts plus findings. A subsequent edit may be incidental, while a genuine fix may add missing code elsewhere. The proxies answer different questions, and these results limit the case for replacing Unslop checks.

### Sources and replay speed

The [frozen project list](../benchmarks/external-frame.json) contains 100 repositories selected by activity. NodeBB/NodeBB yielded no eligible PRs. Of 173,743 merged PRs, 160,323 mapped to unique first-parent landings. Sampling left 152,552. The file and size checks excluded 2,745 of those. The [sample lock](../benchmarks/external-lock.json) precedes the outcome decisions. The test used the original weights trained on 85 other projects.

One AI reviewer screened 38,100 possible references with scores hidden. The [decision log](../benchmarks/defects-external-review.csv) contains 3,033 accepted citations and 678 uncertain ones. Of the accepted citations, 2,925 used a PR number and 108 used a commit ID without a PR number. References to a transferred repository were checked against project history. Three late edits without a qualifying Git reference were left uncertain. The [outcome lock](../benchmarks/external-outcomes.json) was taken before comparison. The time order of these local digests has no independent timestamp.

The [timing replay](../scripts/token-speed.mjs) covered 3,148 PRs and 2,383,962 changed lines, selecting at most 32 PRs per project by SHA. Reading the changes from Git twice, the tokenizer averaged 16.2 ms per change and the evidence checks with findings score averaged 96.7 ms. The median project averages were 13.4 and 73.8 ms. The tokenizer was faster in 98 of 99 projects. Both passes reproduced every saved score. Results depend on the Git objects, file system cache and other work on the Windows x64 machine. They exclude process startup and model loading. The Unslop checks also explain individual findings.

### What changed when the tokenizer remembered earlier work?

The [history tokenizer](#a-secondary-test-of-repeated-changes) passed the first step of its [separate test](../benchmarks/history-protocol.md). Across the 99 projects it advanced the average case by **0.53 percentage points** of its repository queue (95% interval +0.25 to +0.83). Removing any one repository gave between +0.49 and +0.57 points. Its advantage over the original tokenizer at 10% of reviews was less certain. It gained 100 cases and lost 83, a change in recall of +0.65 points (−0.35 to +1.65). This helped in 31 projects, tied in 50 and hurt in 18.

| Ranking | Cases at 10% | Product cases | Changed lines opened | Mean fraction opened ↓ |
|---|---:|---:|---:|---:|
| Counts and Unslop findings | 767 | 578 | 50,799,360 | 29.185% |
| Original patch tokenizer | 785 | 599 | 49,727,285 | 28.530% |
| Messages, paths and volume with message and path history | 791 | 590 | 49,510,320 | 28.224% |
| Original patch inputs with message and path history | 800 | 605 | 48,230,921 | 28.055% |
| Same plus current code-pattern counts | 799 | 604 | 48,092,274 | 28.046% |
| **Full history tokenizer** | **802** | **599** | **47,553,179** | **28.001%** |

**The second step failed.** Adding code history to message and path history saved just 0.054 points (−0.055 to +0.180). With the current pattern counts held constant it saved 0.045 points (−0.060 to +0.168). Repeated code sequences have yet to show a reliable independent benefit here. The comparison with the model dropping all patch patterns was +0.223 (+0.044 to +0.441). The failed step makes that comparison descriptive. At 10% the full history score gained 168 cases and lost 133 against counts plus findings (+1.33 recall points, +0.11 to +2.70).

- Adding history reached 794 cases versus 795 in weekly queues and 663 versus 667 under the mixed effort budget. Charging 100 lines per opened change gave 1,018 versus 974. On product failures alone it gained no cases overall and left average rank essentially unchanged.
- The history pass hit a limit on 12,161 inputs. Excluding all clipped, incomplete and repeated-training inputs left 135,670 PRs with 1,941 cases. The history and original scores reached 529 and 537. Requiring the full 128 earlier changes instead gave 759 and 738 of 2,510. Restricting to primary-source PRs gave 552 and 540 of 2,117.
- The 2026 test gave 578 versus 574 of 2,098. The model keeping only messages, paths, volume and non-code history reached 591. The average advance versus the original score was +0.29 points (−0.04 to +0.72).
- Of 879 cases with a linked change replacing an introduced line, the history ranking reached 307, the original 306 and findings 326. For later fix-titled edits it reached 3,531, the original 3,628 and findings 3,700. Adding history did little for the first check and hurt on the second.

### Can a reviewer get there before the report?

The retrospective queues above allow a large backlog. Some failures would already be public before a reviewer saw them. A [shorter replay](../scripts/token-batches.mjs) processes each project in first-parent order in groups of ten, with one review per complete group. A case counts only if its first accepted citation was recorded **after** the latest landing in its group. Earlier cases still consume queue positions. The test uses public timestamps, which may differ from when somebody first noticed the problem.

| Projects | Reviews | Cases after close | Already reported | Findings | Counts and findings | Messages, paths and volume | Patch | With history |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 45 | 6,913 | 977 | 335 | 220 | 236 | 247 | 259 | 261 |
| 99 | 14,936 | 1,812 | 810 | 368 | 419 | 434 | 434 | 430 |
| 45, dated test | 4,078 | 732 | 245 | 157 | 148 | 167 | 160 | 164 |
| 99, dated test | 8,972 | 1,414 | 674 | 294 | 334 | 332 | 324 | 318 |

The two full samples left 201 and 447 PRs respectively in incomplete groups. On 99 projects the history score gained 62 cases over findings (+3.42 recall points, +1.24 to +5.44), but only 11 over counts plus findings (+0.61, −1.04 to +2.11). Keeping only groups spanning at most seven days gave 405 cases with history, 406 for the original score, 340 for findings and 389 for counts plus findings. A backlog advantage need not transfer to small review queues.

## Patch tokenizer on 45 new projects

**The patch score beat both baselines on the first test.** On 69,331 real PRs the patch tokenizer reached 418 of 1,316 documented cases when reviewers opened the top 10% per repository. A ranking trained on Unslop findings reached 332. Adding change size, file mix and token counts to those findings raised that to 386. The tokenizer also reached cases earlier on average than either baseline. Reading 6,950 changes still missed 898 cases. A low score is poor grounds to waive review.

**What the tokens add depends on the question.** At the 10% cutoff, adding code, test and release-note patterns to messages, paths and volume gained 49 cases and lost 28. Across the entire queue the average improvement against that control was uncertain. The [preselected decision](../benchmarks/priority-protocol.md) therefore supports the full ranking over Unslop's two baselines. It leaves open how much the patch patterns themselves improve the average rank, and whether counting operation neighborhoods adds anything beyond identifier spelling, tests and term overlap.

| Ranking in each repository | Mean fraction opened ↓ | Cases at 10% | Product cases | Lines changed in selected PRs | Average precision | ROC area |
|---|---:|---:|---:|---:|---:|---:|
| SHA order | 50.51% | 144 | 97 | 8,692,972 | 2.52% | 0.500 |
| Unslop findings | 33.40% | 332 | 235 | 45,336,400 | 6.93% | 0.671 |
| Change + token counts + findings | 29.27% | 386 | 272 | 42,506,575 | 7.36% | 0.713 |
| Change + token counts | 29.50% | 381 | 274 | 49,481,018 | 7.49% | 0.711 |
| Counts + code and tests, without word vocabulary | 29.22% | 399 | 288 | 46,160,498 | 7.35% | 0.714 |
| Counts + messages and paths | 28.45% | 397 | 286 | 47,307,866 | 7.73% | 0.721 |
| Patch tokenizer without operation features | 28.29% | 410 | 292 | 47,861,013 | 7.76% | 0.723 |
| **Patch tokenizer** | **28.28%** | **418** | **302** | **48,067,373** | **7.81%** | **0.723** |
| Patch tokenizer + findings | 28.26% | 421 | 300 | 45,379,797 | 7.78% | 0.723 |

The primary measure is the fraction of each project's PRs a reviewer would open through each case, averaged over all 1,316 cases. Average precision and ROC area are also case-weighted within projects. In the top 10%, 6.01% of the selected PRs had a report, compared with 1.90% of all changes. The product denominator is 889. The [implementation](../src/priority/recipe.ts) fits each comparison separately using the same training projects and regularization. The findings row uses counts and flags from Unslop's actual evidence checks. The raw Unslop decision is binary, so its direct comparison uses its own review count below.

| Improvement over control, percentage points | Mean fraction saved, 95% interval | Recall at 10%, 95% interval |
|---|---:|---:|
| Findings | +5.12 (+3.91 to +6.21) | +6.53 (+4.22 to +8.65) |
| Counts + findings | +0.99 (+0.36 to +1.63) | +2.43 (+0.90 to +3.78) |
| Counts + messages and paths | +0.17 (−0.24 to +0.51) | +1.60 (+0.60 to +2.65) |
| Without operation features | +0.01 (−0.23 to +0.21) | +0.61 (−0.07 to +1.20) |

Paired intervals resample the 41 projects with cases 4,000 times. All 45 contribute review effort. At 10%, the tokenizer reached more cases than findings in 24 projects, tied in 18 and reached fewer in three. Against the message and path control it won in 17, tied in 22 and lost in six. Gutenberg and Crawlee each contributed four of the 21 net gains against this control. The gain in mean rank against counts, messages and paths was +0.06 to +0.30 points when dropping any one contributing project, +0.68 points with equal weight per project and +0.17 points (−0.11 to +0.44) with project-week resampling. Intervals condition on the recorded cases and fitted scores. Secondary comparisons have no multiple-testing adjustment.

### What a reviewer would see

- **Review slots.** With the first 5%, 10% or 20% per project the tokenizer found 248, 418 or 650 cases, compared with 236, 397 or 641 without patch patterns. In weekly queues at 10% the corresponding counts were 430 and 395. Rounding weekly budgets up opened 8,569 PRs.
- **Actual flags.** Unslop blocked 19,022 changes containing 589 cases. With exactly those slot counts per project, sorting by tokenizer score reached 792. Calibrated blocks reached 586 versus 789 at 18,946 slots. Weakening flags reached 261 versus 375 at 5,984 slots. Growth flags reached 497 versus 655 at 13,608 slots. These rules target evidence and scope. The result does not say whether any individual block was correct.
- **Effort.** A slot-only budget reads very large PRs. With the default setup charge and a 10% combined opening and reading budget, the effort ranking reached 377 cases in 8,512 PRs and 4,293,683 lines. The same adjustment reached 265 with findings, 338 with counts plus findings and 375 with messages, paths and volume. The last difference was +0.15 points (−1.10 to +1.23). Changing the setup to 100 lines produced 570 versus 561 against the last control. These are assumptions about review time. With separate caps on both the number and line volume of the raw blocks, the effort order reached 688 cases at 19,022 slots and 10,184,781 lines.
- **Time.** For the 40,971 PRs landing in 2026, a separate model was trained only where all 30 days ended before 2026. It reached 267 of 980 cases against 232 for findings, 262 for counts plus findings, 250 for messages, paths and volume, and 258 without operation features. Mean rank improved by 0.88 points (+0.24 to +1.41) over counts plus findings. These cases are a subset of the main sample.
- **Coverage.** The main sample includes 2,670 clipped changes, 168 incomplete rule analyses and 34 repeats of training code or patch fingerprints. Removing their union left 66,527 PRs and 1,182 cases, of which 375 were reached versus 356 without patch patterns. Among changes passing the raw checks, the corresponding counts were 208 and 205 of 727. For PRs with primary source they were 270 and 261 of 1,058.
- **Label sensitivity.** In a separate [exploratory check](../scripts/token-evidence.mjs) the 10% result versus messages, paths and volume was 393 versus 373 requiring at least one unshared follow-up, 344 versus 324 requiring an unshared merged PR or first-parent commit and 477 versus 458 counting every uncertain citation. For the 214 cases linked by an issue it was 71 versus 70. None of these comparisons established an average rank gain over that control.

### Where the labels came from

The [weights and sample](../benchmarks/priority-lock.json) were frozen before review. The fit used 155,541 PRs with 4,187 cases across 85 earlier projects. The dated fit used 64,111 PRs with 1,315 cases across 81 projects. There were 46 new public projects in the sampling frame. One had no eligible PRs. Of 90,819 merged PRs, 82,221 matched a unique first-parent landing and 71,433 remained after sampling. File checks left 69,331. Exclusions included binary files and 15 changes over one million lines.

One AI reviewer screened 28,280 candidate references with the rankings hidden. The [decision log](../benchmarks/defects-priority-review.csv) records 1,469 accepted citations and 250 uncertain ones. In the accepted set, 1,433 cited a PR number and 36 cited a commit ID without a PR number. The [outcome digest](../benchmarks/priority-outcomes.json) was saved before scoring. Automated screening can miss reports. Review judgments and public reporting practices can vary by project. A score may partly predict which changes attract a linked report. The sample contains no independent measurement of all bugs or their severity.

### Does a simple tokenizer suffice?

An exploratory replay of the same 69,331 PRs compared the untrained BPE score with its exact input lengths. All three read only added JS/TS, with separate source and test channels and a cap of 131,072 UTF-16 units.

| Order at the same 6,950 reviews | All reports | Product reports | Changed lines |
|---|---:|---:|---:|
| Length of the BPE input | 328 | 235 | 54,794,091 |
| BPE token count | 330 | 237 | 56,218,975 |
| Overlapping BPE sequences | 332 | 241 | 55,304,474 |
| Fitted patch tokenizer | 418 | 302 | 48,067,373 |

BPE frequencies gained 14 and lost 12 cases against token count. The +0.15 percentage point difference had a project interval of −0.41 to +0.75. In 2026 the corresponding counts were 229 and 231. The fitted tokenizer can use other kinds of files, messages, test edits and paths. This comparison cannot separate all of those changes. Use the matched controls above for attribution.

### Do the follow-ups change the same code?

The [line trace](../scripts/token-trace.mjs) uses the [merge map](../benchmarks/priority-merges.json) and pinned first-parent history. It follows individual substantive JS/TS additions through every intermediate change. Of the original 1,316 cases, 1,142 had a named follow-up commit on the first-parent chain. In 471 cases that commit removed or replaced at least one tracked addition within 30 days. The remaining cases can include non-JS/TS work, omissions that required new lines or repairs in another file. A matching edit is evidence of a connection but can be incidental.

At 6,950 reviews, the patch tokenizer reached **176 of 471** compared with 154 for findings, 165 for counts plus findings and 167 for messages, paths and volume. The recall gain over findings was 4.67 percentage points (+1.23 to +8.31). Over counts plus findings it was 2.34 points (−0.21 to +4.43). When ranking only the 38,788 PRs with trackable additions the counts were 113, 104, 106 and 107 respectively at 3,898 reviews.

A broader proxy looks for **any** fix-titled edit to a tracked line within 30 days, without requiring an explicit citation. Of 5,451 such changes, 460 also had an accepted report. Here counts plus findings reached **1,884** changes, the patch tokenizer 1,836, messages plus paths and volume 1,842, and findings 1,739. The cited-follow-up and title-based measures use different evidence. The former can include changes with titles that do not begin with a fix keyword. Neither proxy measures all defects.

### What happens at the same change size?

A [matched comparison](../scripts/token-matched.mjs) checks whether the score simply prefers large changes. Each linked PR is compared with every unlinked PR in the same repository with the same primary-source indicator and the exact same number of lines added plus deleted. Ties count as half. First average within each linked PR and then across matched linked PRs. Several cases can use the same control. Intervals resample whole projects.

Of 1,316 cases, 795 had a match. There were 13,330 comparisons with 8,871 distinct controls. The patch tokenizer put the linked change first **64.29%** of the time (61.50 to 67.64%). Findings scored 53.88%, counts plus findings 61.37%, and messages, paths and volume 63.25%. The advantage over messages, paths and volume was +1.04 points (−1.07 to +2.87).

An alternative match requires the larger change to have at most 1.1 times as many lines and both changes to land within 90 days of one another. This covers 1,255 cases. Scores were 62.34%, 54.46%, 59.37% and 61.14% in the same order. The gap over messages, paths and volume was +1.20 points (+0.21 to +2.10). Both comparisons are exploratory. In 2026 alone the two gaps were −1.42 and +1.27 points and both intervals included zero. These scores describe pairs with and without a report. They do not estimate accuracy on unseen bugs.

### One gain and one miss

These are the first two examples by a fixed rule, one per direction. Use the lowest commit SHA among product cases with no clipping flag and a cited repair that changed at least one tracked addition. Require the patch score to disagree at 10% with all three controls, which must agree with one another. Nine cases qualified on the gain side and two on the loss side.

| Original change | Review slots | Findings rank | Counts + findings rank | Messages, paths and volume rank | Patch rank | History rank |
|---|---:|---:|---:|---:|---:|---:|
| [Gutenberg #77439](https://github.com/WordPress/gutenberg/pull/77439) | 449 of 4,485 | 808 | 489 | 474 | **358** | 286 |
| [Activepieces #13861](https://github.com/activepieces/activepieces/pull/13861) | 443 of 4,423 | 313 | 290 | 429 | **532** | 459 |

In Gutenberg, a [later change](https://github.com/WordPress/gutenberg/pull/79337) attributes a failure in list spacing to the exclusion of child blocks. In Activepieces, the [follow-up](https://github.com/activepieces/activepieces/pull/13883) restricts flow bundle persistence to supported storage after the database path failed. Both original changes touched 31 files. In each case, the cited repair changed seven of the earlier PR's tracked additions.

The tokenizer counted 46 new operation patterns in the first case and 114 in the second. More patterns alone do not guarantee higher priority. The score combines many inputs and competes against the other PRs in that project. Search the offline report for either PR number and open **Queue positions and patch score** for the aggregate contributions. The score cannot locate the faulty lines or establish the cause of either failure.

### Runtime and score checks

An [uncached replay from Git](../scripts/token-speed.mjs) used up to 32 PRs per project, 1,417 PRs and 1,962,180 changed lines in all. It reproduced every saved patch score, line count and findings score on both passes. The patch tokenizer averaged 24.7 ms per change, compared with 160.0 ms for Unslop's evidence checks and findings score. The median project averages were 16.2 and 93.2 ms. The slowest project for the tokenizer took 355.0 ms per change. The tokenizer was faster in all 45 projects.

These are batch timings on Windows x64 with Node 24.19.0 while other analyses were running. They include reading Git objects. They exclude process startup, sample selection, training and model loading. The two passes used opposite orders. The file system could cache objects. Unslop's checks do additional work to identify and explain concrete findings. The time it takes a reviewer to assess a change was never measured.

## A secondary test of repeated changes

The [history tokenizer](../src/recurrence.ts) compares each change with up to 128 earlier changes in its repository. It keeps message and path terms separate from code. For code it compares triples of role names, operations with the tokens on either side, pairs of identifiers with one separating token, and other three-token sequences. Each channel measures how many patterns recur, how recently and how similar the closest earlier change was. The history never contains later edits or defect labels.

The 45 projects below were already used to evaluate the original tokenizer when this extension was designed. Treat this replay as exploratory. The [secondary protocol](../benchmarks/history-protocol.md) and [frozen weights](../benchmarks/history-lock.json) specify how to evaluate it on the separate replication. The models use the same 85 training repositories.

| Replay on 69,331 changes | Cases at 10% | Product cases | Mean fraction opened ↓ |
|---|---:|---:|---:|
| Original patch ranking | 418 | 302 | 28.28% |
| Messages, paths and volume with message and path history | 411 | 291 | 27.87% |
| Original patch inputs with message and path history | 429 | 306 | 27.75% |
| Same plus current code-pattern counts | 427 | 305 | 27.75% |
| **Full history tokenizer** | **436** | **314** | **27.60%** |

Adding history gained 50 linked cases and lost 32 at the 10% cutoff. It selected 41,910,354 lines versus 48,067,373. At 10% it improved the count in 13 projects, tied in 27 and lost in five. MUI X alone contributed seven of the 18 net gains. The gain in recall over the static score was +1.37 percentage points (paired project interval +0.21 to +2.91). Of the 69,331 changes, 5,561 reached at least one limit in the extra code or file pass. A cap can obscure a late change. The study estimates performance at the caps actually used.

With a 10% budget for opening PRs and reading lines, the history tokenizer reached 380 cases versus 377 for the original score. Weekly review lists with 10% of slots per week reached 424 versus 430. Restricting the fit to pre-2026 outcomes and the test to 2026 changes gave 277 versus 267 in project queues. The difference in the dated test included zero (−0.70 to +2.74 recall points). The comparison with current pattern counts saved an average 0.15 points of the queue (+0.05 to +0.26), but its cutoff advantage was less certain (+0.68 recall points, −0.20 to +1.75).
