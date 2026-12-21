# Check signals against later outcomes

See the [30-day validation study](outcome-validation.md) for a worked comparison across new repositories, including the limits of automatic discovery. The [matched follow-up](matched-outcomes.md) compares PRs within repositories by change size and test scope.

Use the [history audit](audit.md) to ask whether a change carrying a given signal was more likely to have a documented defect within a fixed number of days. The audit freezes the signal at the original landing, even if a later edit clears it. A disappearing signal alone tells us nothing about whether the change caused a defect.

## Choose a cohort and follow-up period

From a built Unslop checkout, select the original landings with `--from` and `--to`. Pin `--head` to a later commit on the same first-parent chain. For this October example, use a revision from December 1 or later so even the last October landing has 30 days of Git history.

~~~sh
node dist/src/audit-cli.js --repo /work/project --head "$OBSERVATION_SHA" \
  --from 2026-10-01 --to 2026-10-31 --follow-up-days 30 \
  --git-outcomes --github-prs /private/prs.json --json > outcomes.json
~~~

Use `--outcomes FILE` for independent records. It can run alone or alongside Git or GitHub discovery. Add [factory mappings](factories.md) to see the same comparisons within each assigned group.

~~~sh
node dist/src/audit-cli.js --repo /work/project --head "$OBSERVATION_SHA" \
  --from 2026-10-01 --to 2026-10-31 --follow-up-days 30 \
  --factory-map /private/rules.json --github-prs /private/prs.json \
  --git-outcomes --outcomes /private/review.json --all
~~~

- `--follow-up-days` accepts 1 to 9999 whole days and defaults to 30. Each day is 24 hours from the landing's Git committer time. This measures time since landing. Confirm deployment independently before attributing a production incident.
- Git observation ends at the committer time of the pinned head. Each JSON feed ends at its `through` timestamp. With multiple sources the earliest cutoff applies. Use whole UTC seconds for reproducibility.
- An event must be strictly later than its landing and at or before both the follow-up deadline and the observation cutoff. The original landing window can close well before those deadlines.
- Only fully scanned, nonempty landings with the entire follow-up period enter the comparisons. Even a known early incident on a pending landing waits until the deadline. This avoids comparing older work with recent work that has had less time to fail.

All outcome sources enable factory analysis. They cannot be combined with `--attribution-only`. Outcomes are advisory and do not change the ordinary audit's blocking findings or exit policy.

## Find leads in GitHub PRs and issues

Use the [optional exporter](github-export.md) to capture merged PRs and issues. Pass `--hostname HOST` for GitHub Enterprise and explicitly opt in with `--allow-private` for internal or private data. Only this separate step contacts GitHub. Pin local history through the observation period. Keep the export with the audit inputs because descriptions can change.

~~~sh
node scripts/export-outcomes.mjs --repo owner/project --branch main \
  --from 2026-10-01 --through 2026-12-01T23:59:59Z --out .work/snapshot
node dist/src/audit-cli.js --repo /work/project --head "$OBSERVATION_SHA" \
  --from 2026-10-01 --to 2026-10-31 --follow-up-days 30 \
  --github-prs .work/snapshot/github-prs.json --known-agents \
  --github-outcomes .work/snapshot/github-outcomes.json --all
~~~

`--github-prs` supplies publisher attribution. `--github-outcomes` can run independently and resolves PR numbers by exact merge SHA. Its JSON object contains `repository` (owner/name), `through`, `pullRequests` and `issues`. Supply `branch` and `from` to identify the selected branch and ensure observation starts by the earliest landing. Each record needs a number, title and event timestamp. Include the body and `lastEditedAt` when available. PRs use `mergedAt`, `mergeCommit.oid` and optionally `baseRefName`. Issues use `createdAt`. An explicit `--github` for HTML or review must agree with the snapshot.

