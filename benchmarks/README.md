# Defect prediction fixtures

Read the [saved results](results/README.md) for the 386 projects with eligible changes. The tables and paired comparisons can be inspected without cloning any of the study repositories.

These fixtures replay the [token study](../docs/token-defects.md) without an API key, network access or executing any code from the projects. Use a local bare mirror or a checkout with the pinned history, including the first parent of the earliest landing in each window. The benchmark reads committed objects only. Run the code from the Unslop checkout. Use Node 24 and a Git build that accepts `git --no-lazy-fetch --version`. The Git commands read local objects, so any partial clone must already contain the required history and blobs.

The [separate replay check](../docs/token-replays.md) has a read-only verifier and an optional, isolated execution step for selected examples. No example runs as part of the ranking benchmark.

```sh
npm ci
npm run build
node scripts/token-verify.mjs
npm run benchmark:priority -- repos.json
node --max-old-space-size=12288 dist/src/defect-model/cli.js benchmark --repos repos.json --study replication --repairs
node --max-old-space-size=12288 dist/src/defect-model/cli.js benchmark --repos repos.json --study replication2026
npm run report:tokens
```

The JSON file maps the exact project names from the fixtures to local Git directories. Paths are absolute or relative to the working directory. Generate a starting map for a mirror directory structured as `mirrors/owner/name.git` with the following command.

```sh
node --input-type=module -e "import fs from 'node:fs';const map={};for(const suffix of ['','-reserve','-independent','-validation','-confirmation','-panel','-replication','-overflow','-triples','-priority','-external','-field','-renew'])for(const p of JSON.parse(fs.readFileSync('benchmarks/defects'+suffix+'.json')))map[p.repo]='mirrors/'+p.repo+'.git';fs.writeFileSync('repos.json',JSON.stringify(map,null,2),{flag:'wx'})"
```

The offline report includes every available `external`, `priority`, `triples`, `overflow`, `replication`, `panel` or `confirmation` result in the output directory, including the corresponding 2026 tests. Use `npm run report:tokens -- PATH` if the benchmark used `--out PATH`. Open `index.html` in that directory to compare queues or inspect the public links behind the labels.

The earlier `panel` command also writes `panel-model.json`. The bundled `token-model.json` is this fitted model with training-only repository effects removed. The exact commits in `head` must be available locally. The first run can take hours and use several GB for untrained measurements. Very large changes in Microsoft TypeScript needed more than 5.5 GB of heap here. A cold scan with the larger heap above is recommended. The warm study can use a smaller heap. Keep the cache private. Feature caches are versioned by cohort digest, detector ruleset, extraction code, byte order and package lock. Every replay checks Git history, the order and checksum of cached measurements, and reapplies labels from the fixtures. Use a new `--cache DIR` for an independent extraction. The CLI writes to `reports/token-defects` unless given `--out DIR`.

| Study | Fit data | Evaluation |
|---|---|---|
| `development` | Other original projects | One of nine projects held out at a time, also scored on extra reserve PRs from the same held-out project |
| `chronological` | Mature original rows | Seven weekly windows beginning October 1, 2026 |
| `openclaw`, `ocWeeks` | Original nine, restricted to mature training rows for weekly runs | OpenClaw, full or by week |
| `openclaw2` | Original and reserve | Same OpenClaw cohort with a second feature set |
| `independent`, `independent2` | Original, then original plus reserve | Six projects absent from development |
| `validation` | Nine projects, reserve and six earlier holdouts | Twelve further projects |
| `validation2026` | Same sources with 30 days complete before January 1, 2026 | Only 2026 changes in the twelve projects |
| `confirmation` | Previous 27 projects plus reserve | Twenty more projects held out together |
| `confirmation2026` | Same sources with mature pre-2026 outcomes | Only 2026 changes in the twenty projects |
| `panel` | Same training projects as confirmation | 26 additional projects, including a frozen comparison against a matched model without tokens |
| `panel2026` | Same sources with mature pre-2026 outcomes | Only 2026 changes in the 26 additional projects |
| `replication` | Same training projects for the fitted comparisons. The new intent tokenizer requires no fit | 39 further projects. The [analysis plan](intent-protocol.md) compares the intent tokenizer and a matched character control |
| `replication2026` | Same sources with mature pre-2026 outcomes for fitted comparisons | Only 2026 changes in the 39 projects |
| `overflow` and `overflow2026` | As for the intent study | 48,423 additional PRs in 17 projects outside the original cap |
| `triples` and `triples2026` | As for the intent study | 46,470 PRs across 38 new projects |
| `priority` and `priority2026` | Earlier confirmation, panel and replication projects, with mature outcomes only in the dated fit | 69,331 PRs in 45 further projects |
| `external` and `external2026` | Same frozen fits, with a secondary test of recurring patterns | 149,807 PRs in another 99 projects |

