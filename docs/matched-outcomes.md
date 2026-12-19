# Does test weakening predict more bugs among comparable PRs?

**The expanded study found no clear increase in documented product bugs.** Across 454 matched pairs, 37 PRs with blocking test weakening (8.1%) and 40 PRs without blockers (8.8%) had a documented product bug within 30 days. Kody contributed 405 pairs. Keep the signal advisory while testing it in more projects.

## Expanded study

We kept all 94 previous pairs intact. Before reviewing new outcomes, we fixed the same 2× matching rules and selected two comparisons. One used exclusively new PRs. The other searched for new controls for the 103 previously unmatched weakening PRs.

We screened all remaining exact first-parent matches in the original October 1–November 15, 2026 window for Kody and TanStack Query, plus Vitest from July 1 to September 30. After removing 24 incomplete and two empty changes, 1,891 of 1,917 PRs were eligible. The same detector, pinned heads, evidence rules and 30-day horizon applied throughout. The new sample contained 487 weakening and 643 unflagged PRs touching tests. We locked the pairs before reviewing 1,260 potential links for the 727 distinct newly selected PRs. Reviewers did not receive detector scores. No negative labels were assigned to unreviewed PRs.

| Comparison | Pairs | Product bugs, weakening vs control | All defects, weakening vs control |
| --- | ---: | ---: | ---: |
| Previous samples | 94 | 1 vs 4 | 3 vs 4 |
| New PRs alone | 360 | 36 vs 36 | 42 vs 39 |
| Combined, no reuse | 454 | 37 vs 40 | 45 vs 43 |
| Combined excluding Kody | 49 | 0 vs 2 | 0 vs 2 |
| Combined pairs already within 1.5× | 189 | 13 vs 19 | 14 vs 20 |
| Combined pairs already within 1.25× | 64 | 7 vs 3 | 7 vs 4 |

Four combined pairs had product bugs on both sides, 33 on the weakening side alone and 36 on the control side alone. The difference was −0.66 percentage points (two-sided exact McNemar p = 0.81). The matched odds ratio was 0.92 (exact 95% interval 0.55–1.51). This is compatible with meaningful changes in either direction. Distinct PRs can share an incident or a repair, which limits the independence assumption. The two tighter subsets were exploratory checks after inspecting residual imbalance. The weakening PRs touched a median of 11 files versus eight across the combined sample. The subsets retained existing pairs without rematching.

The separate search for controls found candidates for 35 of 103 unmatched PRs and paired 33, including three of nine previously excluded product cases. These pairs yielded three versus seven product bugs. We excluded this comparison from the combined result because it shares 26 controls with the new-only analysis. Six of the original ten weakening PRs with product bugs still lack comparable controls.