A later PR must land on the pinned first-parent chain. An issue can name a prior PR or commit directly. Local PR numbers, same-repository links and full SHAs can identify targets. Explicit causal language such as “Regression from PR #123” can yield a probable report. A merged “Reverts owner/project#123” is a provisional rollback. “Follow-up to #123” can suggest rework. A bare “Fixes #123”, closing an issue or touching a shared file is insufficient. The detector skips speculative and quoted text conservatively, so genuine reports can be missed. If a supplied edit timestamp is later than the observation cutoff or the landing's deadline, the text is excluded. Edits within the window may still shift the apparent time of a claim.

Markdown PR links and nearby inline identifiers are supported. Explicit timing or change descriptions accompanied by a concrete failure can produce possible links. They do not enter defect rates.

The audit also lists chains from a mature PR to an issue mentioning it, then to a later merged PR containing an explicit closing directive. Inspect `outcomes.github.issueTrails`, use `--all` or expand the links in HTML. Both later steps must fall within follow-up. The closing PR must be on the pinned first-parent chain. Multiple PRs can be mentioned by one issue. This list is separate from event counts. A supplied review for the target and issue or closing PR removes the chain from the list.

Review the original evidence before confirming a link. GitHub discovery alone never confirms defects. JSON exposes stable source IDs such as `github:owner/project#456` on GitHub.com and `github:git.example.org/owner/project#456` on another host and omits the GitHub bodies. A Git discovery and its corresponding merged PR share a key for the same target and event kind. A reviewed event can confirm or dismiss either alias. Duplicating both aliases in the reviewed feed is an error. An export with no issues can mean the project tracks bugs elsewhere.

## Supply independent evidence

Keep the input outside the audited checkout. A reviewer should link events to the **original landing SHA** using a reproducer, bisect, incident analysis or other evidence independent of Unslop. Check flagged and unflagged changes under the same criteria. Reviewing only alerts will bias the result.

The following JSON uses fictitious commits. The first landing caused a confirmed incident followed by a corrective fix. The second has a reviewed negative assessment through the end of observation.

~~~json
{
  "through": "2026-12-01T00:00:00Z",
  "events": [
    {
      "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "at": "2026-11-02T08:05:00Z",
      "kind": "incident",
      "confidence": "confirmed",
      "source": "incident-482"
    },
    {
      "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "at": "2026-11-03T14:00:00Z",
      "kind": "fix",
      "confidence": "confirmed",
      "source": "git:cccccccccccccccccccccccccccccccccccccccc"
    }
  ],
  "noDefect": [
    {
      "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "through": "2026-12-01T00:00:00Z",
      "source": "review-904"
    }
  ]
}
~~~

`through` and `events` are required. Use timestamps with `Z` or an explicit UTC offset and full lowercase 40-character Git SHAs. Use a stable, nonempty source identifier of at most 512 characters. Reports can include these identifiers. Keep credentials, customer information and private incident details out of them.

Use `confirmed` for an established event of the stated kind, `probable` for a credible link awaiting confirmation and `possible` for a review lead. A supplied event replaces a discovered link with the same combination of commit, kind and source. Use `dismissed` with the same fields, including the event timestamp, to remove that link. Duplicate event keys within a feed are invalid.

Use `kind: "regression"` for a bug report linked to the landing, even if there is no corrective fix or production incident. Set `at` to the time of the report. A report alone may be provisional. Confirm it only when the evidence establishes that the landing caused the bug.

The optional `noDefect` array is for explicit negative assessments only. Each commit can appear once. Its assessment must span the full follow-up period to count and cannot extend beyond the feed cutoff. A qualifying negative assessment conflicts with any confirmed regression, fix or incident in the period. Missing reports leave the landing's defect status unknown.

## What Git can establish