`all` runs the original series through replication. Supply only the directories required by the selected studies. The twelve-project validation needs 27 directories, excluding OpenClaw. Confirmation needs 47, also excluding OpenClaw. Panel needs 53 directories, omitting both OpenClaw and the 20 confirmation projects. Replication needs 66 directories, including the 27 development projects. The original series uses 113 projects. The reserve reuses three repositories. Add `--repairs` to `independent2`, `validation`, `confirmation`, `panel`, `replication` or `all` for the separate, slower first-parent line tracing analysis.

## Additional studies

The [patch tokenizer protocol](priority-protocol.md) specifies the primary comparison. The [initial lock](priority-lock.json) records the proposed sample and weights. The [outcome lock](priority-outcomes.json) records sampling exclusions and the evidence. Ranking a local change uses the small `priority-model.json` directly. The `priority-fits.json` file contains the controls and pre-2026 fits used only by the benchmark.

For a standalone patch study, supply the 85 training projects and 45 held-out projects. The benchmark uses the locked weights. It checks training membership and repeated patches using a manifest from the training data. On a fresh run it rebuilds this manifest from Git. To refit, run the optional fitting command. It writes both weight files to `reports/token-defects/weights` by default. To evaluate the refit, pass that directory as the last argument. Keep separate output directories for alternative fits.

~~~sh
npm run fit:tokens -- repos.json
npm run benchmark:priority -- repos.json reports/refit .work/token-cache reports/token-defects/weights
npm run report:tokens -- reports/refit
~~~

The [100-project replication](external-protocol.md) keeps the same fit and evaluates a fixed 10% review budget. Its [frame](external-frame.json) fixes the project roster and analysis. The [sample lock](external-lock.json) fixes the eligible changes. The [outcome lock](external-outcomes.json) links the review ledger and the pinned Git follow-ups. The two tests ask different primary questions. Keep each test's decision separate from the descriptive pooled results.

To reproduce the newer study by itself, supply the 85 training projects and the projects in `defects-external.json`. Run these commands after the build. The first command writes full and dated scores, summary statistics and the BPE controls together. The line trace can take substantially longer than scoring a warm cache. The reasons script rereads the Git objects behind reported cases, verifies the patch scores and adds the contribution breakdown to the evidence browser.

~~~sh
npm run benchmark:external -- repos.json
node scripts/token-trace.mjs repos.json external
node scripts/token-reasons.mjs repos.json external
node scripts/token-evidence.mjs reports/token-defects external
node scripts/token-matched.mjs reports/token-defects external
node --max-old-space-size=5800 scripts/token-history.mjs repos.json external
node scripts/token-batches.mjs reports/token-defects external
node scripts/token-projects.mjs reports/token-defects external
npm run report:tokens
~~~

Use `priority` in place of `external` for the first patch study. Also run `node scripts/token-bpe.mjs` immediately after `npm run benchmark:priority -- repos.json` to add the BPE comparison to the first study. This command reads the same cache as that benchmark.

To check run time, use `node scripts/token-speed.mjs repos.json priority` or `node scripts/token-speed.mjs repos.json external` after the corresponding score files exist. The command selects up to 32 eligible changes per project in ascending SHA order. It reads each batch from Git twice for both methods, reverses the order of the methods on the second pass and checks every score against the benchmark. It excludes initial selection, training, model loading and report generation. The timings include Git calls and use the local file system cache. They measure analysis time on one machine. They say nothing about the time people spend reviewing code.

For a complete replay, first run the original studies with `--study all`. Then run the additional comparisons below. The verification command with a directory argument checks the disjoint partition across every study and the dated subsets. This requires the original scores too. Each of the additional benchmarks writes both full and dated scores. The pooled analysis keeps separate review lists from the three intent tests. The exploratory transfer check applies the same intent score to the earlier confirmation and panel projects.

