# Do token patterns help predict later defects?

Unslop has an optional local tokenizer for ranking committed changes for review. The evidence checks, their thresholds and their merge behavior are unchanged. This is a study of **which PRs have a public failure report within 30 days**. A model that distinguished generated prose from human prose could still be useless on that question.

Use the [offline report](../benchmarks/README.md) to change the study, comparison, outcome and review budget. A case in the report links to the original PR and the public evidence used to label it. The chart tracks cumulative recall as a reviewer moves through both queues. Moving the slider shows both PRs opened and lines traversed, including work in projects with no cases. The queue table and the evidence browser use the review budget at the top of the page. The chart uses a separate slider and stops before the first PR it cannot finish.

## Independent test on 212 repositories

**The fixed edit rule improved on findings alone. It missed the prespecified test against findings plus volume.** Opening 18,408 PRs reached 805 of 3,071 linked cases (26.21%). The stronger Unslop comparison reached 767 (24.98%). The net gain of 38 hides 233 cases gained and 195 lost. The lower end of the paired interval was **exactly zero** before rounding. The test required it to be strictly positive.

The [protocol](../benchmarks/field-protocol.md) gave each project up to 10% of its PRs and 10% of its added and deleted lines. All rankings opened the same number of changes within each project. Of 18,409 available slots, one could not be filled under the line cap. All had the same allowance of 11,565,004 lines. The table shows how many lines each actually used.

| Ranking | Linked cases | Of which product failures | Changed lines |
|---|---:|---:|---:|
| Unslop findings | 638 | 484 | 10,959,728 |
| Findings plus volume, file mix and token counts | 767 | 591 | 10,934,460 |
| **Fixed edit rule** | **805** | **627** | **10,739,001** |
| Ordinary token counts | 783 | 613 | 11,007,240 |
| Character counts | 774 | 614 | 10,874,738 |
| Ordinary counts retaining test vocabulary | 781 | 611 | 10,792,146 |
| Omit code repetition penalty | 799 | 629 | 10,828,003 |
| Three edit counts alone | 744 | 582 | 10,639,453 |
| Fitted message, path and volume score | 787 | 605 | 11,060,857 |
| Fitted patch score | 822 | 626 | 10,914,312 |
| Fitted patch score plus findings | 816 | 622 | 10,876,170 |
| Fitted history score | 836 | 628 | 10,884,464 |

The first two rankings were fitted on 85 earlier projects. The first uses only signals from the existing Unslop detectors. Unslop itself has no default top-tenth rule. The next three controls after the fixed edit rule retain its scope, Git message and recent-history terms. They substitute cheaper counts for the edit measurements. All the fitted scores used the same 85 training projects.

| Compare the fixed rule with | Gained | Lost | Recall change in percentage points | 95% interval | Decision |
|---|---:|---:|---:|---:|---|
| Unslop findings | 434 | 267 | +5.44 | +3.45 to +7.63 | First step, positive |
| Findings plus volume | 233 | 195 | +1.24 | 0.00 to +2.62 | First step failed |
| Ordinary token counts | 108 | 86 | +0.72 | −0.17 to +1.70 | Descriptive |
| Character counts | 119 | 88 | +1.01 | +0.14 to +1.95 | Descriptive |
| Ordinary counts retaining test vocabulary | 106 | 82 | +0.78 | −0.04 to +1.70 | Descriptive |

We resampled whole projects with linked cases 4,000 times. All 212 projects count toward workload, and 184 contribute to the recall intervals. The first step requires both comparisons. Later steps cannot rescue a failed result. The history score found 31 more cases than the edit rule, with a paired recall difference of +1.01 points (−0.14 to +2.12). Selecting the best row in this table would overstate what a new project should expect.

The largest contributor, `traycerai/traycer`, had 290 cases. The edit rule found 49 of them, compared with 51 for findings plus volume and 50 for ordinary counts. Excluding it leaves 756 versus 716 and 733 of 2,781 cases. That exclusion was a sensitivity check. The primary result includes every eligible project.

## What if we used the existing alerts as the review budget?

