# A change tokenizer for code review

The tokenizer reads both sides of a Git change and reports what happened to the code. Its fixed rule uses those counts, message and path tokens and up to 128 earlier changes to put a project's review queue in order. It works without training, a model file, a remote API or local defect labels.

The [earlier edit rule](token-defects.md#independent-test-on-212-repositories) missed its first comparison on 212 repositories. That result stands. We used those projects for development and tested the new rule on a [separate roster](../benchmarks/renew-protocol.md). Unslop’s existing findings and merge checks are unchanged.

## Did token patterns improve defect prediction?

**BPE patterns improved on counting tokens. The full change tokenizer beat a ranking based on Unslop findings alone. Its advantage over findings plus change size and file mix remains uncertain.** Keep the tokenizer available to order a review backlog. The results give no reason to change which PRs Unslop blocks.

On 278,844 eligible PRs in 386 previously unused repositories, 10,075 PRs had a public report attributing a failure to them within 30 days. The change tokenizer reached **1,976** in 28,055 reviews. That is 325 more than findings alone and **72 more** than findings plus volume and file mix. Switching from the stronger ranking to the tokenizer gained 749 linked PRs and lost 677. This amounts to 2.6 extra linked cases per 1,000 reviews, with substantial disagreement about which changes to open.

The [decision rule](../benchmarks/renew-protocol.md) required a positive lower bound against both Unslop rankings. The recall improvement over findings alone was 3.23 percentage points (95% interval +2.14 to +4.32). Against the stronger ranking it was **+0.71 points (−0.03 to +1.44)**. The first step failed because the second interval includes zero. Across the 355 projects with linked cases, the tokenizer reached more cases in 117, fewer in 94 and the same number in 144. Omitting one project at a time left the gain between +0.61 and +0.80 points. The interval accounts for variation across many projects at once.

### How much did the same review budget cover?

For each project we allowed 10% of its PRs rounded up and 10% of its added plus deleted lines rounded down. Selection used the same [allocation rule](../src/defect-model/budget.ts) for every method. It can pass over a costly PR to fill the available slots. All rankings filled 28,055 slots and stayed within the combined allowance of 24,758,773 lines and every project's individual allowance. Workload here means PRs and lines. We did not measure minutes spent by reviewers.

| Ranking | Linked PRs reached | Recall | Share of reviewed PRs linked | Product cases reached | Lines reviewed |
|---|---:|---:|---:|---:|---:|
| **Change tokenizer** | 1,976 | 19.61% | 7.04% | 1,513 | 23,300,069 |
| Unslop findings | 1,651 | 16.39% | 5.88% | 1,256 | 23,673,932 |
| Findings plus volume and file mix | 1,904 | 18.90% | 6.79% | 1,445 | 23,615,696 |
| Previous edit rule | 1,989 | 19.74% | 7.09% | 1,536 | 23,290,015 |
| Fitted patch model | 1,996 | 19.81% | 7.11% | 1,481 | 23,684,979 |
| Fitted history | 2,033 | 20.18% | 7.25% | 1,512 | 23,535,563 |
| Only code and test features | 1,897 | 18.83% | 6.76% | 1,521 | 23,307,012 |
| BPE window frequencies | 1,742 | 17.29% | 6.21% | 1,347 | 23,393,354 |
| BPE token count | 1,669 | 16.57% | 5.95% | 1,313 | 23,455,677 |
| Added character count | 1,661 | 16.49% | 5.92% | 1,306 | 23,475,635 |

Unslop has no standard top-tenth ranking. We used its real findings and two [rankings fitted on 85 earlier projects](../benchmarks/priority-protocol.md). The stronger one includes size, file mix and token counts. The fixed change rule reached 13 fewer cases than the previous rule and 57 fewer than fitted history on this sample. Its code and test features alone reached seven fewer than findings plus volume.

### What did the tokenizer itself contribute?

Each row compares the complete rule with one control. To pass a step, every paired interval for that step had to be above zero. The intervals use 4,000 paired resamples of whole projects with linked cases. All steps after the first are descriptive. The intervals do not account for errors in public reports or their assessment.

| Step | Comparison | Linked PRs reached by control | Difference in recall (points) | 95% interval | Decision for step |
|---|---|---:|---:|---:|---|
| 1 | Unslop findings | 1,651 | +3.23 | +2.14 to +4.32 | failed as a pair |
| 1 | Findings plus volume and file mix | 1,904 | +0.71 | −0.03 to +1.44 | failed as a pair |
| 2 | Size and file activity with token counts | 1,940 | +0.36 | −0.30 to +0.97 | descriptive |
| 2 | Size and file activity with lengths | 1,942 | +0.34 | −0.28 to +0.91 | descriptive |
| 3 | Same context with token counts | 1,940 | +0.36 | −0.04 to +0.74 | descriptive |
| 3 | Same context with lengths | 1,961 | +0.15 | −0.27 to +0.57 | descriptive |
| 4 | Retain repetition, substitute counts | 1,944 | +0.32 | −0.08 to +0.70 | descriptive |
| 4 | Retain repetition, substitute lengths | 1,963 | +0.13 | −0.29 to +0.54 | descriptive |
| 4 | Retain repetition and test vocabulary | 1,946 | +0.30 | −0.10 to +0.69 | descriptive |
| 5 | Credit all revisited locations | 1,966 | +0.10 | −0.09 to +0.28 | descriptive |
| 5 | Remove location credit | 1,967 | +0.09 | −0.17 to +0.37 | descriptive |

The [controls](../scripts/token-regions.mjs) isolate different pieces of the ranking. Holding message, path, size and activity signals fixed, the tokenizer gained 36 cases over counts and 15 over lengths. Restricting the location bonus to repeated changes in operations gained ten over crediting every repeated location. None of these contrasts resolves whether the extra code analysis consistently helps.

### What about 2–4 token BPE patterns?

We used `o200k_base` to split JS/TS text, then made overlapping windows within each changed hunk. The **untrained** score sums the square roots of window counts on additions and divides by three. It gained 375 linked cases and lost 302 compared with the BPE token count. It also beat added character counts. Both were easier comparisons than the stronger Unslop ranking.

| Ranking | Linked PRs reached | Comparison | Net gain | Difference in recall (points) | 95% interval |
|---|---:|---|---:|---:|---:|
| BPE window frequencies | 1,742 | BPE token count (1,669) | +73 | +0.72 | +0.22 to +1.21 |
| BPE window frequencies | 1,742 | Added character count (1,661) | +81 | +0.80 | +0.29 to +1.32 |
| BPE window frequencies | 1,742 | Findings plus volume and file mix (1,904) | −162 | −1.61 | −2.68 to −0.55 |
| History with learned BPE weights | 2,074 | Fitted history (2,033) | +41 | +0.41 | −0.21 to +1.03 |
| History with learned BPE weights | 2,074 | History with BPE frequency bands (2,006) | +68 | +0.67 | −0.01 to +1.37 |
| History with BPE TF-IDF | 2,078 | Fitted history (2,033) | +45 | +0.45 | −0.19 to +1.05 |
| History with BPE TF-IDF | 2,078 | History with TF-IDF frequency bands (2,000) | +78 | +0.77 | +0.11 to +1.42 |
| History with learned BPE weights | 2,074 | History with learned syntax weights (2,044) | +30 | +0.30 | −0.17 to +0.76 |

The separate learned experiment used 49,152 window hashes selected from earlier projects and weights estimated on 557,822 PRs across 441 projects. The frequency controls give windows of similar prevalence the same weight. The controls retain how many windows matched. Combining TF-IDF with fitted history reached **2,078**, the highest count among 53 methods. It beat the frequency control by 78, but improved on history alone by just 45, with an interval spanning zero. Learned BPE weights alone reached 1,387 and TF-IDF alone reached 1,477. These are secondary comparisons without correction for trying multiple alternatives.

The [overlap check](../scripts/token-overlap.mjs) excluded 1,181 PRs sharing a patch fingerprint or a nonempty set of recognized BPE window IDs with that training pool. Rebuilding the queues left 1,973 hits for the change tokenizer and 1,902 for findings plus volume. BPE frequencies reached 1,736 versus 1,668 for BPE counts. This check cannot rule out similar patches.

## What counted as a failure?

The [roster](../benchmarks/renew-frame.json) contains 388 active public JavaScript and TypeScript projects. We identified 304,987 PRs merged between January 1, 2025 and November 15, 2026. Requiring a unique first-parent landing, applying the [sample cap and file checks](../benchmarks/renew-sampling.md) and retaining 30 days of follow-up left 278,844 PRs on 386 projects. Two projects had no eligible changes. The landing IDs were disjoint from all 704,306 earlier ones.

One AI reviewer screened 119,321 candidate references with the rankings hidden. A later merged PR, issue or first-parent Git message had to explicitly connect a real failure or consequential omission to the original PR or its Git ID. The [review ledger](../benchmarks/defects-renew-review.csv) records 12,283 accepted links and 3,384 uncertain ones. The fixed analysis counts each PR once. This gave **10,075 linked changes** across 355 projects. Of those, 7,155 involved product behavior, performance, public types, interfaces or packaging. The rest involved tests, builds, documentation or tooling.

- [BoxLite’s repair](https://github.com/boxlite-ai/boxlite/pull/3220) reports that one test passed on the parent of [PR 2621](https://github.com/boxlite-ai/boxlite/pull/2621), failed on its merge and passed after repair. That is the project's account of the test.
- [Argent’s uninstall repair](https://github.com/software-mansion/argent/pull/1728) names [PR 1653](https://github.com/software-mansion/argent/pull/1653) as the origin. The tested build also identified a later revision. Only the origin received credit for that failure.
- [LibreDB’s history](https://github.com/libredb/libredb-studio/pull/73) repeated a check failure whose repair was already in [the original merge](https://github.com/libredb/libredb-studio/commit/96eab521d6047b404fa6321e5766efe027167d4d). That evidence stayed outside the positive labels.

We checked late edits against in-window Git messages and verified former repository names. We froze the [analysis](../benchmarks/renew-analysis.json) and [sample](../benchmarks/renew-lock.json) before screening and the [outcomes](../benchmarks/renew-outcomes.json) before scoring. These local checks have no independent timestamp. A single reviewer can miss reports or misattribute them. Projects also differ in how often they publish fixes and cite earlier work. The observed 3.61% is a rate of linked reports. The absolute defect rate is unknown.

## What happens alongside existing detectors?

The following comparisons are descriptive. First take the exact PRs flagged by each signal. Give each alternative the same number of reviews and at most the flagged PRs' total lines in each project. If a project has no alerts from a signal it gets no reviews in that comparison.

| Actual signal | Reviews | Flagged PRs with a report | Change tokenizer | Findings plus volume | BPE frequencies |
|---|---:|---:|---:|---:|---:|
| Unslop block | 84,998 | 5,038 | 5,913 | 5,928 | 5,619 |
| Calibrated block | 84,640 | 5,016 | 5,896 | 5,903 | 5,592 |
| Weakened tests | 29,679 | 2,157 | 2,737 | 2,697 | 2,550 |
| Growth | 81,034 | 5,582 | 6,050 | 6,074 | 5,856 |

At the block budget the tokenizer reached 875 more linked PRs while using 150.85 million of 172.41 million changed lines. The stronger findings ranking reached 15 more than the tokenizer. A detector can flag a real problem without a later public report. These comparisons test how to allocate reviews, leaving the evidence behind each alert intact.

### Does adding the tokenizer to an existing score help?

We averaged each ranking's within-project percentiles with an equal weight for the second input. Converting a score to a percentile alone can change which PRs fit the line cap. The table includes that control and uses the original 10% limits.

| Starting score | Unchanged | Percentile only | Add change tokenizer | Add same context with lengths | Add BPE frequencies | Add BPE count |
|---|---:|---:|---:|---:|---:|---:|
| Findings | 1,651 | 1,666 | 1,893 | 1,875 | 1,750 | 1,737 |
| Findings plus volume | 1,904 | 1,872 | 1,937 | 1,937 | 1,873 | 1,863 |
| Fitted history | 2,033 | 2,033 | 2,036 | 2,018 | 1,972 | 1,973 |

Adding the change tokenizer to findings plus volume gained 33 cases over the original score (−0.27 to +0.91 points of recall). The simpler length control achieved exactly the same total, with 145 linked cases unique to each combination. Adding BPE frequencies to that starting score lost 31 cases.

### Review budgets and timing of decisions

The table reports hits after recalculating queues for each setting. All intervals compare the change tokenizer with findings plus volume in percentage points of recall. The comparisons overlap and cannot change the prespecified outcome.

| Setting | Reviews | Linked PRs | Change tokenizer | Findings plus volume | 95% interval |
|---|---:|---:|---:|---:|---:|
| 5% of PRs and lines | 14,127 | 10,075 | 1,050 | 992 | −0.05 to +1.20 |
| 10% of PRs and lines | 28,055 | 10,075 | 1,976 | 1,904 | −0.03 to +1.44 |
| 20% of PRs and lines | 55,925 | 10,075 | 3,608 | 3,500 | +0.23 to +1.92 |
| 10% of PRs, no line limit | 28,055 | 10,075 | 2,511 | 2,446 | −0.17 to +1.45 |
| 171 older projects | 6,298 | 1,125 | 266 | 262 | −1.57 to +2.17 |
| 215 newer projects | 21,757 | 8,950 | 1,710 | 1,642 | −0.04 to +1.57 |
| Supported source changes | 17,026 | 8,396 | 1,462 | 1,368 | +0.26 to +2.01 |
| Complete scans without original training matches | 27,892 | 9,948 | 1,966 | 1,888 | +0.04 to +1.53 |
| 2026 PRs, earlier calibration | 22,882 | 9,584 | 1,815 | 1,671 | +0.68 to +2.28 |

Most of the observed gain came from newer projects, which also accounted for 89% of linked cases. Removing the line limit raised the tokenizer's reviewed volume from 23.30 to 91.83 million lines. The 2026 check limited calibration to PRs whose follow-up ended before 2026. The fixed tokenizer itself was developed later, so this remains retrospective.

A backlog policy sees all the candidates before allocating reviews. The [immediate policy](../scripts/token-arrivals.mjs) instead decides as each change arrives, reviewing one in ten without a line limit and counting completed blocks only. We found 120 reports that were already known by the latest Git or public merge time of the corresponding prefix. Removing credit for such reports left 9,873 linked PRs in complete blocks. At 27,706 reviews the change tokenizer reached 1,796 versus 1,785 for findings plus volume and 1,847 for fitted history.

**For changes that passed Unslop with a complete scan, the immediate policy did worse with the tokenizer.** Out of 4,896 linked PRs it reached 851 versus 895 for findings plus volume (−0.90 points, interval −1.79 to −0.04). A backlog of passing changes gave 959 versus 930 under both caps using the original labels. Review timing changes the practical conclusion.

### Could the score just predict who gets mentioned?

We matched each linked PR with unlabelled changes in the same project with the same source presence, within 90 days and within 10% of the changed-line count. Each matched case counts once. Ties receive half credit. The tokenizer ranked the linked PR higher in 57.21% of comparisons averaged over 9,489 matched cases, versus 56.47% for findings plus volume and 56.86% with the same context and simple lengths. With exact size matching without the time limit, the respective rates were 58.88%, 57.45% and 58.50% over 4,087 cases.

Restricting both sides to PRs that received some later mention reduced the first two rates to 54.97% and 54.26%. Among PRs without accepted reports the tokenizer still picked the subsequently mentioned PR 56.14% of the time. A score can track how visible the work is as well as whether it fails. Across projects, weighting by linked cases, average precision was 13.59% for the tokenizer and 13.83% for findings plus volume. Their ROC areas were 0.685 and 0.684.

### What if the report definition changes?

Here we keep the 28,055 original selections fixed and change which PRs count as cases. A named repair explicitly identifies the original and replaces one of its substantive JS/TS production lines after tracing intervening first-parent edits. The title-based alternative requires a repair-like title and a line replacement within 30 days. The test check requires a net increase in recognized assertions in changed test files in that same repair.

| Case definition | Cases | Change tokenizer | Findings plus volume | BPE frequencies | BPE count |
|---|---:|---:|---:|---:|---:|
| Product failures only | 7,155 | 1,513 | 1,445 | 1,347 | 1,313 |
| At least one reference unique to that PR | 8,940 | 1,771 | 1,686 | 1,537 | 1,474 |
| At least one issue | 1,947 | 404 | 397 | 342 | 332 |
| Include uncertain decisions | 12,904 | 2,466 | 2,409 | 2,191 | 2,102 |
| First accepted report at least a day after availability | 3,976 | 858 | 802 | 698 | 687 |
| Exclude Ark0N/Codeman | 9,941 | 1,959 | 1,883 | 1,720 | 1,646 |
| Named repair | 3,914 | 835 | 813 | 916 | 884 |
| Named repair with assertion increase | 2,262 | 519 | 515 | 583 | 570 |
| Repair title | 38,984 | 7,804 | 7,847 | 7,532 | 7,226 |
| Repair title with assertion increase | 22,711 | 4,910 | 4,829 | 4,712 | 4,534 |
| Any later replacement | 94,732 | 16,432 | 16,895 | 16,368 | 15,845 |

BPE frequencies led these four methods on named repairs with an assertion increase. The change tokenizer reached just four more in that subset than findings plus volume. Only 2,970 of the 22,711 title-based cases with an assertion increase also had an accepted public report. A later edit or a larger test file alone cannot show a bug was introduced.

### Do later tests establish that the original PR caused a defect?

A later repair can touch a line that merely moved an old bug. We used a [separate, blinded check](../benchmarks/renew-inspection.md) of 260 pairs of original and repair commits. Each repair had a fix-like title, replaced a substantive line introduced by the original change, and increased the number of recognized test assertions. We mixed 200 originals with no candidate reference and 60 whose repair explicitly named them. We kept at most four pairs per project in each group.

The reviewer saw neither rankings nor group labels. A reference in a patch or earlier screening could still identify a case. The inspection used first-parent blame and source and test changes. It did not run project code. Content screening withheld 150 pairs. Another 24 exceeded the path or patch limits and two lacked a matching blame line. The reviewer inspected 84, including 13 that remained ambiguous. All **189 unclear pairs** remain in the [ledger](../benchmarks/renew-inspections.json) and denominators. The dispositions were [frozen](../benchmarks/renew-inspection-lock.json) before scoring.

| Repair group | Pairs | Regression | New path | Pre-existing | Unrelated or later requirement | Unclear |
|---|---:|---:|---:|---:|---:|---:|
| No candidate reference | 200 | 0 | 11 | 12 | 28 | 149 |
| Named the original | 60 | 2 | 9 | 2 | 7 | 40 |

Of the **22** examples judged to be newly introduced failures, 11 had no candidate reference. The change tokenizer reached 3 of those 11 and 4 of the 11 named failures. Findings alone reached 1 and 5, findings plus volume reached 2 and 6, and BPE frequencies reached 4 and 4. The primary outcome labels remain unchanged.

For example, [a NativeScript change](https://github.com/NativeScript/NativeScript/commit/75b0e7e42269fc690118a2a15ec79264d6e1cef4) dropped a selector if an attribute was absent. The [repair and test](https://github.com/NativeScript/NativeScript/commit/2b2842eb6b66ef086891745dbb8dab58c13d0d2a) show why that matters when the attribute is set after insertion. In contrast, [a Farm change](https://github.com/farming-labs/farm.js/commit/1bc281602f83ab598fd70b5ac53d0b93c2119a20) removed an unused catch binding. Its parent already swallowed the parse error that the [later repair](https://github.com/farming-labs/farm.js/commit/ec7afe188c77ea138bc0b9052906cf41c7d4f5d3) addressed.

The small number of identified failures, screening exclusions and selection for repairs with added assertions make these examples unsuitable for estimating accuracy. They do show why neither an absent reference nor a line match settles causation.

## Cost and verification

We timed the first 32 eligible PRs, or all if fewer, in every eighth eligible project in roster order starting with the first. On these 1,566 PRs in 49 projects, direct scoring from Git reproduced the saved scores exactly for the new tokenizer, the previous edit rule and the Unslop findings ranking. We ran each twice, reversing the order for the second pass.

| Method | Mean milliseconds per PR | Median of project averages | 95th percentile of project averages |
|---|---:|---:|---:|
| Change tokenizer | 33.0 | 28.9 | 71.2 |
| Previous edit rule | 21.6 | 18.1 | 52.1 |
| Unslop findings | 104.6 | 68.7 | 312.0 |

The change tokenizer was faster than extracting and scoring findings on 40 of 49 projects. These are local elapsed times on Windows x64 with Node 24.19.0, up to four projects timed at once and other work running. Timings include Git reads and exclude process startup, cohort selection and review allocation. The sample and machine load limit generalization.

The [replay guide](../benchmarks/README.md#change-tokenizer-on-a-separate-roster) covers the study fixtures and commands. The integrity check found 983,150 distinct Git IDs across 893 projects in the combined studies. A separate Python implementation read the scored PRs and the public review ledger and reconstructed the main lists, their costs, gains and losses, and paired intervals. All 53 selected-ID digests and 208 primary comparisons matched. These checks can detect mistakes in allocation or counting. They cannot independently validate the reviewer's labels.

Run `npm run view:renew` after the benchmark reports to build `reports/token-defects/changes.html`. Use the comparison menu to see the gains, losses and shared cases. Filter by project and open the public reports to check an individual judgement. The report reads the saved rankings locally. Only following a public evidence link opens a remote site.

## Run the tokenizer

For a portable file, build once in the Unslop checkout with Node 24.

~~~sh
npm ci
npm run pack:changes
~~~

Open `reports/token-defects/tokenizer.html` to edit a local example. Switch between operation triples, token spellings and roles. Turn the earlier change on or off to see what history contributes. Select **BPE · o200k_base** to see token IDs and overlapping windows of length two through four. Changing the view leaves the review score unchanged. A token can contain part of a character. The display marks these as byte fragments and shows a space as `␣`. The two editors each take one file of at most 32,000 characters. The page bundles the same tokenizer as the command. No code is sent to a server.

Copy `reports/token-defects/rank-changes.mjs` to the target machine. Use Node 24 and a Git build that accepts `git --no-lazy-fetch --version`. The Git commands read local objects, so any partial clone must already contain the required history and blobs. Run it inside the project to review. Each example needs at least 21 first-parent commits. Use a full SHA for each lower boundary.

~~~sh
node /path/to/rank-changes.mjs --after "$(git rev-parse HEAD~20)" --percent 10 --line-percent 10
node /path/to/rank-changes.mjs --context "$(git rev-parse HEAD~20)" --after "$(git rev-parse HEAD~5)" --top 2 --json
~~~

The first command budgets two reviews and a tenth of all added and deleted lines. It can select fewer than two PRs if they cannot fit. The second ranks five changes using the preceding 15 as history. In a source checkout, replace `node /path/to/rank-changes.mjs` with `npm run --silent rank:changes --`. Use `--repo DIR` to target another repository.

The command reads first-parent landings. A single landing may represent a merged PR, an individual commit or a direct push. The benchmark includes only eligible, uniquely matched PR landings. A queue can contain unsupported files, partial changes or very large diffs. Review these separately. A low score provides no assurance of safety.

## See the tokens before scoring

Use the same file as a JavaScript module. The stateless functions return words and token roles or windows of your choice. They expose raw literals and identifiers, so keep their output local.

~~~js
import { createChangeTokenizer, tokenizeDiff, operationWindows, ngrams } from "./rank-changes.mjs"

const run = createChangeTokenizer()
function edit(before, after) {
  return {
    path: "src/client.ts",
    diff: "@@ -4 +4 @@ function request()\n-" + before + "\n+" + after + "\n"
  }
}

const first = edit("if (status > 500) retry()", "if (status >= 500) retry()")
const next = edit("if (status >= 500) retry()", "if (status >= 500) retryOnce()")
const [{ added }] = tokenizeDiff(first)
console.log(added.words)
console.log(operationWindows("if (status >= 500) retry()"))
console.log([...ngrams(added.kinds)].slice(0, 3))

run({ message: "Include 500", files: [first] })
const result = run({ message: "Allow one retry", files: [next] })
console.log(result.regions, result.units, result.effects.revisited)
~~~

The first addition contains the triple `["status", ">=", "500"]`. The first three roles are `branch`, `punct` and `id`. A caller can also pass an encoder such as a BPE tokenizer as the second argument to `tokenizeDiff`. Call `ngrams` on one side of one hunk at a time to get overlapping windows of length two through four. Subword segmentation and window formation are separate steps.

The second edit changes the call in the same file under the same Git hunk header. It has one action hunk, one new name part and no test vocabulary. In this example, `repeatedActionRegions` is 1 and `effects.revisited` is about +0.173. A matching header is only a hint about location. Equal headers can refer to different functions and empty headers cannot match.

For batches, use one `createChangeTokenizer()` per project and feed changes once in landing order. The Git message and file paths affect the score. Each file needs its path and unified diff, including hunk headers. Pass metadata for pure mode changes or binary files. For the same inputs and order as the benchmark, give the full commit message in `message` and the Git subject in `subject`. The tokenizer reports line counts, limits, separate contributions and a score. Scores order changes within a project and have no probability scale.

- Use [selectEditReviews](token-defects.md#allocate-a-review-queue-without-git) to choose a backlog from change IDs, scores and line counts. The allocator may spend its line allowance on several less expensive PRs. The changed lines of a very large PR still count in full, even if the tokenizer clipped its input.
- Use [createReviewSelector](token-defects.md#decide-as-each-change-lands) for one immediate decision per ten arrivals. This policy has no line cap. Both functions are exported from the same file. Restarting the process resets the remembered history.

## Inspect the BPE tokens directly

Build the optional `bpe.mjs` with `npm run pack:bpe`. This offline module contains the same `o200k_base` vocabulary as the benchmark. Each token ID can reveal the source text. Keep the output local.

~~~js
import { encode, decode, ngrams, tokenizeBpeDiff } from "./bpe.mjs"

const ids = encode("hello world")  // [24912, 2375]
console.log(decode(ids))            // hello world
console.log([...ngrams(ids)])       // [[24912, 2375]]
const parts = tokenizeBpeDiff({
  path: "src/client.ts",
  diff: "@@ -1 +1 @@\n-return 1\n+return 2\n"
})
console.log(parts[0].removed, parts[0].added)
~~~

The standalone command reads UTF-8 standard input. Use `node bpe.mjs` for text, or `node bpe.mjs --path src/client.ts` with a unified diff for one file. Append `--windows` to get the overlapping 2–4 token windows too. The command rejects input longer than 131,072 UTF-16 code units. The module functions expose the full input. Text preserves whitespace, including a trailing newline. Diff mode strips context and change markers and normalizes each changed line to end in LF. Special-token spellings are ordinary text.

For a separate score based on BPE alone, run `npm run --silent tokens -- score --method mass --repo DIR --head HEAD --json` in the Unslop checkout. Add `--after FULL_SHA` for a queue. It uses the first 131,072 UTF-16 code units of JS/TS additions across the entire change and keeps test and source counts separate. For each distinct hashed window add the square root of its frequency, then divide the sum by three. The score needs no training. The change tokenizer uses a different vocabulary and ordering rule.

### Does the portable file reproduce the benchmark?

A [replay](../scripts/token-bpe-check.mjs) checked up to three PRs per development project, chosen by ascending full Git ID. Of 1,066 PRs from 356 projects, 594 contributed JS/TS addition tokens and 15 hit the input limit. Both sides of 68,207 hunks round-tripped through the portable encoder and decoder. Across 1,475,730 added tokens and 4,309,059 windows, the reconstructed counts agreed with the benchmark and the frequency scores agreed within 0.0000001.

A separate check compared the emitted IDs directly with `tiktoken` 0.14.0 using `o200k_base` and ordinary text. Each of the 1,475,730 IDs in the addition-only pass matched. Each of the 1,798,188 IDs in the joint removal and addition pass matched too. The passes share input. The limit in the second pass covers both sides together. The Python package was used only for this cross-check.

The module returns full token IDs. The benchmark compresses window identities to 32 bits. Counting the exact ID sequences separately per PR and source or test channel gave 1,976,079 distinct windows summed over the sample. Hashing merged six of those entries across three PRs. The largest change in a PR's frequency score was 0.423. This check measures representation error in the sample. It does not establish how often the full ranking would change.

To repeat the count and collision check in Node, build `bpe.mjs` and run `node scripts/token-bpe-check.mjs repos.json` with the [local Git mirror map](../benchmarks/README.md) for the 45, 99 and 212 project studies.

## What changed during development?

The three earlier samples contain 402,281 PRs, with 7,017 linked cases. They informed the design of this rule, including the choice to use recent operation edits. The following are **development results**. Each ranking gets up to 10% of PRs and 10% of changed lines in each project. We count one hit per PR with a later public report attributing a failure to it.

| Ranking | 45 projects | 99 projects | 212 projects | Total cases reached |
|---|---:|---:|---:|---:|
| Unslop findings | 257 | 514 | 638 | 1,409 |
| Findings plus volume and file mix | 318 | 622 | 767 | 1,707 |
| BPE token count | 244 | 516 | 598 | 1,358 |
| Added character count | 261 | 523 | 609 | 1,393 |
| Within-change BPE window frequencies | 268 | 564 | 648 | 1,480 |
| Earlier edit rule | 351 | 670 | 805 | 1,826 |
| Fitted history | 363 | 637 | 836 | 1,836 |
| **Change tokenizer** | **359** | **677** | **834** | **1,870** |
| Substitute simpler size and file activity counts | 336 | 607 | 748 | 1,691 |
| Keep message and path terms, substitute code counts | 348 | 647 | 812 | 1,807 |
| Keep those terms, use code lengths | 353 | 636 | 807 | 1,796 |
| Retain code repetition, substitute counts | 347 | 649 | 809 | 1,805 |
| Credit all revisited locations | 361 | 678 | 829 | 1,868 |
| No credit for revisited locations | 355 | 671 | 822 | 1,848 |
| Code and test terms alone, including history | 319 | 601 | 747 | 1,667 |

Each method opened 40,379 PRs in total. The [raw BPE score](token-defects.md#did-overlapping-bpe-sequences-help) reached more cases than token counts in each sample. Across the three samples it gained 345 cases and lost 223 relative to counting tokens, for a net gain of 122. It reached 227 fewer cases than Unslop findings plus volume. The tokenizer that uses the structure and history of the change did better here.

The gain over the earlier rule combined several changes. Giving extra weight to revisited code helped here, but the operation-specific match reached just **two** more cases than crediting any revisit. The latter actually reached three more product failures. Results on these samples cannot settle which to prefer. The [controls](../scripts/token-regions.mjs) keep the same review policy and replace specific parts of the score.

The code-only result shows why the command retains message terms, file scope and other context. Supply both sides of the change and its original Git message. A low score cannot establish that the change is safe.

The [replay check](token-replays.md) includes a concrete miss. The tokenizer and both Unslop rankings skipped a PR that misclassified company mail domains. Seven examples reproduced that regression.

### Learned window weights during development

Each group gets weights estimated from earlier projects only. The 45-project run uses the original 85 training projects. We then add the 45 completed projects to train for the 99-project run, and include those 99 when preparing for the 212-project run. The [formula for combining scores](../scripts/token-weight-study.mjs) limits each extra term to ±0.75. The table excludes exploratory choices that used a scale estimated on the same panel. These samples guided the design.

| Ranking | 45 projects | 99 projects | 212 projects | Cases reached |
|---|---:|---:|---:|---:|
| Fitted history | 363 | 637 | 836 | 1,836 |
| History without code features | 353 | 649 | 830 | 1,832 |
| BPE windows alone | 268 | 527 | 566 | 1,361 |
| TF-IDF on BPE alone | 267 | 512 | 563 | 1,342 |
| Syntax windows alone | 287 | 531 | 586 | 1,404 |
| Add BPE to history without code features | 341 | 668 | 834 | 1,843 |
| Add BPE to history | 348 | 667 | 859 | 1,874 |
| Add TF-IDF to history | 349 | 666 | 851 | 1,866 |
| Add syntax to history | 359 | 654 | 860 | 1,873 |

The fitted history ranking uses message, path, size, code and prior activity features. Adding learned BPE weights gained 273 cases and lost 235 relative to that ranking. The net change was −15, +30 and +23 across the three groups. With different inputs the syntax weights reached just one fewer case overall. Adding BPE to the control without code features yielded 11 more cases. On their own, the TF-IDF weights reached fewer cases than counting BPE tokens. These results give little reason to choose between the two learned vocabularies.

The change tokenizer reached four fewer cases than the combination of BPE and fitted history. It requires neither table at run time. We reserved the next set of projects to test whether the differences persist and to compare fitted BPE weights with weights based only on how common each sequence was.