~~~sh
npm run workload:tokens -- repos.json
npm run benchmark:patterns -- repos.json
npm run benchmark:priority -- repos.json
node scripts/token-bpe.mjs
npm run benchmark:external -- repos.json
node scripts/token-trace.mjs repos.json priority
node scripts/token-trace.mjs repos.json external
node scripts/token-reasons.mjs repos.json priority
node scripts/token-reasons.mjs repos.json external
node --max-old-space-size=5800 scripts/token-history.mjs repos.json priority
node --max-old-space-size=5800 scripts/token-history.mjs repos.json external
node --max-old-space-size=5800 scripts/token-edits.mjs repos.json priority
node --max-old-space-size=5800 scripts/token-edits.mjs repos.json external
node scripts/token-limits.mjs reports/token-defects priority
node scripts/token-limits.mjs reports/token-defects external
node scripts/token-decision.mjs reports/token-defects priority
node scripts/token-decision.mjs reports/token-defects external
node scripts/token-weeks.mjs reports/token-defects priority
node scripts/token-weeks.mjs reports/token-defects external
node scripts/token-matched.mjs reports/token-defects priority
node scripts/token-matched.mjs reports/token-defects external
node scripts/token-evidence.mjs reports/token-defects priority
node scripts/token-repair-tests.mjs repos.json external
node scripts/token-evidence.mjs reports/token-defects external
node scripts/token-paths.mjs repos.json priority
node scripts/token-paths.mjs repos.json external
node scripts/token-batches.mjs reports/token-defects priority
node scripts/token-batches.mjs reports/token-defects external
node scripts/token-projects.mjs reports/token-defects priority
node scripts/token-projects.mjs reports/token-defects external
node scripts/token-projects.mjs
node scripts/token-pool.mjs
node scripts/token-transfer.mjs repos.json
node scripts/token-verify.mjs reports/token-defects
npm run report:tokens
~~~

One project in each patch sampling frame had no eligible PRs. Their tips remain in the locks. The studies through `priority` cover 196 distinct evaluation repositories. Including `external` brings the total to 521,163 distinct changes across 295 repositories. The two patch tests cover 219,138 changes in 144 projects. Running the project summary after both history runs adds the history scores to the project CSVs. All commands run on CPU. The patch study caches unlabelled observations including split terms and checks their digest and commit order. Store this cache locally. Only aggregate contributions and counts are needed to use the fitted score.

### Fixed edit rule

The [edit protocol](field-protocol.md) specifies the score, matched controls, review policy and decision steps. The [sampling plan](field-sampling.md), [project list](field-frame.json) and [analysis lock](field-analysis.json) are separate records. The earlier samples `priority` and `external` contributed to development. Use them for replay and debugging, never as independent evidence for this rule.

To recompute the edit scores on one of those samples, first generate its patch, history and trace files as above. For `priority`, also run the BPE control. Then run the commands below, replacing `external` with `priority` for the other sample. The scripts generate both the original and later-year results.

~~~sh
node --max-old-space-size=5800 scripts/token-edits.mjs repos.json external
node scripts/token-limits.mjs reports/token-defects external
node scripts/token-decision.mjs reports/token-defects external
node scripts/token-weeks.mjs reports/token-defects external
node scripts/token-matched.mjs reports/token-defects external
node scripts/token-evidence.mjs reports/token-defects external
node scripts/token-paths.mjs repos.json external
node scripts/token-batches.mjs reports/token-defects external
node scripts/token-projects.mjs reports/token-defects external
npm run report:tokens
~~~

The extraction command reads each Git change, compares the recomputed history scores with the frozen study and checks that the static patch score and line count are unchanged. The optional fourth argument after the repository map, study and output directory is `extract` or `report` to split extraction from evaluation. The verification command with a report directory also checks every recomputed line count, patch score and edit count, both sets of history inputs, chronological depth, dated overlap and commit disjointness.

- `*-edits.json.gz` stores each SHA, patch score, line cost, six scores in the order exported by [token-edits.mjs](../scripts/token-edits.mjs), and the counts of action hunks, new name parts and test terms. All six rules and all three counts must be identical in the overlapping slice. The fitted patch and history scores use different training cutoffs.
- `*-edits-summary.json` covers slots, source, complete inputs, history, weekly groups, product outcomes and mixed cost. `tokenStatic` there means the original patch score. The budgets file uses `tokenRisk` for that same score.
- `*-limits.json` holds the PR and line budgets. Use `report.balanced` for the primary comparison. `report.slots` has no line limit. The numeric keys skip changes that exceed a line budget, which can leave slots unused. The named detector keys take the exact flagged set and allow the competing rankings the same number of PRs per project.
- `*-balanced.csv` has one row per method and project under both limits. `*-decision.json` checks and summarizes the ordered comparisons. The `selectedEditsSha256` digest covers the selected commit IDs from the public allocator. Concatenate the full IDs in project order and ascending order within each project, with no separators. The decision steps apply only to the full `field` sample. Intervals computed on earlier projects describe variation after selection. The random expectation in this file assumes a uniform draw at the observed number of review slots. It ignores line costs.
- `*-projects.csv` is a separate 10% review comparison without a line limit. The full and dated results overlap. Never sum their denominators.