For each repository separately, we kept the [actual number of flagged PRs and their total changed lines](../scripts/token-alerts.mjs) as the limits. The alert column counts reports on those exact PRs. Other columns show what different rankings reached with the same slots and no extra lines. We retained all projects, including ones with no alerts. Each row has a different budget.

| Existing signal | PRs opened | Line allowance | Alerted cases | Findings plus volume | Ordinary counts | Edit rule | Edit lines used | Fitted history |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Unslop block | 38,647 | 66,495,638 | 1,373 | 1,763 | 1,768 | **1,780** | 56,433,321 | 1,816 |
| Calibrated block | 38,574 | 66,453,731 | 1,373 | 1,760 | 1,766 | **1,778** | 56,387,955 | 1,813 |
| Growth | 28,579 | 85,002,204 | 1,321 | 1,524 | 1,528 | **1,548** | 61,674,826 | 1,587 |
| Weakened tests | 12,430 | 35,808,929 | 661 | 885 | 902 | **922** | 29,287,294 | 943 |

At the block budget, the fixed rule reached **407 more linked cases** than Unslop flagged (+13.25 points, +11.23 to +15.58). Changing the question to how much the rule added over a ranking based on findings plus volume reduces that gap to **17 more cases** (+0.55 points, −0.68 to +1.80). Omitting the line constraint lets the rule reach 1,788 with 67,787,486 lines, over the original block budget.

This is a retrospective comparison of where to put review time. Existing checks enforce specific evidence requirements. Replacing those decisions with a risk ranking could miss the very issues the checks target. The alert comparisons are exploratory and cannot change the prespecified test.

## What changes without a line limit?

Opening the first 18,409 PRs by rank, the fixed rule reached **980 cases**. Findings plus volume reached 952. The difference of +0.91 percentage points had a 95% interval of −0.38 to +2.31. The edit queue held 19.61 million fewer changed lines, a 30.4% reduction. The line totals include large generated changes. They do not tell us how long reviews would take.

| Ranking | Linked cases | Product | Lines selected | Average position of linked cases |
|---|---:|---:|---:|---:|
| Unslop findings | 848 | 634 | 64,142,892 | 33.24% |
| Findings plus volume | 952 | 726 | 64,441,140 | 28.47% |
| Fixed edit rule | 980 | 761 | 44,830,845 | 27.97% |
| Ordinary token counts | 965 | 745 | 53,933,115 | 28.29% |
| Character counts | 952 | 752 | 47,789,554 | 28.40% |
| Three edit counts alone | 923 | 715 | 41,671,178 | 29.90% |
| Fitted patch score | 995 | 740 | 63,334,717 | 27.44% |
| Fitted history score | 1,008 | 742 | 61,301,689 | 27.18% |

Average position is the fraction of the project's queue through the case, averaged over linked cases. Smaller is better. The edit rule moved cases 0.32 percentage points earlier than ordinary counts (0.08 to 0.58). Its advantage over findings plus volume was 0.50 points (−0.06 to +1.10). The history score placed cases 0.79 points earlier than the edit rule (0.43 to 1.16). These comparisons are descriptive.

### Can the tokenizer distinguish changes of equal size?

We [matched](../scripts/token-matched.mjs) each case with the other PRs in its project that lacked a report and changed exactly as many lines. We required the same source coverage flag, gave a tie half credit and averaged the comparisons within each case. Among 1,455 cases with a match, the edit rule ranked the case higher 61.39% of the time. Findings plus volume scored 58.81%, ordinary counts 60.86%, character counts 61.42% and fitted history 63.47%. The gap versus findings plus volume was +2.58 points (+0.56 to +5.00). The gap versus ordinary counts was +0.54 (−0.67 to +1.93).

Allowing a 10% size difference but requiring a landing within 90 days gave 2,770 matched cases. The gap narrowed to +1.37 (−0.06 to +2.83) against findings plus volume and +0.49 (−0.36 to +1.37) against ordinary counts. An unmatched PR or one without a report could still contain a defect.

### Could visibility explain some of the gain?

A report has to mention the change for this study to detect it. The [reference check](../benchmarks/field-references.json) includes 35,924 PRs that were mentioned within the window. Repeating the size and date match within those PRs gave 1,959 matched cases. The edit rule ranked a case over an unlabelled control 57.14% of the time. Findings plus volume scored 54.98% and ordinary counts 57.39%. The differences were +2.16 points (+0.24 to +4.20) and −0.25 (−1.30 to +0.93) respectively.