On the 360 new pairs, direct GitHub discovery found a correct reference for 10 of 81 PRs with any verified defect, up from five under the old rules. Adding issue-to-closing-PR leads raised that to 14 of 81. This measures coverage of a reference-based review set. Bugs without visible references can escape both methods. One confirmed case involved [Vitest #10713](https://github.com/vitest-dev/vitest/pull/10713), [the browser-mode report](https://github.com/vitest-dev/vitest/issues/10836) and [the subsequent fix](https://github.com/vitest-dev/vitest/pull/10856).

For planning, detecting an increase from 9% to 13.5% would take about 813 independent pairs at 80% power and a two-sided 5% threshold. This averages the exact test's rejection probability over the binomial number of discordant pairs, assuming independent outcomes within and between pairs. Actual needs depend on reporting, project mix and clustering. Prioritize projects beyond Kody with comparable test changes, and look for unreferenced defects on both sides.

## How to repeat the comparison

Run the local analysis with Node from the project checkout. It prints JSON with match IDs, balance diagnostics, paired outcome counts, repo-level results and sensitivity analyses.

~~~sh
node scripts/match-weakening.mjs --input reviewed-prs.json > pairs.json
~~~

Supply a JSON array with one row per **eligible, mature** landing, using the same follow-up length and detector across the sample. Run each separately sampled window on its own. Include only reviewed outcomes in the labels. Exclude incomplete, ambiguous or duplicated mappings before matching.

~~~json
[
  {
    "repo": "owner/project",
    "pr": 12,
    "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "publisher": null,
    "blocking": "weakening",
    "files": 7,
    "lines": 210,
    "testFiles": 2,
    "testLines": 50,
    "addedTestFiles": 1,
    "sourceFiles": 3,
    "sourceLines": 120,
    "observed": ["defect", "product"]
  }
]
~~~

- `blocking` is one of `weakening`, `otherBlocking` or `noBlocking`. Use the [blocking groups](outcomes.md) at landing. `publisher` is the known agent publisher, or null if unknown.
- Compare each merge against its first parent. Count files and additions plus deletions with Git numstat, with rename detection disabled. Include all text files in total size. Use Unslop's `isTest` for JS/TS tests and `isSource` excluding tests for other JS/TS code. New test files count toward `addedTestFiles`. A deleted or modified test file counts toward existing test scope. Renames can therefore appear as removal plus addition. Generated files can affect size.
- `observed` contains `defect` for a confirmed repair or attributable regression, plus `product` when it affected product behavior. Classify using reviewed evidence because an audit's generic defect flag can also mean test or build failure. Use an empty array when no defect was documented. Silence leaves actual defect status unknown. Exclude rollbacks with no defect evidence. Count each PR once per outcome.

## Initial 94 pairs

The primary comparison used the [original 851 landings](outcome-validation.md) and their existing labels. We recorded the matching plan before calculating pairs. The primary endpoint was a documented **product** bug. A secondary endpoint included test and build failures. Outcomes were held out of the matching calculation. The original labels had already been inspected during the previous study.

Each weakening PR can be paired with one test-touching PR with no blockers. Both must be from the same repository, agree on whether they changed non-test JS/TS source, and agree on whether they changed an existing test file. Each of four size measurements must be within a factor of two of its counterpart. They are total paths, total changed lines, test paths and changed test lines. Zero matches only zero. A maximum-cardinality assignment then minimizes total squared log ratios, with stable SHA ordering. No control is reused. The exact two-sided McNemar test uses only pairs where the outcomes differ. The interval is for the odds of a weakening-only event versus a control-only event among discordant pairs. A null upper bound means unbounded. With no discordance there is no direction to estimate.

We repeated this comparison on up to 200 earlier, disjoint PRs per repository within the original October 1–November 15, 2026 window. These PRs immediately precede the original sample in first-parent order. Four projects had earlier matches to GitHub records. Kody contributed 197, Vitest 48, TanStack Query 200 and Dep-Ana-SF 26. We reviewed 270 possible links without viewing signal status. We used the same frozen detector, evidence sources, eligibility and 30-day horizon through December 18. The projects and calendar period overlap with the first study. The two batches were paired independently.

| Sample | Weakening vs controls before matching, product | Pairs | Product bugs | All defects |
| --- | --- | ---: | ---: | ---: |
| Original 851 | 6/106 vs 11/251 | 50 | 0 vs 3 | 1 vs 3 |
| Earlier 471 | 4/91 vs 2/108 | 44 | 1 vs 1 | 2 vs 1 |
| Combined pairs only | 10/197 vs 13/359 | 94 | 1 vs 4 | 3 vs 4 |

The combined product difference was −3.2 percentage points (two-sided p = 0.375, matched odds ratio 0.25, exact 95% interval 0.005–2.53). The all-defect difference was −1.1 points (p = 1). These exploratory intervals assume independent pairs. Reporting varies by project and affected PRs can share underlying problems.

### What matching removed

The 106 original weakening PRs touched a median of 12.5 files versus four for test-touching controls. After matching, the medians were 10 and eight. Line counts and test-line counts were closer on the log scale. File-count imbalances remained. Of 197 weakening PRs across both samples, 86 had no acceptable control and 17 lost a match because controls could only be used once. All six product cases from the original weakening group and three of four earlier cases lacked a close control. Kody supplied 67 of 94 pairs.

| Sensitivity check across both samples | Pairs | Product bugs, weakening vs control | All defects |
| --- | ---: | ---: | ---: |
| Tighter size limit of 1.5× | 61 | 1 vs 2 | 2 vs 2 |
| Primary 2× limit | 94 | 1 vs 4 | 3 vs 4 |
| Wider 3× limit | 123 | 5 vs 4 | 9 vs 4 |
| Allow new-only tests to match edits | 100 | 3 vs 4 | 5 vs 5 |
| Use only JS/TS for total line churn | 93 | 1 vs 3 | 3 vs 3 |
| Also match publisher group, including unknown | 82 | 1 vs 3 | 3 vs 3 |

Differences are sensitive to which PRs have controls. Keep weakening as a review prompt. A stronger next sample would deliberately include large PRs with substantial test edits and no blockers, and review unreferenced defects as well as documented ones.

## Automatic discovery

The revised GitHub rules read direct Markdown links and prose around inline code. They surface tentative links when a change or date reference appears near a concrete failure. These links do not confirm defects. The original Kody sample was used during development. We also measured the new rules on the disjoint earlier PRs after freezing the direct matcher. Unslop's ruling on a PR never determined its outcome label.

| GitHub discovery | Previous | Revised |
| --- | ---: | ---: |
| Original PRs with at least one correct link to a reviewed defect | 7/24 | 10/24 |
| Earlier PRs with at least one correct link to a reviewed defect | 3/15 | 4/15 |
| Direct review candidates across both samples | 39 | 46 |
| Direct links to reviewed issue reports | 0/16 | 1/16 |

Four of seven new candidates corresponded to reviewed defects. Possible rework counts as discovery when the exact source and target match an adjudicated repair. It still needs review. Git messages independently contributed one additional hit in the earlier sample. These are coverage counts within a review set and cannot establish recall for all bugs. A later, separate list follows issue references to explicit closing PRs. It is excluded from this comparison and from the defect rates.


The later review list surfaced 22 PR → issue → closing PR paths. Four matched verified issue links, including [Hono PR #5608](https://github.com/honojs/hono/pull/5608), [issue #5610](https://github.com/honojs/hono/issues/5610) and [closing PR #5611](https://github.com/honojs/hono/pull/5611). One of those four was also discovered directly. This check was added after inspecting the results. Its contribution needs assessment on another sample.
