# Measure detection accuracy and review time

Use two independent reviewers to evaluate a saved [weekly audit](weekly-review.md). The evaluator produces a blank worksheet and scores completed copies locally. It never contacts a repository or infers a human judgment from a finding, a later edit or a commit message. The [standalone archive](cli-install.md) accepts `node cli.mjs evaluate` wherever the examples use `node dist/src/evaluation-cli.js`.

For the three registered public samples, follow the [reserved history procedure](validation-followup.md#prepare-a-reserved-sample). It selects the next 40 first-parent landings and produces separate reviewer and coordinator files.

## 1. Freeze the study before opening the holdout

Build Unslop and choose a later, previously unseen range of first-parent history. Keep all study files outside the audited checkout. Generate a proposal once.

~~~sh
node dist/src/evaluation-cli.js targets > targets.json
~~~

Review the proposed thresholds with the people who will use the report. Decide what qualifies as harmful evidence loss and what follow-up justifies a review. Record that rubric, the two Git boundaries, build revisions, runtime, configuration profile, evaluation code and the finalized targets in a dated, immutable study record **before** reading the reserved changes. A new invocation generates a different random seed. Keep the original seed throughout the study.

| Target | Proposed starting point |
| --- | --- |
| `rules` | The eleven kinds that can block. Informational occurrences are omitted when drawing flagged samples. Remove any kinds outside the agreed scope before freezing. |
| `samplePerGroup` | Draw up to 30 further flagged and 30 further unflagged commits per rule. Increase this for rare losses or narrow target intervals. |
| `minDenominator` | Require at least 10 observed cases in a metric's denominator to assess its target. |
| `minPrecision`, `minRecall`, `maxFalsePositiveRate` | At least 70% precision, at least 70% recall and at most 10% false positives among clean changes. |
| `budgetSeconds` | Allow each list 3,600 person-seconds in total, combining both reviewers' times. |
| `minActionableRate`, `minExtraActions` | At least half the reviewed ranked commits justify action and the ranked list identifies at least one more actionable commit within budget. |

These defaults are proposals for a trial. Small samples can leave even a promising result inconclusive. The software binds worksheets to their exact audit and targets. Human oversight establishes that the study really was frozen in advance and that the reviewers worked independently.

## 2. Prepare the worksheet

Use a full SHA for each boundary, with the previous checkpoint excluded and the current head included. Supply the frozen `--profile` to the audit when applicable.

Run `--review` without path, commit, merge or net-loss filters and without `--review-declarations`. This keeps every landing eligible for evaluation, including those where the scanner found nothing. Sampling and scoring reject filtered reports with `use-unfiltered-review`.

~~~sh
node dist/src/audit-cli.js --repo /work/project --after "$BASE" --head "$HEAD" --review --top 10 --json > weekly.json
node dist/src/evaluation-cli.js sample --audit weekly.json --targets targets.json > worksheet.json
~~~

The sampling population includes every nonempty landing with complete coverage, including commits with no findings. Empty commits, skipped paths and parse errors exclude their landing. Record how many landings this excluded and investigate systematic gaps.

1. Take up to ten ranked commits and the ten newest eligible commits from the audit's first-parent order. Eligibility includes contextual changes with outstanding blocking signals. Include every fully scanned member of either list once.
2. For each rule, separate the remaining commits by whether that finding occurred at landing. A later resolution keeps its original flag. Repeated findings count once per commit. Select up to `samplePerGroup` from each side by a deterministic hash of the seed and SHA. Repeat for the presence of any selected rule. This draws examples beyond the shortlist whenever available.
3. Combine those draws, remove duplicate SHAs and shuffle the worksheet independently of the selection order. The two reviewers each get a clean copy. Withhold the original audit, ranks, predictions and the other reviewer's answers until both copies are final.

## 3. Record independent decisions

Each reviewer sets a distinct `reviewer` identifier, keeps the study digest and rule list unchanged, and inspects the full change against its first parent, including setup, relevant behavior, replacement coverage and documented migration requirements. Use the same rubric for every SHA. The evaluator cannot check what a reviewer saw.

| Field in each worksheet row | What the reviewer records |
| --- | --- |
| `classification` | `weakening` for a genuine loss of checks or safeguards, `cleanup` for justified retirement or migration, `preserved` for intact or stronger evidence, or `unresolved` when the evidence is inconclusive. |
| `rules` | List the selected kinds of genuine weakening found in the diff, including anything the detector might have missed. Use an empty array for cleanup, preserved behavior or loss outside the chosen catalog. |
| `actionable` | A Boolean indicating whether this change merits a concrete follow-up under the agreed rubric. This is judged independently of the finding count. |
| `basis` | A short explanation or private reference supporting a decision. Avoid copying source, credentials or customer data. |
| `seconds` | Positive whole seconds actually spent by this reviewer. Leave unknown durations null. |

Leave `classification`, `rules` and `actionable` null for an unreviewed row. For `unresolved`, leave `rules` and `actionable` null. Missing rows remain pending. Archive each original worksheet before comparing results.

## 4. Score and interpret

~~~sh
node dist/src/evaluation-cli.js score --audit weekly.json --targets targets.json \
  --labels first.json --labels second.json > evaluation.json
~~~

The scorer rejects duplicate SHAs in a sheet, out-of-sample commits, repeated reviewer IDs, incompatible target settings and edited audit inputs. A successful command can report insufficient evidence. Invalid inputs exit with code 2. No result changes a merge decision.

- **Coverage.** `coverage.byStatus` lists agreed outcomes, missing reviews, explicit unknowns and disagreements. Agreement requires the same classification, set of rule kinds and actionability. `recordedSeconds` sums known review times across both worksheets once per reviewer and commit. A disagreement requires investigation. Preserve the original record.
- **Detection.** `rules` evaluates each rule against independent labels for that rule. `overall` compares any selected flag with any agreed weakening, including loss outside the catalog. Each result includes the population, sampled SHAs, observed true positives, false positives, false negatives, true negatives, pending cases and the SHA of each confirmed miss in its sample. A row drawn solely for another rule stays outside this rule's estimate. Any pending case in the relevant sample withholds its estimates.
- **Review effort.** `review` simulates the two original orders with the same budget. Both reviewers' recorded times are charged for each completed commit. Shared commits cost the same in each list. Stop at the first entry that would exceed the budget. The actionable rate divides agreed actions by completed reviews. `extraActions` compares those counts. `secondsSaved` compares time to reach the same number of actions, using the smaller positive yield. Negative values mean the ranked list took longer. Missing judgments or timing in either list, or no completed reviews in a list, prevent a comparison. When either list finds zero actions the equal-yield time difference remains unknown. This is a replay of measured effort and cannot estimate effects of review order or fatigue.

### How the estimates work

The sampled flagged and unflagged groups can have very different sampling fractions. For each group, count the positive judgments from the two timed lists exactly once. Then multiply the positive fraction in the additional random draw by the number of remaining commits in that group. Add the two contributions. Estimate negative counts by subtraction. The reported numerators and denominators can therefore be fractional. The observed counts are unweighted.

| Metric | Numerator | Denominator |
| --- | --- | --- |
| Precision | True positives | Flagged commits |
| False-positive rate | False positives | Clean commits for this rule |
| Recall | True positives | All genuine losses for this rule |

For each rule, the two random draws use simultaneous 95% Hoeffding bounds on the positive counts. For a draw of size `n` from `N` remaining commits, the count margin is `N × sqrt(log(4 / 0.05) / (2n))`, clipped to the range still possible after the observed labels. A census is exact. Rate intervals use the most conservative numerator and complementary count consistent with those bounds. This treats a preselected random seed as producing a uniform sample without replacement. It covers sampling uncertainty within a rule and window. It leaves reviewer error, selection of repositories, repeated tuning and comparisons across many rules outside the interval.

A metric meets its target when the full interval clears the threshold and misses when the full interval falls on the wrong side. A crossing interval, a small observed denominator, unresolved judgments or an undefined ratio leave the target insufficiently supported. The timing comparison describes only these lists. Repeat with fresh holdouts before extrapolating. Measure associations with later incidents separately using [independent outcomes](outcomes.md).

## Measure preserved splits and real losses

Use a fresh first-parent range that was held out of detector development. Freeze the exclusive base and inclusive head before looking at examples. Supply that full base SHA in both `audit --after` and the optional `lossHoldout.after` in the targets file. Include both `test-deletion` and `assertion-removed` in `rules`. Merge this example into your targets object.

~~~json
{
  "lossHoldout": {"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sampleSize":100}
}
~~~

Use the same sample and score commands above with an unfiltered full JSON review. The sampler draws up to the requested number of complete landings uniformly from the held-out range using the frozen seed. Reviewers see the union with the existing samples in blind order. Only the uniform draw contributes to the split comparison. Its membership is independent of detector output, net counts and rank.

Both reviewers should fill in `loss` for each row, in addition to their normal judgments.

- `preserved-split` means the split retained the relevant tests and assertions, including effective setup.
- `genuine-loss` requires a weakening with a deleted test or lost assertion in the reviewer’s rule list. Include losses masked by unrelated growth.
- `other` means neither class applies.
- `unresolved` or a blank means that the reviewer could not determine the answer.

The score reports false alarms among agreed preserved splits and recall among agreed genuine losses. It lists pending cases, misses and false alarms. A missing label, disagreement or unresolved case in the uniform draw withholds both rates. Each rate also needs its own minimum denominator. The `balanced` counts describe sampled landings with nonnegative net tests and assertions. They identify changes worth checking and never provide a false-positive estimate. These class-specific results describe the held-out sample only.