Among PRs **without** an accepted failure report, 32,853 were still mentioned. For 20,959 of them we could make a similar comparison with an unmentioned change. The edit rule put the mentioned change first 56.04% of the time versus 54.64% for ordinary counts, a difference of +1.41 points (+0.80 to +1.97). A ranking that predicts follow-up activity can gain on this outcome without getting better at distinguishing faulty code. Restricting the set to mentions also changes its composition, so this check cannot quantify that bias.

## What could a reviewer flag in time?

A ranked backlog can include reports that were already public by the time someone read the queue. We also simulated individual decisions in first-parent order and two ways of batching changes. These additional analyses cannot change the main decision.

| Opportunity to decide | Reviews | Cases still pending | Findings | Plus volume | Ordinary counts | Edit rule | Fitted history |
|---|---:|---:|---:|---:|---:|---:|---:|
| As each PR lands | 18,216 | 3,053 | 561 | 629 | 624 | **645** | 641 |
| When the tenth PR lands | 18,216 | 1,894 | 463 | 497 | 499 | **508** | 534 |
| When the week closes | 23,882 | 1,248 | 162 | 230 | 238 | **241** | 259 |

These rows use the Git commit time as the landing time. The [immediate policy](../src/defect-model/stream.ts) spends exactly one review per complete block of ten PRs. It can spend the slot as soon as a PR arrives. Each score is compared to up to 128 earlier scores in that repository. The threshold decreases as the slot approaches its deadline. This policy makes no use of later scores. We set aside the final 983 PRs in incomplete blocks for both ten-PR simulations. Immediate selection gained 16 cases over findings plus volume (+0.52 points, −0.56 to +1.60). Its queue contained 28.14 million lines, compared with 35.26 million. Of 1,653 cases where a report was at least a day away, it reached 374 versus 365.

The [ten-PR batch](../scripts/token-batches.mjs) waits to select the top-scoring PR in the group. By then 1,159 of those 3,053 cases had a report. Both policies leave lines unconstrained. The [weekly simulation](../scripts/token-weeks.mjs) instead limits both PRs and lines per project and week. Weekly rounding grants additional slots, and 1,823 cases were already reported at review time. None of the three simulations estimates how many defects a reviewer would prevent.

### Check against public merge times

GitHub recorded 80,042 merges after the Git commit time, including 457 at least an hour later. We used the [recorded differences](../benchmarks/field-merge-times.json) to check availability at the latest of the commit time, merge time and all preceding arrivals. The change stayed in its original position and still used the review slot. A report already public at that point earned no credit.

Three qualifying reports predated that decision. Of the 3,050 remaining cases in complete groups, the edit rule reached **644** versus 560 for findings, 627 for findings plus volume and 622 for ordinary counts. The gain over findings plus volume was +0.56 points (−0.54 to +1.63). There were 1,652 cases with a full day of lead time, of which 374 were selected. All selected PR identities were unchanged. Across all three studies a separate implementation using a sorted list of previous scores agreed on the selected changes, line costs and outcomes for all 14 rankings. This included both evaluation periods for the Git clock and the full period for the merge-time check.

### What if Unslop keeps its existing checks?

We left every block and incomplete scan out of the additional review queue. The tokenizer still saw the earlier changes in order. That left 144,159 PRs with 1,688 linked cases. With both backlog limits, the rule reached 448 in 14,514 reviews, compared with 335 for findings and 442 for findings plus volume. The difference against the latter was +0.36 points (−1.36 to +2.03). The fitted message, paths and recent history score with no patch features reached 486. Adding code to that fitted score reached 471.

Making the additional decision immediately, the edit rule reached 319 cases to 327 for findings plus volume (−0.48 points, −2.00 to +1.22). Using public merge times reduced the totals to 318 and 326 of 1,670. This result gives no clear reason to put the tokenizer in a merge gate.

## Did the follow-up change the original code?