The [path check](../scripts/token-paths.mjs) reads the original changed paths from Git. It excludes PRs with a file treated as test code solely because of an `integration` or `unit` marker. It then repeats the analysis excluding all PRs with a test-like path beyond the narrower Unslop convention. A third comparison drops every PR with a test-like path. These checks keep the original history and rerank the remaining PRs, recomputing both caps within each project. The term counts describe added text. A path can be ambiguous even if the file was deleted or contributed no words. The results do not count verified path mistakes.

The `fixedQueue` results instead preserve all PRs and both limits. `noAmbiguousCredit` and `noBroadCredit` remove the entire test vocabulary contribution from flagged PRs. The distinct count spans all files. `noTestCredit` removes that term everywhere. `useTestLines` substitutes added lines and `rawNoTests` also replaces actions and names with counts. `withoutEditUnits` omits the three edit counts while `contextAlone` further drops code repetition. None of these variants reclassifies the files or runs a new fit.

In the same output, `sequences` compares BPE frequencies and counts while keeping the same context terms as the edit rule. Add 1.25 × log(1 + x) to `withoutEditUnits`. For `bpeWindows`, x is the sum of square roots of 2–4 token window counts, divided by three and then by 20. For `bpeTokens` use token count divided by 20. For `bpeLength` use characters divided by 100. The coefficient sums the three original edit weights. All three measures share the existing addition pass and its input cap. These comparisons and the path checks are descriptive.

Run the reference sensitivity script after the limits script to include `balanced` alongside the original slot-only comparisons. The diagnostic checks the line cost, PR count and number of initial hits before rescoring the selected PRs under alternative definitions of a case.

For the optional test check, run `token-repair-tests.mjs` after the trace and before `token-evidence.mjs`. Start with named repairs that replaced an added substantive source line. Inspect all changed JS/TS test files under the standard Unslop path definition in that repair and its first parent. Count calls recognized by Unslop’s assertion parser on each side. Exclude a repair from the increase count if any test file is skipped, exceeds 1,048,576 UTF-16 code units or has a syntax error. The `addedAssertions` comparison requires a positive net change in that count in at least one such repair. The output in `*-test-repairs.json` keeps commit IDs, counts and missing values. This diagnostic cannot tell us whether the extra assertions covered the specific bug or failed against the earlier change.

### Test on the separate field roster

Use the 85 training repositories for reproducing the old control models' overlap checks and the projects in `defects-field.json` for the evaluation. No training samples are needed to use the fixed rule outside the benchmark. The [sample lock](field-lock.json) and [outcome lock](field-outcomes.json) are separate from the earlier roster and analysis locks. The [references](field-references.json) retain counts before screening. The [name mapping](field-aliases.json) covers accepted citations that used earlier URLs. The [merge mapping](field-merges.json) identifies the SHA for each merged follow-up used in the line check.

~~~sh
npm run benchmark:field -- repos.json
node --max-old-space-size=5800 scripts/token-edits.mjs repos.json field
node --max-old-space-size=5800 scripts/token-trace.mjs repos.json field
node --max-old-space-size=5800 scripts/token-limits.mjs reports/token-defects field
node scripts/token-decision.mjs reports/token-defects field
node scripts/token-reasons.mjs repos.json field
node scripts/token-projects.mjs reports/token-defects field
node scripts/token-batches.mjs reports/token-defects field
node scripts/token-weeks.mjs reports/token-defects field
node scripts/token-matched.mjs reports/token-defects field
node scripts/token-repair-tests.mjs repos.json field
node scripts/token-evidence.mjs reports/token-defects field
node scripts/token-paths.mjs repos.json field
node scripts/token-alerts.mjs reports/token-defects field
npm run report:tokens
~~~

The first command builds the original scores and frequency controls. The additional alert report uses the actual flagged PRs and their changed-line totals as separate budgets in each project. Its balanced section keeps the main two 10% caps and adds paired comparisons for the raw BPE score. It reads the limits report and checks that the original selected counts agree. The second recomputes both history and edit scores from Git in a single pass. Run the complete verification with `node --max-old-space-size=6500 scripts/token-verify.mjs reports/token-defects` after running all cohorts in the same output directory. The version without a directory checks only the study records. The speed test is optional. Run `node scripts/token-speed.mjs repos.json field reports/token-defects edits` to compare the fixed rule and Unslop from Git on each project's first 32 eligible changes, keeping the true order and reversing which method goes first on the second pass.

### Change tokenizer on a separate roster

