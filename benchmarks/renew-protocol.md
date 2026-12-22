# Do tokenized changes improve a review queue on new projects?

The earlier [field study](field-protocol.md) missed its first decision. That result stands. We then used all previous projects for development. The [sampling plan](renew-sampling.md) and [roster](renew-frame.json) define a separate test on 388 public JavaScript and TypeScript repositories. Keep every eligible PR, even when a detector is incomplete or a project has no linked cases. Use only the combined sample for the decision. Report the older and newer projects separately as checks.

## Independence and outcome

Use the [same outcome and follow-up rules](priority-protocol.md#fitting-and-sampling) on first-parent PR landings from January 1, 2025 through November 15, 2026 UTC. An eligible case has an explicit public attribution of a real failure, regression or consequential omission to that PR or its Git ID within the next 30 days. Count it once. Include product and tooling failures. Count unlinked PRs as having no observed report. A passing check or a missing report cannot establish that the code is good.

1. Fix project tips before collecting the records. Use original Git messages, changed paths, patches and existing Unslop detector results. Retain no author identifiers as model fields. Check for repeated landing IDs across studies.
2. Before screening any references, freeze the eligible commits and the analysis, including the 2–4 token weights described below. The two locks can be made in either order. Unlabelled counts and a map of which later edits replaced added lines can be cached independently. That map receives commit IDs, times and diffs only.
3. Screen public references with all ranks hidden. Follow the original restrictions on later edits, speculation and unrelated mentions. Preserve accepted and uncertain decisions. Record exact follow-up merge IDs, the time each PR became available and alias corrections. Freeze the outcomes before comparing scores. This is a local retrospective evaluation by one AI reviewer, without an independent timestamp or a human adjudicator.

## Fixed tokenizer and score

Use the [change tokenizer](../src/edit-api.ts) and the [same ordering rule](../src/priority/change-score.ts) in the portable tool and benchmark. It requires no labelled data at run time. The coefficients and feature choices reflect many experiments on earlier projects, including the 212-project field sample. Earlier improvements are exploratory.

- Split both sides of each Git hunk separately. Count hunks adding guards or effects, identifier parts introduced anywhere in the patch and distinct terms added to test-like paths. As in the previous study, a new name part repeated 100 times counts once. File categories, subword limits and [tokenization rules](../src/priority/structure.ts) stay fixed.
- Use the Git subject and body, file scope and capped size. Credit at most 128 added and 256 changed lines in the two explicit size terms. All changed lines still consume the review budget. Keep the previous 128 eligible changes in first-parent order. Decrease priority for very similar messages, paths and local code sequences. No later change contributes to a score.
- In existing source, compare sets of [three-token windows](../src/priority/regions.ts) centred on an operation, including its immediate neighbours. Both sides share 68,000 UTF-16 code units per PR. Treat the path and the first 128 code units of nonempty Git hunk context as a location. The optional header is a heuristic and need not identify a unique function. Track up to 1,700 distinct locations in each set per PR. Add one quarter of log(1 + repeated locations) where both the current and an earlier edit changed an operation window there. Missing headers cannot match.

The [controls](../scripts/token-regions.mjs) retain the same file scope, size caps and activity terms. Ordinary counts use hunks with nonempty tokenized additions, added lexer tokens divided by 20 and added test lines. The character replacement uses the same hunk count, added source characters divided by 100 and added test characters divided by 40. Both keep the location bonus for any touched header. The two broadest controls also replace message and path vocabulary with character lengths and exact file recurrence.

## Review budget and decision

Use the [previous backlog allocation](field-protocol.md), run independently for every project and method. Open up to the ceiling of 10% of its PRs and spend up to the floor of 10% of added plus deleted lines. Use the largest feasible number of whole PRs for every method. When the highest scores exceed the cap, the [allocator](../src/defect-model/budget.ts) subtracts a common price per line for that method. Break ties by ascending full Git ID. Report actual lines used. Line counts measure volume. We have no observed review times.

The primary metric is the difference in recall of linked cases, summed over projects. Form a paired 95% percentile interval with the [fixed bootstrap](../src/defect-model/paired.ts) over whole projects containing cases in roster order, 4,000 replicates and seed 125371. Include projects with no cases in workload totals. Record gains and losses, project wins and losses, and leave-one-project-out ranges. A step passes only if the unrounded lower bound is greater than zero against **every** listed control. Stop confirmatory claims at the first failed step. Report later results as descriptive.

| Step | What a pass would support | Compare `tokenChanges` with |
|---|---|---|
| 1 | Improvement on Unslop at this budget | `tokenRules` and `tokenBaseline`, the original fitted rankings of findings alone and findings plus volume, file mix and token counts |
| 2 | Improvement from the full token representation beyond size and file activity | `changeSizeWords` and `changeSizeLength` |
| 3 | Contribution from code and test features conditional on the same message and path signals | `changeWords` and `changeLength`, dropping code sequence similarity as well as substituting counts |
| 4 | Contribution beyond code repetition and test vocabulary | `changeRepeatWords`, `changeRepeatLength` and `changeTestWords` |
| 5 | Added value of the operation-specific location match | `changeAny` and `changeNoRegion` |

Passing a step cannot show that every individual feature helped. The first two Unslop comparisons use its real findings with the [same 85-project calibration](priority-protocol.md) as before. Unslop itself has no standard policy for selecting a top tenth. Also include individual flags, the previous edit rule and the previously fitted patch, history, context and combined scores.

## Separate BPE experiment

Compare the [untrained within-change frequency](../src/defect-model/tokens.ts) of overlapping 2–4-token windows in added JS/TS with their token and character counts. Use `o200k_base` for tokenization, then form windows. Never join different sides, files or hunks. The BPE algorithm itself supplies neither the windows nor a defect prediction.

Also test a supervised frequency table on these unseen projects. Train only on the earlier 85, 45, 99 and 212 projects. Keep source, test, removal and addition channels separate within 32-bit window hashes, which can collide. Fit a parallel table for TypeScript scanner token kinds. Use the fixed 131,072 code-unit budget and these [counting rules](../scripts/token-windows.mjs).

1. Choose up to 49,152 hashes for each representation using only a deterministic one-in-32 subset of the first 85 projects. Require at least four documents and break frequency ties by unsigned hash.
2. Count distinct PRs for each hash. Estimate the [weight](../src/defect-model/window-score.ts) as log((observed cases + 16) / (expected cases + 16)), rounded to a millionth. The expected count uses the earlier no-patch history score with an offset matching the training project's reporting rate. No offset is estimated on the new projects.
3. Sum matched weights and divide by the square root of the number of matches. For TF-IDF, multiply by the log-scaled term frequency and smoothed inverse document frequency and normalize by the vector length instead. Return zero on no matches. Clip to ±1.5 and add half this value to the frozen history score.
4. Compare `bpeHistory` and `tfidfHistory` with unchanged `tokenPast` and the corresponding controls that replace each hash's weight with the mean for its power-of-two band of training document counts. This retains match count, vocabulary and IDF while removing distinctions within each band. Also report the syntax and no-patch variants. Earlier exploratory scores that used panel-specific scaling are kept separate.

These comparisons are descriptive. A higher score for the whole system cannot on its own establish a benefit from BPE. The tables are separate from the fixed tokenizer.

## Adding tokens to the existing rankings

A replacement ranking can do well by reproducing information the current tools already have. Test this directly with a second [comparison](../scripts/token-augment.mjs). Average the within-project percentile ranks of the tokenizer and each of three existing scores, using the midpoint of ties. Use findings, findings plus volume, and the fitted history model separately. Apply the same PR and line limits to each combination.

Compare with the unchanged ranking and its percentile version alone. A monotone rescaling can change which PRs fit after applying the price per line. Compare identical combinations substituting the simpler controls for the tokenizer, including BPE window frequency versus BPE token and character counts. Give both inputs equal weight in every comparison. These are descriptive backlog comparisons and use no fitted combination weights.

## Additional checks

- For each existing Unslop signal, also measure the exact queue it produces. For each project fix the number of slots to the number of alerts and the line cap to the sum of their changed lines. Compare the actual flagged PRs with the rankings under those limits. Keep zero-alert projects at zero reviews for every method. This compares allocation for review. Retain the original blocking and evidence decisions.
- Repeat the queue at 5% and 20% under both caps and with 10% of PRs alone. Report within-project rank, case-weighted average precision and ROC area. Report product cases, source changes and the subset excluding incomplete scans and exact training fingerprints from the original 85 projects.
- For 2026 landings, compare with fitted controls trained only on earlier PRs whose 30-day window closed before January 2026. Previous unlabelled changes can supply context. This is a test of different projects across overlapping calendar periods. The later development choices preclude a purely prospective claim.
- Reproduce immediate decisions, including a check excluding reports already known at the latest Git or public merge time in the prefix. Repeat on otherwise passing, complete scans. Compare cases with unlabelled PRs of equal size or within 10% of each other and 90 days, matching project and source presence. Repeat among PRs mentioned later, and check whether a score predicts mentions alone.
- Keep the primary review lists fixed for changes to outcome definitions. Count unshared references, issues alone and uncertain cases included. Trace later edits to the precise substantive production JS/TS lines introduced by the original PR, through all intervening first-parent changes. Test both named follow-ups and an alternative that requires only a fix-like title within 30 days. Check whether those edits also increased the number of recognized test assertions across complete changed test files. Treat unreadable or ambiguous tests as unknown. Contrast these subsets with any later edit to an introduced line. An assertion increase cannot establish a failing test on the original code.

No secondary analysis can reverse the decision. This study cannot identify the author, establish causation, certify a merge gate or determine the absolute rate of defects.