For **1,034 of the 3,071 cases** a later repair named in the public evidence replaced a substantive production line the original PR introduced. This [Git trace](../scripts/token-trace.mjs) requires first-parent history and tracks added JS/TS lines through later changes. A report can be real even when that trace fails, for example if the fix adds a missing check in another file. Conversely, replacing a line does not prove it caused the failure.

| Outcome used to count hits | Cases | Findings | Plus volume | Ordinary counts | Edit rule | Fitted history |
|---|---:|---:|---:|---:|---:|---:|
| Public failure report | 3,071 | 638 | 767 | 783 | 805 | 836 |
| Named repair replaced an introduced line | 1,034 | 263 | 317 | 331 | 338 | 340 |
| That repair also increased the assertion count | 500 | 151 | 153 | 175 | 178 | 161 |
| Any subsequent fix-titled replacement | 10,440 | 2,546 | 2,823 | 2,952 | 2,905 | 2,731 |

We kept the primary review lists for every row. Across the 1,065 distinct named repairs with a match, 675 touched tests. Two repairs could not be fully scored. In 513, the [assertion parser](../scripts/token-repair-tests.mjs) found a net increase across the changed tests. Deduplicating by original PR left 500 cases in 94 projects. For those cases the edit rule gained +5.00 points (+2.63 to +8.38) over findings plus volume and +0.60 (−1.59 to +3.31) over ordinary counts. Extra assertions could be unrelated to the defect. The last row does not require a named report. Only 1,087 of the 10,440 PRs had one. This broader outcome changes the order of the rankings.

[Alternative definitions](../scripts/token-evidence.mjs) also left the queues fixed. Requiring at least one report attributed to a single change left 2,886 cases. The edit rule reached 757, versus 717 for findings plus volume and 741 for ordinary counts. Counting uncertain attributions as cases raised the total to 4,151 and those three counts to 1,041, 992 and 1,011. These checks describe how much the result depends on the evidence standard.

A [separate replay](token-replays.md) checked later test examples against four revisions. Of 130 examples that gave the wrong answer on the landing and before a follow-up, then the expected answer afterward, 79 had also been wrong before the landing. Treating every later fix as evidence of a newly introduced defect overcounts failures.

## Did overlapping BPE sequences help?

**Raw BPE patterns beat counting BPE tokens.** They did less well than including the scope and history of the change. We used the same review limits and the same PRs throughout.

| Ranking additions without a fitted classifier | Linked cases | Lines selected |
|---|---:|---:|
| Number of BPE tokens | 598 | 10,782,962 |
| Length of additions | 609 | 10,748,910 |
| BPE sequence frequencies | 648 | 10,708,207 |

The within-change frequency score reached 50 more cases than the BPE count (+1.63 points, +0.70 to +2.66). Its difference against length was +1.27 points (0.00 to +2.66). It had a narrow lead over findings alone (+0.33 points, −1.48 to +2.27) and trailed findings plus volume by 119 cases (−3.87 points, −5.80 to −2.07). These are [additional comparisons](../scripts/token-alerts.mjs). To rank your own changes with the raw score after building, use the following command.

~~~sh
npm run --silent tokens -- score --method mass --after "$(git rev-parse HEAD~20)" --top 2 --json
~~~

### What did BPE add to a common baseline?

We then kept the file scope, original message and history terms fixed. The [BPE comparison](../scripts/token-paths.mjs) replaced the three edit measurements with a single statistic of added JavaScript and TypeScript. It used the same two limits and 18,408 slots as the main test.

| What the rule counted on top of the shared context | Linked cases | Lines selected |
|---|---:|---:|
| Nothing | 750 | 10,494,074 |
| Length of additions | 765 | 10,998,071 |
| Number of BPE tokens | 755 | 11,016,155 |
| BPE sequence frequencies | 751 | 10,959,888 |
| Ordinary hunk, word and test-line counts | 783 | 11,007,240 |
| Action hunks, new name parts and test vocabulary | 805 | 10,739,001 |

The sequence statistic uses `o200k_base`, counts overlapping windows of two through four tokens within hunk additions and sums the square roots of their frequencies, divided by three. It processes up to 131,072 UTF-16 code units of added JS/TS per PR. It keeps source and test channels separate. Its change in recall relative to counting BPE tokens was −0.13 points (−0.64 to +0.44). The code-aware edit rule reached 54 more cases than this frequency rule, a difference of +1.76 points (+0.50 to +3.19). This comparison changes the code representation, its coverage and the way counts are combined. It cannot identify the effect of any single token type.