The [results](../docs/token-changes.md) cover 278,844 eligible PRs in 386 of the 388 selected projects. In 28,055 reviews the change tokenizer reached 1,976 of 10,075 PRs linked to public failure reports. It beat findings alone, but the interval for improvement over findings plus volume included zero. The first decision step failed.

The [388-project evaluation](renew-protocol.md) tests the complete rule against findings, findings plus volume and simpler counts. It also measures the value of BPE windows separately. The [sampling plan](renew-sampling.md) names the two sources of projects. The fixed rule in `npm run rank:changes` needs no training or outcome fixtures.

Use results for all three previous samples (`priority`, `external`, `field`), including each full-sample `*-history.json.gz` and `*-edits.json.gz`. Keep the earlier 85 training mirrors available. The window experiment starts with these 85 projects, scores each subsequent sample before incorporating its outcomes and produces `sequence-weights.json` after the last sample. The frozen analysis records the SHA-256 of that final file. The seed step can take a long time even with cached token counts because it reads the original sequence of changes from Git.

~~~sh
node --max-old-space-size=5800 scripts/token-regions.mjs repos.json
node --max-old-space-size=5800 scripts/token-windows.mjs repos.json
node --max-old-space-size=5800 scripts/token-weight-study.mjs
~~~

The first and last commands describe development results. To continue after the seed stage, run `node --max-old-space-size=5800 scripts/token-windows.mjs repos.json reports/token-defects .work/token-cache train`. Keep caches local. They contain information derived from project source and messages.

Use the following commands with the new fixtures, the same mirrors and the final weight table. The scorer checks the analysis, sample, frame and outcome digests before it starts. The `renew-ranks` subdirectory contains one compressed file per project. Repeating the scoring command verifies existing files. To run one project, append `reports/token-defects .work/token-cache owner/name` after the mirror map.

~~~sh
npm run benchmark:renew -- repos.json
npm run report:renew
npm run view:renew
node --max-old-space-size=7000 scripts/token-augment.mjs
node --max-old-space-size=4500 scripts/token-renew-trace.mjs repos.json renew
node --max-old-space-size=4500 scripts/token-repair-tests.mjs repos.json renew
node --max-old-space-size=4500 scripts/token-repair-tests.mjs repos.json renew reports/token-defects title
node --max-old-space-size=7000 scripts/token-corroborate.mjs
node --max-old-space-size=4500 scripts/token-change-speed.mjs repos.json
~~~

- `changes.html` opens offline after `npm run view:renew`. The builder verifies review costs, counts, selected ID digests and per-comparison gains and losses. Run `npm run pack:changes` alongside it for the local diff example.
- `renew-primary.json` gives the fixed decision, paired contrasts and the underlying per-project counts. For each method the selected-ID digest concatenates full lowercase commit IDs in project and landing order. The ranking has no access to the outcome, later report text or merge delay.
- `renew-flags.json` uses the actual flagged PRs as a comparator and matches both PR count and changed-line allowance inside each project. `renew-checks.json` varies the caps and eligible changes. `renew-arrivals.json` measures immediate decisions. `renew-matched.json` compares cases with similarly sized changes. Append a report directory and any one of `primary`, `flags`, `checks`, `arrivals` or `matched` to `npm run report:renew --` for a single comparison.
- `renew-augment.json` averages percentile ranks with the earlier rankings and compares each combination to the unchanged and rescaled rankings. The two controls matter because a nonlinear score transformation can affect how the allocator trades off score against line count.
- `renew-corroboration.json` reuses the original selections under different outcome definitions. It distinguishes any subsequent replacement from ones named in a public report or suggested by a repair title. The two test passes count net increases in recognized assertions for each type of repair. Neither pass runs the target project's code.
- `renew-speed.json` measures up to 32 changes per project, including small and partial scans. Machine load, checkout layout, Git and runtime versions can affect timings.

The [inspection protocol](renew-inspection.md) is a separate check of whether a new defect is evident from the source and tests. After generating the trace and both assertion files, `node scripts/token-inspect.mjs draw reports/token-defects repos.json` recreates the list without using the rankings. The original review happened before scoring. `node --max-old-space-size=5500 scripts/token-inspect.mjs report` checks the inspection ledger against that draw and the review lists against the primary selection digests. It reports the coverage of the inspected pairs only.

For an additional check, run `node --max-old-space-size=6500 scripts/token-verify.mjs reports/token-defects renew` after replaying all studies. This verifies that landing IDs are disjoint across studies, the chosen PRs have the right public references and the timestamps and mention flags line up with the rankings. The command without arguments checks the frozen records and source digests without needing Git mirrors.

