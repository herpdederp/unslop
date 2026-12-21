# Does a weakening flag improve on change size?

In this public archive, **adding the historical test-weakening flag increased prediction error** for documented product bugs in the final week. Only Kody had enough data for that comparison. The result is exploratory. The flag came from an earlier detector, and every training PR for that week came from a selected matching study. These results cannot establish how well the current detector generalizes.

## What we compared

We took each distinct landing once from the [public outcome study](matched-outcomes.md). The two original samples contributed 1,322 eligible PRs. A later matching exercise contributed 727 additional PRs with reviewed outcomes. We used their individual records so that a control shared by two comparisons counts once. We excluded the rest of the matching pool because those outcomes were never reviewed.

We evaluated each project separately. Both models predicted the same later PRs using documented event rates from earlier PRs.

- The baseline groups changes by number of paths touched, using one, 2–5, 6–20 and 21 or more. An unseen group uses the overall training rate.
- The second model also splits each group by the presence of a blocking test weakening at landing. The comparison group includes all PRs without that particular flag. A size group needs at least five training PRs on each side. Otherwise the second model uses the baseline prediction.
- The [audit holdout rules](outcomes.md#compare-signals-with-change-size) require at least 30 training and 30 later PRs, at least five later PRs per side and supported groups for at least 70% of each side. A withheld score means that the evidence was insufficient.
- The primary outcome is a documented product bug within 30 days. A secondary outcome includes documented build and test defects. The archive combines build and test problems, lacks pre-merge validation results and has no verified negative assessments. A zero records the absence of a documented event. Whether an unreported defect existed remains unknown.

## Final week

The test period is November 9–15, 2026 UTC, the final seven days of the archive's landing window. Training requires the full 30-day follow-up to end **before** November 9. This leaves landings before October 10 UTC for training and excludes those from October 10 through November 8, even if they already had an early event. The study followed later events through December 18.

| Project | Archived PRs | Training | Overlapping follow-up excluded | Later PRs | Later PRs with weakening | Comparison |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Kody | 1,067 | 104 | 804 | 159 | 50 | Estimated |
| TanStack Query | 402 | 5 | 385 | 12 | 0 | Insufficient |
| Vitest | 287 | 114 | 155 | 18 | 3 | Insufficient |
| Dep-Ana-SF | 221 | 0 | 124 | 97 | 9 | Insufficient |
| Hono | 42 | 8 | 33 | 1 | 0 | Insufficient |
| Castmill | 30 | 2 | 10 | 18 | 2 | Insufficient |

Kody had training support for 38 of 50 flagged PRs and 97 of 109 others. Both models scored all 159 PRs. Lower Brier scores mean smaller average squared prediction errors. Gain equals baseline error minus error with the flag, so a negative gain means worse predictions.

| Kody outcome | Training events | Later events | Size only | Size plus weakening | Gain |
| --- | ---: | ---: | ---: | ---: | ---: |
| Product bug | 15/104 | 6/159 | 0.053873 | 0.060565 | −0.006692 |
| Any documented defect | 18/104 | 9/159 | 0.071926 | 0.076228 | −0.004302 |

All 104 training PRs came from the matching extension. All 159 later PRs came from the original samples. The documented product event rate changed from 14.4% to 3.8% across these different samples. Selection, event reporting and changes over time could all affect the scores.

## Sensitivity and limits

- Restricting both periods to test edits with either weakening or no blockers leaves 104 training and 119 later Kody PRs. The product score changes from 0.058129 to 0.061036, a gain of −0.002907.
- With only the original samples, no project meets the final-week requirements.
- Repeating the split at every UTC midnight inside each project's landing range yields 12 supported splits for Kody and two for Vitest. Product gains were negative across all 14. Each Vitest test period had only one documented product event. For the broader defect outcome, Kody's nine-day comparison showed a small positive gain. These overlapping windows reuse PRs and cannot be counted as independent replications.

The split was chosen retrospectively. The exercise answers a narrower question than whether weakening causes bugs, predicts a failed CI run or identifies a production incident. The archive supports a comparison for one historical blocking group. An independent validation needs fresh, representative history across more projects, per-rule signals, pre-merge validation status and separately reviewed outcomes, including checks for unreported defects.

## Reproduce the replay

Use Node 24 in a checkout with dependencies installed. The public study archive is a local research artifact excluded from Git. Supply the original `expanded-outcomes-study.zip` or an extracted folder containing its unchanged `original-rows.json` and `reviewed.json`. The [script](../scripts/retrospective-size.mjs) checks both file hashes. It reads the rows offline and prints aggregate JSON.

~~~sh
npm run build
node scripts/retrospective-size.mjs --input reports/expanded-outcomes
~~~

If starting with the ZIP, extract it in a fresh directory and point `--input` to the resulting `expanded-outcomes` subdirectory. A fresh checkout can run the [synthetic regressions](../test/retrospective-size.test.ts) as part of `npm test` without the archive. For a new dataset, use the [outcomes workflow](outcomes.md) with its own dates and coverage checks.