### How much did test paths matter?

Of 183,143 PRs, 59,315 changed at least one file on a test-like path, including 2,014 cases. The test vocabulary was nonempty for 57,834 PRs. Dropping its contribution while leaving everything else intact reached 798 cases. Substituting added test lines reached 809. Dropping credit on the 1,425 PRs with a path classified as a test only because of `unit` or `integration` reached 808. These changes are small relative to the uncertainty.

Recalculating both limits after excluding all 59,315 PRs leaves 123,828 PRs and 1,057 cases. In 12,484 slots, the edit rule reached 288, findings plus volume 268, and ordinary counts 262. Its recall difference versus ordinary counts was +2.46 points (+1.11 to +3.92). The difference versus findings plus volume was +1.89 (−0.12 to +3.92). These are exploratory exclusions.

## Local scoring speed

We [timed](../scripts/token-speed.mjs) the first 32 eligible PRs per project, or all of them if fewer. Each method read Git twice. We reversed the order of the methods on the second pass. Every timed score matched the saved score. The runs include reading Git and computing features and scores. They exclude cohort selection, process startup and choosing the final list.

| Sample | Timed PRs | Added and deleted lines | Median project, edit rule | Median project, findings | Projects faster with edits |
|---|---:|---:|---:|---:|---:|
| Initial 45 | 1,417 | 1,811,452 | 26.66 ms | 131.84 ms | 45 of 45 |
| Next 99 | 3,148 | 1,414,740 | 28.15 ms | 105.15 ms | 87 of 99 |
| Separate 212 | 6,745 | 4,614,676 | 45.14 ms | 154.16 ms | 183 of 212 |

Times are per PR, averaged over both passes within a project, then summarized by the median project. For the 212 projects, we also divided the time for findings by the time for the tokenizer within each project. The median ratio was 3.24. Averages across PRs were more sensitive to unusually large patches. For example, one 32-PR batch in the first sample covered 573,338 lines. The averages across PRs in that sample were 93.14 and 345.27 ms.

This was a shared Windows x64 machine running Node 24.19.0 under concurrent load. The measurements describe standalone scoring. Unslop's checks also produce findings for reviewers. If you keep running them, the tokenizer adds work. Neither measurement estimates time spent reading code.

## Try the edit tokenizer

Use Node 24 and a Git build that accepts `git --no-lazy-fetch --version`. The Git commands read local objects, so any partial clone must already contain the required history and blobs. Run `npm ci` and `npm run build` once in the Unslop checkout. These examples rank its last 20 first-parent changes. To review another project, pass `--repo DIR` and use the full base SHA from that project.

~~~sh
npm run --silent rank:edits -- --after "$(git rev-parse HEAD~20)" --percent 10 --line-percent 10
npm run --silent rank:edits -- --after "$(git rev-parse HEAD~20)" --top 3 --json
~~~

For a single portable file, run `npm run pack:edits`. Copy `reports/token-defects/rank-edits.mjs` anywhere. The release check compared the portable and source versions on 695 landings in eight repositories. All 48 JSON runs and five error checks matched. From the project under review, run the following command.

~~~sh
node /path/to/rank-edits.mjs --after "$(git rev-parse HEAD~20)" --percent 10 --line-percent 10
~~~