The [results and usage guide](../docs/token-changes.md) includes a separate check of the original review lists after excluding the project with unusually frequent cross-references and after requiring at least a day before the first accepted report. The extra time starts from the latest Git or public merge time seen so far, including the original change. To reproduce those two descriptive checks, run this as a Node 24 module from the checkout root after the commands above.

~~~js
import { readFileSync } from "node:fs"
import { availability } from "./scripts/token-arrivals.mjs"
import { fixedLists } from "./scripts/token-corroborate.mjs"
import { fromDisk } from "./scripts/token-renew-report.mjs"

const dir = "reports/token-defects"
const { groups, times } = fromDisk(dir)
const main = JSON.parse(readFileSync(dir + "/renew-primary.json"))
const { adjusted, timing } = availability(groups, times, "renew")
const accepted = new Set(times.keys())
const outside = new Set()
const delayed = new Set()
for (const rows of adjusted) {
  for (const r of rows) {
    if (r.positive && times.get(r.commit) - r.time >= 86400000) delayed.add(r.commit)
    if (r.repo !== "Ark0N/Codeman" && accepted.has(r.commit)) outside.add(r.commit)
  }
}
const counts = fixedLists(groups, { accepted, delayed, outside }, main)
console.log(JSON.stringify({ timing, ...counts }))
~~~

For the recorded run we split the projects across workers and reused unlabelled features from the Git passes. Before scoring, the replay checked the landing IDs and order of the detector results, tokenizer observations, region counts and activity counts. It used the frozen scorer and joined labels after scoring each project. The commands above recompute the inputs directly from the pinned repositories and need no intermediate feature files. Timing was measured on a subset to check the cached scores against direct Git extraction. To locate the timing subset, keep the project at each zero-based index divisible by eight in `checkLocks()`, in order, and pass the original index to `measure` in [the timing script](../scripts/token-change-speed.mjs). The full script times all projects. The ranking evaluation includes all eligible projects either way.

### Did the learned windows just recognize earlier patches?

The primary sensitivity check for duplicate patches uses the 85 projects for the original Unslop calibration. The BPE table learns from 441. Run `node --max-old-space-size=6600 scripts/token-overlap.mjs repos.json` after scoring for a separate diagnostic on that larger training pool. This step can reuse the unlabelled cache. It writes aggregate counts and paired comparisons to `renew-overlap.json`.

Mark a PR as a repeat if its nonempty fingerprint of JS/TS changed text or its mixed-language fingerprint matches an earlier PR. Also mark an exact match of a nonempty set of recognized BPE window IDs. Ignore order and multiplicity for this last comparison. Thus even some different TF-IDF vectors count as repeats. Empty sets never match. Rebuild the 10% queues first after excluding all three types of matches and then on the remaining PRs with at least one recognized BPE window, no truncation of the two-sided BPE input and a complete detector result. Keep the original historical context. Report these checks separately from the decision. Different inputs can still be similar.

### References without a confirmed failure

The matching script also reads `<sample>-references.json` for the full priority, external and field samples after edit extraction. Each repository has a SHA-256 digest over its full commit IDs concatenated in selected first-parent order, followed by a string with one digit per PR. The digits describe the original candidate search before screening.

- `0` indicates no candidate link.
- `1` indicates that every candidate record referencing this PR also referenced another eligible PR in the same project.
- `2` indicates at least one candidate record referencing this PR alone among the eligible PRs. It may still mention unrelated projects, excluded PRs or issues.

The search includes number and commit-prefix matches, so it can pick up incidental text, changelogs and references to another repository. For these flags a record is one evidence path. The screen for genuine failure reports is separate. No raw discussion text is in the fixture.

The `references` section of `*-matched.json` keeps the original case labels for the subset with either type of reference (`mentioned`) and with at least one single-target reference (`single`). In `mentionOnly`, exclude cases and test whether any reference is predictable among the remaining changes. A reference is an outcome or a condition for this retrospective diagnostic. It is never supplied to a scoring method. The checks cannot establish that changes without reports were correct.

### Review after a week closes

A separate diagnostic asks what a reviewer could have reached in a smaller queue under the same two 10% limits. Run `node scripts/token-weeks.mjs reports/token-defects external` after extracting the edit scores. Repeat with `priority` or `field` for the corresponding project group. This is descriptive and cannot change any study decision.

Each queue contains one project's landings in a seven-day UTC interval starting Thursday at 00:00, matching the other weekly groups. Traverse first-parent order and take the running maximum of the Git commit times so a backdated child cannot arrive earlier than its parent. At the first instant of the next week, apply the PR and line limits to the just-completed queue. Keep all changes. If no whole change fits, that queue yields no reviews. Never move unused capacity to a different project or week. Keep the original history across weeks.

