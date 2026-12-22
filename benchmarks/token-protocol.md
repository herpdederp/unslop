# Tokenizer evaluation plan for the 26-project panel

This document records the local analysis plan before evaluating the final panel. It is a retrospective holdout experiment. Earlier development included many exploratory comparisons. There is no third-party registration.

## Question and population

Can tokenizing the edits and their surrounding source improve the ordering of merged changes for review, after accounting for the size and location of the change, the original Git subject, and Unslop findings?

Use the first-parent sample and the 30-day outcome definition in [the data notes](README.md). Count each landing once. A positive requires evidence linking an observed failure or missing behavior to that landing. Exclude administrative references, mere co-occurrence, speculative links and unexplained reversions. Keep product outcomes separate from test, build, documentation and developer-tool failures. Treat changes without discovered evidence as unlinked. Do not infer authorship.

The 26 repositories were fixed before examining any outcomes. Use all eligible projects even if results are poor. The selection cap of 4,500 merge SHAs per project is applied in ascending SHA order before eligibility checks. Review the candidate evidence with rankings hidden, fix the labels, then compute forecasts. Do not use this panel to choose models, coefficients, limits, thresholds or endpoints.

## Primary comparison

1. Pool the 39,235 development landings from the 27 earlier non-OpenClaw repositories before patch exclusions. Exclude any training row matching either an evaluation source fingerprint or the broader patch fingerprint. The previous 20-project confirmation set stays out of training.
2. Fit the two logistic regressions below on identical rows. Apply natural log of one plus each numeric feature, then center and scale with training means and population standard deviations floored at 0.30. Clip to ±4. Use an unpenalized intercept, L2 penalty equivalent to C = 0.001 and training-only project indicators scaled by five. Drop project coefficients for transfer. Use the TypeScript implementation with the same numerical tolerance for every model.
3. Rank by descending score within each project. Break ties by ascending full SHA. Review the ceiling of 10% of that project's eligible landings. Pool the resulting counts. The primary result is the difference in recall of documented cases between `contextModel` and `contextBase`. Also report newly captured and missed cases, actual review counts and total added plus deleted lines.
4. Resample project-weeks containing cases in 4,000 paired draws at fixed ranks. Use the 2.5th and 97.5th percentiles. Treat an interval spanning zero as inconclusive. Repeat by whole repository to check concentration. These intervals condition on observed evidence and fitted models.

**Reference.** `contextBase` has the 11 size and location measures, six alert fields and six original subject indicators from `changeContext`. It adds six controls for the amount of prior source and the distribution of edits. These count retained lines, the sum over files of log-one-plus retained lines times log-one-plus changed lines, hunks, files with retained lines and two clipping indicators.

**Token model.** `contextModel` adds 19 change features from the previous study and seven source comparisons. For each source file, compare additions and removals with retained lines from its pre-change blob. Count partial replacements of operations and identifiers, previously present control and general patterns, prior usage of incoming names, and previously unseen operations and control patterns. Local patterns use the token and its two neighbors. The final port shares the edit tokenizer's file filter, excludes a trailing empty line and uses only source for the context budget. Cap the source scan at 120,000 UTF-16 code units per file and 500,000 per change. Cap the diff scan at 300,000 and individual lines at 4,500.

## Secondary checks

- Compare with `contextEdits` to isolate the seven features and `contextVolume` to control for raw token counts. Repeat the prior comparison of `changeModel` and `changeContext`. Include Unslop findings alone, size alone and both. Report case-weighted average precision and ROC area within projects, including whole-project uncertainty.
- Limit training to outcomes maturing strictly before January 1, 2026 and evaluate 2026 landings in the unseen projects. Vary the review fraction to 5% and 20%. Repeat on product outcomes without refitting. Examine weekly queues, size strata, changes with code, complete analyses, unclipped changes, and separate queues for changes passing or triggering blocking rules.
- Compare the fixed, training-free `activity` ranking with the actual blocking queue, giving it at most that queue's number of PRs and changed lines in each project. Traverse in rank order, skipping whole PRs that would exceed the remaining allowance. Compare with the corresponding `activityChars` control. Repeat with the PR limit alone and with test-weakening alerts. Unslop flags serve other purposes too.
- Compare the new standalone `priority` score with the same formula using character, token, line and file counts. Its formula is log-one-plus incoming operations and replacement operations together, plus 0.35 times log-one-plus distinct test names, minus 0.30 times log-one-plus changed lines divided by 100 inside the logarithm.
- Apply per-project caps of 10%, 25% and 50% of changed lines with 10% of PR slots. In a separate comparison, fill as many slots as possible under both caps and use a uniform per-line penalty determined by binary search to select a feasible queue. This uses no labels. Lines are only a proxy for effort.
- Reuse the earlier follow-up line tracing and within-change location rules unchanged. Count likely later edits separately from adjudicated defects. Report how many reviewed changes qualify.

Secondary tests are descriptive. Preserve the primary outcome even when another score, subgroup or budget looks better. A successful retrospective comparison can justify an advisory pilot. It does not establish that reviewing a change would have prevented a defect.