`--git-outcomes` scans later first-parent commit messages locally, including those after `--to`. It considers full SHA references and local PR numbers mapped to exact landing SHAs through the [PR export](factories.md#bring-github-and-ci-data). A PR does not need a factory assignment to serve as a link.

- An explicit statement such as `This reverts commit <full SHA>.` identifies a rollback. A PR-only rollback is provisional. Even a confirmed rollback may reflect a product decision.
- A repair commit that explicitly attributes a regression to an earlier landing can yield a probable fix. Weaker wording can produce a possible fix or possible rework. Ordinary mentions, a shared path or a generic `Fixes #123` issue closure are insufficient.
- Git discovery alone never confirms a defect or production incident. It can miss squashed, indirect or undocumented links. Inspect the later commit named by `git:<later SHA>` before promoting or dismissing a candidate.

### Find later repairs to the same tests

Add `--same-test-fixes` to `--git-outcomes` to find leads even when a later repair omits the original SHA and PR. This extra local scan reads changed test blobs from the cohort and follow-up history. It never runs tests or project configuration.

~~~sh
unslop audit --repo /work/project --head "$OBSERVATION_SHA" \
  --from 2026-10-01 --to 2026-10-31 --follow-up-days 30 \
  --git-outcomes --same-test-fixes --all
~~~

For each mature landing the scan looks for a later first-parent edit during follow-up. The later subject must start with `fix`, `bugfix`, `hotfix`, `repair`, `correct` or `restore`. The two edits must touch the same unique static test registration in the same path, using the same detected runner, suite nesting and literal title. A removed test qualifies only when the repair restores its original syntax. A change confined to a sibling test, whitespace or comments cannot establish a match.

Only the most recent edit of that test is eligible, even if a subsequent edit falls outside the original cohort. Ambiguous registrations, unsupported files, parse failures and history gaps break the link. The scan can miss renamed, moved, parameterized or dynamically registered tests, and fixes that only change production code.

Review `outcomes.sameTestFixes` in JSON or expand **Later repairs touching the same tests** in HTML. Each pair lists the original commit, the later `git:<SHA>` source, time and matching paths with both revisions and line numbers. A deletion points to the original parent. The summary returns a pair count. Direct event links and supplied reviews, including dismissals via the matching GitHub PR, take precedence.

These are **review leads only**. A correction could concern a test fixture or a later change. Inspect both diffs and [supply independent evidence](#supply-independent-evidence) to confirm or dismiss the link. These leads alone never change outcome counts, assessment coverage or predictive scores.

## Read the results

Text shows the comparison for any blocking signal. Use `--all` for all metrics and linked events, or inspect `outcomes` in JSON. Start with `through`, `excluded` and `records`. Check unmatched, out-of-window and dismissed events separately from pending, partially scanned or empty landings.

Each mature landing counts at most once per outcome, even if it caused several incidents. Categories can overlap.

| Comparison | Landings counted as positive |
| --- | --- |
| `defect` | Confirmed regression report, corrective fix or production incident |
| `reported` | Confirmed or probable regression report, corrective fix or production incident |
| `regression` | Confirmed regression report |
| `fix` | Confirmed corrective fix |
| `incident` | Confirmed production incident |
| `ci-failure` | Confirmed failure in CI after landing, separate from defect and incident counts |
| `revert` | Confirmed rollback |
| `rework` | Confirmed corrective rework |

Possible links remain visible for review and do not enter positive counts. `medianDaysToDefect` measures time to the first confirmed regression report, fix or incident among mature landings with one. It can include reporting and repair delays.

In each baseline, recent or timeline interval, `total` and `counts` cover all mature landings and their outcomes. `flagged` and `flaggedCounts` cover the subset with at least one blocking signal. For example, divide `flaggedCounts.defect` by `flagged` when positive to get the documented defect rate among flagged landings in that interval.

Find `overall.comparisons.defect` and select the `blocked` metric to compare landings with any blocker against those without one. Each other metric has its own flagged and unflagged populations. A landing without that particular signal can still have other findings.

Use `outcomes.overall.weakening.defect` for three mutually exclusive groups. The same breakdown is available for every outcome and each attributed group. `weakening` requires a **blocking** test deletion, disabled or focused test, runtime skip, parameter-row removal, assertion removal, matcher widening or literal assertion. Mixed landings count here once. `otherBlocking` has a blocker but no blocking weakening. `noBlocking` has no blockers and may include informational findings. Each `vsNoBlocking` comparison starts with the same unflagged population and matches comparable work separately, so the matched controls may differ. Always check whether the test change and the later repair are related. A malformed test can itself cause apparent assertion losses.

1. **Check coverage.** `assessed` counts mature landings with a confirmed defect or a qualifying explicit negative assessment. When `complete` is false, rates measure documented events among all mature landings. Silence cannot establish that the others were defect-free. Precision and recall are available only for the defect comparison with complete assessments and defined denominators.
2. **Read the raw comparison.** Each rate is the positive count divided by the group's total. `delta` is flagged rate minus unflagged rate. `relativeRisk` divides the flagged rate by the unflagged rate. A ratio of 2 means the observed rate was twice as high among flagged landings. Undefined results are null. The approximate 95% log risk-ratio interval requires at least five positives and five other observations on each side. It assumes independent landings and does not correct for many comparisons or missing evidence.
3. **Compare similar work.** `adjusted` matches flagged and unflagged landings by assigned identity, attribution source, task, repository area, file types, path count and pre-merge validation status. Each shared group needs five observations on each side. Weights are proportional to the smaller group count. Each side needs at least 30 comparable landings and 70% coverage. Otherwise the adjusted estimates are null. Check how much work was excluded before interpreting differences.
4. **Inspect changes over time.** The overall population includes unassigned landings. `groups` contains separate summaries for assigned identities with mature work. The baseline, recent period and timeline use original landing times. The [sustained shift scan](factories.md#how-the-shift-scan-works) checks documented outcome rates independently of the comparison split, across versions, including unknown versions. A change in reporting or deployment practices can also cause a shift.

The shift scan requires an absolute change of at least five percentage points and a conservative uncertainty threshold. A rise from 0.2% to 0.8% would escape it. For rare outcomes, inspect the actual event counts and the fixed-period `adjustment.rates` estimates for comparable work before and after `--compare-from`. These are descriptive. No alert does not establish that the rate stayed constant.

Pin the audit revision, cohort bounds, follow-up period, detector, maps and outcome feed. Choose a primary outcome and signal before inspecting results. If the analysis guides rule changes, evaluate them on a separate later cohort with complete follow-up. An association does not establish that a signal caused a defect or that a publisher changed its internal process.

## Compare against change size

For each outcome, check whether a signal adds predictive information beyond the number of changed lines. With any outcome source, the audit measures additions plus deletions against each landing's first parent. It counts the whole diff, including tests, generated files and both sides of a rename. Any binary file with unknown line counts makes the landing unmeasured. It remains in the ordinary outcome comparisons.

Inspect `outcomes.overall.sizeBaseline` and the corresponding result for each group. `bands` shows counts by size (0–10, 11–50, 51–200, 201–1000 and 1001+ lines). `byValidation` shows the outcomes by [CI status](factories.md#bring-github-and-ci-data) across mature landings when at least one status is known. An unreported status joins `unknown`. A confirmed missing run stays separate.

- `outcomes.defect.signals.blocked.sizeAdjusted` inside that baseline compares flagged and unflagged landings within size bands. `validationAdjusted` uses landings with both measured size and known CI status. The report omits it when no measured landing has known validation. Both comparisons apply the overlap and sample thresholds described above to their respective populations. These estimates use the mature cohort and describe associations.
- For a forward prediction, set `--compare-from` to the first held-out date. By default the audit uses the midpoint. `training` counts earlier measured landings whose follow-up ended strictly before the split. `embargoed` counts earlier landings whose follow-up overlapped the split. `heldOut` counts measured landings from the split onward with complete follow-up.
- `outcomes.defect.sizeBrier` is the average squared error when predicting the held-out outcomes with the training rate in each band. Lower scores are better. A band with fewer than five training landings falls back to the overall training rate. The comparison needs at least 30 training and 30 held-out landings and at least five training observations of each outcome class.
- The signal's `brier` splits the training rates again by presence of that signal in bands with at least five flagged and five unflagged examples. Other predictions stay at the size estimate. `supported` counts held-out rows in those qualifying bands. Both scores use the same held-out rows. `lift` subtracts the signal score from the size score. A positive value improves prediction, zero leaves error unchanged and a negative value increases error. A null score or lift indicates insufficient data.

Check source completeness and the supported count before interpreting a gain. With incomplete labels the model predicts documented events. Small samples, selection of a signal after inspecting results and changes in reporting practices can all distort the comparison.


## Compare signals with change size

Use `--compare-from` to set the beginning of a later holdout. Choose the split and outcome before reading results. Leave more than one full follow-up horizon between the start of the cohort and the split. Otherwise there may be no eligible training data. The default split is the midpoint. The JSON field `outcomes.holdout` and the **All landings** view in HTML show repository-wide comparisons. Text shows the main blocker comparison for defects and CI failures. Use `--all` for each signal and endpoint.

A red build after merge is a `ci-failure`. Use `incident` only for an established production incident. A confirmed CI failure alone leaves the defect assessment unknown. Older feeds that used incident for CI require explicit reclassification. The audit cannot infer that distinction from source names.

Supply pre-merge validation separately in the outcome feed. The following synthetic example records a passing check before landing and a later broken build.

~~~json
{
  "through": "2026-08-01T00:00:00Z",
  "validation": [
    {"commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "status":"passed", "at":"2026-06-01T08:00:00Z"}
  ],
  "events": [
    {"commit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "kind":"ci-failure", "confidence":"confirmed", "at":"2026-06-01T12:00:00Z", "source":"build-17"}
  ]
}
~~~

Use one validation record per landing with `passed`, `failed`, `not-run` or `unknown`. Supply `at` when available. A validation timestamp later than the landing is invalid.

The audit matches these records to `--ci-records` by landing SHA. The CI value `missing` and the outcome value `not-run` both mean a reviewer confirmed that no check ran. Either counts as a known result. A known result from either source takes precedence over `unknown` or an absent record. Two different known results stop the audit with `conflicting-pre-merge-validation`. If neither source has a result, the landing remains `unknown`.

### Read the scores

1. **Time and coverage.** The training set contains mature landings whose full follow-up ended strictly before the split. Landings with overlapping follow-up are counted in `purged`. The test set starts at the split and requires the same full follow-up. Empty, partial and immature landings are excluded. Missing path counts are reported separately. The model uses only signals present at introduction.
2. **Two baselines.** `sizeOnly` uses changed path count in groups of 1, 2–5, 6–20 and 21 or more. `sizeAndValidation` also groups by pre-merge status. Each baseline predicts the training event rate for that group, using the overall training rate for unseen groups. In the validation model, landings with unknown status use this fallback and contribute no matching support. The report withholds validation scores and gains if either period has no known results.
3. **One signal at a time.** Split each training group by signal presence only where both sides have at least five observations. Use the baseline elsewhere. Compare predictions on the same later landings using mean squared probability error (Brier score). A positive `gain` means that adding the signal reduced error. A negative value means it increased error.
4. **Overlap.** A gain requires 30 training and 30 later landings, five later examples on each side and supported training groups covering at least 70% of each later side. Otherwise the result reports insufficient data or incomparable groups and a null gain. These are descriptive thresholds. They do not establish statistical significance.
5. **Sensitivity.** `pathOnlySensitivity` repeats the descriptive flagged versus unflagged comparison on all mature landings with path counts, matching by path group only. It reports overlap independently. It cannot replace the strict comparison or the later holdout.

The scores describe documented events. An incomplete outcome feed can make tracking gaps look predictive. Check assessment coverage before interpreting a result, and validate any detector changes against a new holdout.