Use the earliest accepted reference for each PR. Count a discovery only when that first reference is **later than the close**. PRs with earlier reports consume slots when selected and are recorded separately as `known`. Compare recall over the remaining cases and bootstrap whole projects. `*-weeks.json` includes empty queues, unused slots, actual lines, cases already public, and the number of timestamp adjustments. The 30-day window still starts at the landing. The decision can occur up to seven days later. This simulation measures retrospective prioritization after merge. It cannot measure whether review would have avoided the failure.

### Repeated token sequences

The [history experiment](history-protocol.md) compares the frozen patch score with a tokenizer that uses preceding changes. Run it after the matching patch study. Each command reads the pinned Git objects again. For the evaluation phases the history script verifies the original score, SHA, line count and outcome of every PR against the earlier results. They need only the corresponding evaluation mirrors and the saved scores. History uses the same fixed training projects. To independently rebuild its eight models, run the optional first command with all 85 training mirrors.

~~~sh
node --max-old-space-size=5800 scripts/token-history.mjs repos.json fit reports/history-weights
node --max-old-space-size=5800 scripts/token-history.mjs repos.json priority
node --max-old-space-size=5800 scripts/token-history.mjs repos.json external
npm run report:tokens
~~~

The default evaluation uses [frozen weights](history-fits.json). To replay a refit, supply the report directory and then the new weights directory after the study name. Keep the original patch scores in that report directory. In each `*-history.json.gz` file, rows follow the same order as the base predictions. Each contains the commit SHA, history size, a separate limit flag for the history pass, and scores for the full history model, context only, the patch model with message and path history, and that same model with current code-pattern counts. The summary calls the original static ranking `tokenStatic` and the history ranking `tokenPast`.

### One review per ten landings

The [batch simulation](../scripts/token-batches.mjs) is a separate, descriptive replay of each saved queue. Take non-overlapping groups of ten eligible changes per project in first-parent order. Rerank only those ten, with the original SHA tie-break and one review per group. Keep earlier context for the history methods. Omit each project's unfinished last group and report its size in the aggregate `incomplete` count.

Use the latest recorded landing time in each batch as its close. A PR can earn a hit only when its earliest accepted report appeared strictly later, within the original 30 days of that PR's landing. A PR with an earlier report still competes for the review and counts toward the budget. The output records these cases as `late`, meaning the queue closed too late to earn credit for them. The `week` sensitivity analysis drops complete groups spanning over seven days without regrouping. The separate 2026 replay forms new batches in the dated subset. The intervals resample projects and the denominators include all qualifying cases, even when several were in one queue. This replay cannot show whether the reviewer would have prevented the failure.

## What a row means

One landing is a first-parent Git change, regardless of how many files, reports or findings it contains. All outcome times must be strictly later than the landing and within 30 days inclusive. Unlinked rows can include unreported or undiscovered defects.

* `defects.json` derives from existing public Unslop studies. It includes 2,387 original, matched or publisher-selected landings across nine projects, and 12,356 separate OpenClaw landings. It uses previously confirmed defect links and omits bare rollbacks. The latter cohort has no product split. Earlier study selection enriched some groups for particular detector findings. No claim of random sampling applies.
* `defects-reserve.json` supplies another 1,164 disjoint rows from Kody, TanStack Query and Vitest. See `defects-review.csv`. These rows entered development after the first test.
* `defects-independent.json`, `defects-validation.json`, `defects-confirmation.json`, `defects-panel.json` and `defects-replication.json` come from five separate sets of public projects. The corresponding `-review.csv` files give original PR numbers, SHA, follow-up paths, dates and reasons. Construct a link as `https://github.com/<repository>/<evidence>`. The logs cover accepted evidence and selected ambiguous candidates, excluding administrative references and unrelated mentions. An uncertain entry does not count as evidence. One change may have several links.
* Each fixture pins the Git tip and time range. Selection strings are comma-separated indices and inclusive ranges in the chronological first-parent window, starting at zero. The digest covers the UTF-8 JSON serialization of the selected arrays `[sha, firstParent, committedAt, cohort]` in that order. Each outcome stores the original window index, class, time and repository-relative evidence path. An index must be selected and all landings must have mature follow-up by `through`.

* `defect-fixes.json` pins the exact merge SHA of cited repair PRs. Commit citations already contain their own SHA. Issues have no repair SHA. This mapping is read only for tracing after PR predictions have been made.

## Assembling the five new repository cohorts

For each public default branch, the study read Git history and paginated merged pull requests and issues by creation time. PR collection reached back through January 2024 to include long-lived work. Issue collection reached January 2025. It considered merges from January 1, 2025 through November 15, 2026 UTC and observed follow-ups through December 18, 2026. The data are a snapshot. A PR created earlier or merged to another branch can be missed.