- The tokenizer reads each committed change and its original Git message. It splits names such as `parseHTTPStatus` into `parse`, `http` and `status`. If the removed code already contained `parseStatus`, only `http` is new. Repeating it in 100 places still contributes one new part. The other two edit counts are changed hunks with an added guard or effect, and distinct words added to files with test-like paths.
- The [fixed rule](../src/edit-tokens.ts) combines those counts with file scope, message features and similarity to the preceding 128 changes. It limits the credit from added lines at 64. The weights were chosen by comparing alternatives on earlier projects. There is no training step, model download or requirement for past defect labels. Scores specify an order within the current project. A score of 2 does not mean twice the risk of a score of 1.
- By default the queue starts with empty history. With `--context SHA`, up to 128 changes after that earlier SHA through `--after` supply extra history without consuming review slots. Inspect the JSON for the counts, score contributions and input limits. Changes marked as partial, clipped or without primary source warrant separate attention. The code pass has the best coverage on JavaScript and TypeScript.
- `--percent 10` alone opens the top tenth, rounded up. With `--line-percent 10`, the command also caps the total added and removed lines at a tenth of the whole queue, rounded down. It keeps changes whole. When the top changes exceed that allowance, it adjusts for size to fill as many slots as possible. A selected change can outrank a higher-scoring one that costs more. `--top N` adds a hard count limit. Do not combine the separate line limit with `--effort` or `--setup-lines`.

### Use the tokenizer directly

The portable module also works as a library. Its stateless lexer returns words and their roles. The stateful function consumes one change at a time, returns the counts and their score contributions, and remembers up to 128 earlier changes. Neither requires an installed package or a Git checkout when you supply the diffs.

~~~js
import { createEditTokenizer, splitIdentifier, tokenizeCode } from "./rank-edits.mjs"

const { words, kinds } = tokenizeCode("if (!valid) retryRequest()")
const parts = splitIdentifier("parseHTTPStatus")  // ["parse", "http", "status"]
const tokenize = createEditTokenizer()
const change = tokenize({
  message: "Keep HTTP status when parsing the response",
  files: [{
    path: "src/client.ts",
    diff: "@@ -1 +1 @@\n-return parseStatus(data)\n+return parseHTTPStatus(data)\n"
  }]
})
console.log(change.units, change.previousChanges)
~~~

The example returns one action hunk, one new name part and zero terms from test-like paths. The current change sees zero previous changes. Create an independent tokenizer per repository and call it in landing order. When comparing to a Git run, use the same first-parent selection, file order and zero-context unified diff per file. Supply `subject` as well as the full `message` for exact Git subject formatting. Omit the diff preamble only for ordinary edits. New files need Git's `new file mode` header for the source category. Pass an empty diff and `binary: true` or `nonRegular: true` for entries to skip.

The change summary omits raw words, paths and source text. `splitIdentifier` shows the spelling step by itself. It lowercases, splits case changes and takes runs of 2 to 26 ASCII letters. The score also filters by token role, omits some common words and compares sets across the two sides of the patch. The lexer returns source fragments, including literals. Keep its results local to the caller. Its words are bounded to 96 code units and comments are skipped where recognized. The field `ambiguousTestPaths` counts paths labeled as tests based only on an `integration` or `unit` marker. That warning has no effect on the frozen score.

### Inspect token sequences in a diff

Use `tokenizeDiff(file)` when you want the token streams themselves. Each Git hunk yields a separate pair of removed and added fragments. Each fragment has parallel arrays of `words` and `kinds`. Context lines, hunk headers and Git markers do not enter the streams. Use zero-context diffs as in the benchmark. Enumerate overlapping windows of two to four items per side with `ngrams`. Neither function assigns a risk score.

~~~js
import { ngrams, tokenizeDiff } from "./rank-edits.mjs"

const file = { path: "lib/client.ts", diff: "@@ -1 +1 @@\n-return cached\n+return cached ?? retry()\n" }
for (const { added, removed } of tokenizeDiff(file)) {
  console.log(removed.words, added.words)
  console.log([...ngrams(added.kinds)])
}
~~~

For the original BPE experiment, pass a subword encoder explicitly. This second example uses the development dependency installed by `npm ci` in Unslop. The portable lexer and review rule need no BPE vocabulary.

~~~js
import { encode } from "gpt-tokenizer/encoding/o200k_base"

const ordinary = text => encode(text, { disallowedSpecial: new Set() })
const [first] = tokenizeDiff(file, ordinary)
const sequences = [...ngrams(first.added)]
~~~

These functions return the actual terms or IDs for one file. The [BPE benchmark](../src/defect-model/tokens.ts) also groups files by type, clips the text to its input limit and hashes each window before counting frequencies. Keep raw tokens local. The edit command returns only counts and score contributions for code content.

We compared the packaged and original scoring APIs on 360 changes from 20 of the 212 repositories. Both gave identical summaries. For the raw token comparison we kept whole files within 30,000 diff characters per change, omitting 1,114 file diffs from that check. The lexical streams agreed on both sides of 6,007 hunks. The 470,873 BPE IDs formed 1,351,868 windows. The per-side frequency tables matched the benchmark's hashing pass exactly. This checks implementation parity, independently of predictive performance.

### Allocate a review queue without Git

Use `selectEditReviews` on one project's scores. The default limits match the 10% PR and 10% line comparison. Keep only the stable ID, score and total changed lines if you do not need per-change explanations. Pass the full commit SHA for the same tie breaks as Git.

~~~js
import { createEditTokenizer, selectEditReviews } from "./rank-edits.mjs"

function review(changesInLandingOrder) {
  const scan = createEditTokenizer()
  const candidates = changesInLandingOrder.map(({ commit, files, subject, message }) => {
    const { score, lines } = scan({ files, subject, message })
    return { commit, score, lines }
  })
  return selectEditReviews(candidates, { percent: 10, linePercent: 10 })
}
~~~

Inspect `rows` for selected changes in score order and compare `changedLines` with `limits.lines`. A batch of one nonempty PR cannot fit into 10% of its own lines. Set `linePercent: 100` to constrain only the number of PRs. On the 45- and 99-project replays the portable allocator selected the same change IDs as a separate Python implementation on both full and 2026-only queues.

### Decide as each change lands

When you have to decide immediately, use one selector and one tokenizer per project. Keep both alive between calls. Process the changes exactly once and in landing order.

~~~js
import { createEditTokenizer, createReviewSelector } from "./rank-edits.mjs"

const scan = createEditTokenizer()
const decide = createReviewSelector()
function onLanding({ commit, files, subject, message }) {
  const { score } = scan({ files, subject, message })
  return decide({ commit, score }).review
}
~~~

This policy spends one review per complete group of ten arrivals. It compares the current score with up to 128 preceding scores, and lowers the threshold as the group fills. It must spend an unused slot on the tenth change. A partial group can use its slot before all ten arrive. The policy has no line cap. Resetting the process forgets both histories and starts a new group. For an existing backlog, use `selectEditReviews` instead.

## How we identified failures

The [sampling plan](../benchmarks/field-sampling.md) and [roster](../benchmarks/field-frame.json) selected 217 public JavaScript and TypeScript projects. PRs merged between January 1, 2025 and November 15, 2026 could enter. The follow-up window was 30 days. Of 205,919 merged PRs, 192,352 uniquely matched a first-parent landing with a parent. The per-project cap retained 191,526. We excluded 4,275 changes with nonregular files, 3,698 with binary content, 371 empty changes, 33 oversized changes and six invalid manifests. Five projects had no eligible PR. The remaining 183,143 PRs are separate from the earlier development samples.

The [analysis lock](../benchmarks/field-analysis.json) and [sample lock](../benchmarks/field-lock.json) came before screening. One AI reviewer screened 46,258 candidate references with the rankings hidden. The [review ledger](../benchmarks/defects-field-review.csv) records 3,552 accepted references and 1,209 uncertain references. We required a subsequent public report attributing a concrete failure, regression or consequential omission to the original PR or its commit. We checked [25 references with old project names](../benchmarks/field-aliases.json). Counting each PR only once left **3,071 cases**, including 2,100 product failures. We locked the [outcomes](../benchmarks/field-outcomes.json) before joining them to scores.

The locks are local digests. There was no independent timestamp or second reviewer. Reports are easier to find when a change is visible and well described. The rest of the PRs have unknown defect status. A high ranking can direct attention. A low one cannot certify that a change is safe, and this study says nothing about who wrote the code.

## How the tokenizer evolved

- [Development of the edit rule](token-development.md) covers the 45- and 99-project samples, the BPE comparison, matched changes and test paths.
- [Patch and history studies](token-patch-study.md) give the original results for those projects, including the failed fixed-slot replication.
- [Earlier experiments and model commands](token-methods.md) cover BPE, syntax, roles, identifier and context models, training and other controls.
- [Reproduce the comparison](../benchmarks/README.md#test-on-the-separate-field-roster) with the pinned public histories.