| Filter | Six projects | Twelve projects | Twenty projects | 26 projects | 39 projects |
|---|---:|---:|---:|---:| ---: |
| Merged PRs in interval | 16,430 | 20,392 | 39,457 | 105,114 | 69,553 |
| Unambiguous merge SHA with a first parent in the Git window | 16,350 | 19,691 | 35,592 | 104,442 | 68,298 |
| After project cap | 16,350 | 19,691 | 25,108 | 80,622 | 53,368 |
| Rejected binary / empty / non-regular / invalid manifest | 136 / 18 / 10 / 1 | 91 / 88 / 10 / 3 | 449 / 27 / 113 / 2 | 1,193 / 89 / 48 / 5 | 1,412 / 80 / 59 / 0 |
| Rejected oversized | 0 | 0 | 0 | 78 | 2 |
| Eligible | 16,185 | 19,499 | 24,517 | 79,209 | 51,815 |
| Candidate PR, issue and commit references | 7,004 | 5,038 | 6,972 | 28,139 | 17,040 |
| Retained annotations | 780 | 641 | 1,244 | 3,010 | 2,125 |
| Accepted links | 622 | 508 | 949 | 2,059 | 1,806 |
| Linked landings | 615 | 442 | 822 | 1,798 | 1,567 |
| Linked product defects | 440 | 354 | 522 | 1,272 | 1,121 |

The twenty-project study considered 21 repositories. Storybook had no exact first-parent match for the 2,636 merged PRs in the window. It contributes to the initial count only. The twenty-project study, the 26-project [context study](token-protocol.md) and the 39-project [intent study](intent-protocol.md) took the first 4,500 unique matching commits per project by lexicographic SHA before file filtering. Earlier panels had no cap. Canonical names at collection include `prisma/orm`, `h3js/h3` and `calcom/cal.diy`. For google-gemini/gemini-cli pull 970, the API returned a null merge reference. The first-parent SHA was recovered from the exact title with PR number, timestamp, and reverted SHA in the commit message.

Candidate discovery used explicit PR numbers and unambiguous commit prefixes of at least seven characters in first-parent commit messages, merged PR titles and bodies, and issue titles and bodies. Merged PRs used merge time, issues used creation time, and other commits used committer time. Late-edited issues were omitted. A PR edited outside follow-up needed corroboration in the Git message. The study did not collect all discussion, closed unmerged PRs, implicit fixes or private issue reports.

One AI reviewer screened candidate references without the evaluation scores. Positive cases require evidence of a regression, breakage, or an omitted case in the newly implemented behavior. This includes credible user reports, which were not all reproduced locally. Product includes runtime, public API, packaging, typing and performance problems. Other includes development tooling, tests, build infrastructure, CI and documentation-site failures. A build failure affecting a consumable binary or public package can count as product. Changelogs, unrelated fixes, links just showing a tested revision, unsupported guesses and unexplained reverts do not establish a defect. Judgment and inconsistent reporting remain sources of error.

### Study integrity

The [intent lock](intent-lock.json) records SHA-256 digests of the token study code, analysis plan and dependency lock together with the 39 project tips before outcome review. The [outcome lock](intent-outcomes.json) records the completed annotations and repair map before ranking. These local records have no trusted third-party timestamp. The optional verification command checks the original versions and counts. Future changes to the analysis or dependencies can legitimately cause a mismatch. See the [study notes](../docs/token-defects.md) for the distinction between preselected comparisons and exploratory ones.

## Reading the output

Each `*.json.gz` contains folds with training counts, modeling details and a row per evaluated SHA, including scores and outcome indicators. The `development` file also contains the reserve rows. Summaries provide actual counts and effort for every budget, descriptive ranking metrics, paired differences, per-project results and sensitivities. Read the budget named after a raw flag to compare the flag with other methods at exactly the same number of reviews. A binary flag at a different arbitrary percentage mostly measures tie breaking.

Line-tracing output lists the exposed landing SHAs and every qualifying later edit. The summary scores the same fixed lists with a separate endpoint and repeats it on changes that contributed trackable JS/TS lines. Each distinct landing counts once even when many lines are changed. File moves, cleanup commits, bundled fixes and generic titles limit what this proxy can establish.

The separate `*-locations` outputs use exact follow-up commits from accepted references. They include line and PR counts and the number of reviewed PRs where a selected line was removed or replaced in the cited repair. No raw source lines are exported. See the [analysis and eligibility rules](../docs/token-defects.md) for limitations on the denominator.
