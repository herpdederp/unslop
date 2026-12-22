# Earlier token experiments and model commands

See [the edit tokenizer](token-defects.md) for the current review command and the independent comparison. For the fitted patch and history replications see [the two larger studies](token-patch-study.md).

## Rank a queue locally

Use a source checkout of Unslop with Node 24 and Git. Run `npm ci` and `npm run build` once. To try the fitted patch tokenizer on the most recent 20 first-parent landings, run these commands in the Unslop checkout. For another repository, add `--repo /path/to/project` and get the full base SHA in that project.

~~~sh
npm run --silent rank:tokens -- --after "$(git rev-parse HEAD~20)" --top 5
npm run --silent rank:tokens -- --after "$(git rev-parse HEAD~20)" --effort --percent 10 --json
npm run --silent rank:tokens -- --base HEAD~1 --head HEAD --json
~~~

**One-file version.** Run `npm run pack:tokens` in the Unslop checkout to produce `reports/token-defects/rank-tokens.mjs`. The packer uses Rolldown from the pinned Vite toolchain and verifies the weight digest. The file contains the fitted tokenizer and its dependency notices. It needs only Node 24 and Git to run. The release check compared 32 JSON runs on 695 landings in eight repositories. Scores, effects, coverage flags and budget decisions matched the source CLI byte for byte. From the project to review, try these commands.

~~~sh
node /path/to/rank-tokens.mjs --after "$(git rev-parse HEAD~20)" --top 5
node /path/to/rank-tokens.mjs --after "$(git rev-parse HEAD~20)" --percent 10 --effort --json
~~~

Use `--after` to rank every landing in a range, or `--base` to score one committed diff with the head commit's message. Without either flag, the command compares the head with its first parent. It leaves the working tree and all merge decisions alone. The benchmark concerns merged changes. An unmerged branch's final message and diff can still change.

**Choose a budget.** The default order is largest score first. `--top` limits the number shown. `--percent 10` opens the first 10% of PRs rounded up. With `--effort`, the same percentage is a hard budget for opening and reading PRs. Each PR costs its additions plus deletions across regular text files, plus one setup charge. The default charge is the average PR size in the queue, with a minimum of one line. Use `--setup-lines 100` to set a fixed charge. The command divides the model odds by this cost and orders by the resulting log score. It stops before the first unaffordable PR. A small queue can therefore return no PRs. For a single PR, use the score without a percentage.

**Read the output.** The [tokenizer](../src/priority/tokenizer.ts) splits Git text, paths and code into separate groups. It splits names such as `parseHTTPResponse` into `parse`, `http` and `response`. It compares old and new operations within hunks, counts distinct incoming neighborhoods across the patch, and measures whether newly introduced terms also occur in tests and the original title. A separate [pass](../src/priority/structure.ts) measures operation spelling, guards, effects, test edits, file categories and message wording.

The [local scorer](../src/priority/scorer.ts) maps those observations to a priority using [frozen weights](../benchmarks/priority-model.json). Both steps run offline. No Python, GPU or retraining is needed to rank a change. In JSON, the `effects` groups add up to `score`, including the intercept. `priority` also includes any effort adjustment. Scores order changes in one repository. They are uncalibrated for a new project and cannot identify AI authorship. Raw code and message terms stay out of CLI output.

**Check coverage.** Inspect the complete diff for any change marked `clipped`, with skipped files, or without primary source. The two code passes each scan up to 131,072 UTF-16 units. Token spellings use at most 96 units. Additional bounds limit distinct terms, release notes and test text. The Git message pass limits input to 32,000 units, the title to 2,048 and the body to 8,192. English message terms and common programming syntax receive the most coverage. Coverage limits can hide late edits in a large diff. Neither the offline command nor the benchmark executes code from the target repository.

### Try the history tokenizer

The optional `rank:history` command runs on a first-parent range. Use `--context` with an earlier full SHA to supply additional history. Changes after that earlier SHA through `--after` affect later inputs only. At most 128 are kept. If you omit `--context`, history starts empty. The ranking always uses earlier commits in the selected range. It reads no future changes when computing each score.

~~~sh
npm run --silent rank:history -- --context "$(git rev-parse HEAD~20)" --after "$(git rev-parse HEAD~5)" --top 2
npm run pack:history
node reports/token-defects/rank-history.mjs --context "$(git rev-parse HEAD~20)" --after "$(git rev-parse HEAD~5)" --percent 20 --json
~~~

This example uses 15 earlier changes to score the latest five. The 20% budget selects one. Choose references that exist locally. Use full SHAs from the target repository if passing `--repo`. The portable version needs only Node 24 and Git. It reports the available history and the number of distinct current operation patterns also found in earlier changes. Those counts alone cannot explain the whole score. The model also uses message terms, paths, tests, sizes and other code patterns.

The study used earlier **eligible PRs** in each sampled history. The command uses every first-parent change in the specified range, including direct commits, which can alter the result. History reads at most 65,000 UTF-16 units of changed source per commit and stores up to 512 distinct patterns per code or file channel. Inspect skipped and clipped changes separately, including any in the supplied history.

## Try the fixed scoring rules and earlier models

The `tokens` command retains the earlier tokenizers. It defaults to the training-free intent score. These examples use five landings.
~~~sh
npm run --silent tokens -- score --method intent --after "$(git rev-parse HEAD~5)" --top 2
npm run --silent tokens -- score --method combined --after "$(git rev-parse HEAD~5)" --line-budget 5000 --top 2 --json
npm run --silent tokens -- score --method context --base HEAD~1 --head HEAD --json
npm run --silent tokens -- lines --base HEAD~1 --head HEAD --top 5
~~~

- **Queue.** `--after` ranks each first-parent landing after the specified base. `--base` scores a single committed diff between endpoints. For a PR use the merge base and PR head. Without either option the command compares the head with its first parent. It never evaluates the working tree. A clean exit means scoring finished. It makes no merge decision.
- **Budget.** `--top` caps the number of changes opened. `--line-budget` also caps lines added plus deleted across all regular text files. By default a change too big for the remaining budget is skipped and the scan continues. Add `--balance` to try to fill as many review slots as possible under both caps by subtracting a common cost per changed line. The adjusted selection is a heuristic. The displayed scores stay on their original scale.
- **Coverage.** Check `supported`, `clipped`, `incomplete` where available and `skippedFiles` in JSON. Token-only commands can rank the text in a mixed change. The earlier `context` command requires changes eligible for the detector pass and rejects empty, binary or otherwise unsupported inputs. A low score for unsupported code conveys little. For incomplete input, inspect the original diff.
- **Interpretation.** Larger scores move a change up the queue in its own repository. The default `intent` score sums the six contributions shown in `effects`. The `alerts` contribution is zero unless you request `combined`. The `signals` field lists how many new operation patterns and message terms matched. For `context`, `effects` gives each feature group's contribution to the fitted log odds relative to the intercept. The output is uncalibrated for a new repository. A score of 0.08 cannot be read as an 8% chance of failure. There is no author identity, AI-writing verdict, or network model call.

### Earlier token definitions

The code tokenizer assigns roles to identifiers, properties, calls, tests, writes, exits and asynchronous operations. For example, changing `if (count > 0)` to `if (count >= 0)` removes the triple `count > 0` and adds `count >= 0`. If another check still uses `count > 0`, the source comparison can count a partial replacement. A reviewer can check whether those boundaries should agree. None of those counts tells us the right boundary by itself.

The [edit tokenizer](../src/defect-model/operations.ts) scans removed and added fragments separately and cancels unchanged neighborhoods within a file. It handles incomplete hunks without executing code. It matches common comments, strings and operators using lexical rules. A name can look like a keyword and a multiline construct can start outside the hunk. Roles are approximate. The implementation supports JS/TS and several additional code file types. Test, auxiliary, generated and documentation paths receive distinct treatment. It caps token spellings at 96 UTF-16 units and the edit scan at 256 Ki UTF-16 units in diff order.

| CLI method | What sets the priority |
|---|---|
| `intent` (default) | Count distinct incoming operations by file and distinct patterns across the diff, plus names in tests. Compare terms in the original Git title with added code, new tokens and release notes. Use wording from that Git message. See [the frozen formula](../benchmarks/intent-protocol.md). |
| `combined` | Add 0.30 once for a new conditional and 0.30 once for a protected-file flag. Runs the Unslop evidence check. |
| `activity` | Without fitting, sum distinct incoming operation **kinds** per source file. Take log(1 + sum), then add 0.25 × log(1 + distinct names in test additions). |
| `priority` | Count incoming operation triples and give extra credit to changed behavior in replacement hunks. Add 0.35 × log(1 + test names) and subtract 0.30 × log(1 + changed lines / 100) from log(1 + the operation count). |
| `context` | Fit one logistic regression with 19 code and test edit measurements, seven measures of matches in retained source, and all 29 control fields. The [frozen weights](../benchmarks/token-model.json) contain numeric transforms and coefficients. |
| `patterns`, `incomingPatterns` | Compare anonymized role triples with paths weighted 1 for existing source, 0.5 for new source and 0.25 for support. The second variant ignores removals. |
| `scope`, `shapes`, `mass` | Earlier JS/TS experiments with distinct identifiers, syntax and BPE frequency. `mass` uses a 128 Ki UTF-16 budget for additions. |

The [source comparison](../src/defect-model/context.ts) reads only the parent revision and excludes deleted lines before looking for existing neighbors. Its own limits are 4,500 UTF-16 units per line, 120,000 per prior file, 500,000 across prior files, and 300,000 across changed lines. It counts identifiers and operations that were removed in one place but persist elsewhere, existing control and general patterns, use of incoming names, and new operation and control patterns. The [feature definitions](../src/defect-model/review.ts) show each measurement and its size-only counterpart.

## How the same score transferred

The three latest tests of the **unchanged intent tokenizer** cover 146,708 distinct PRs, including 4,303 linked cases. They span 91 projects because some of the 17 projects with additional PRs also appear in the 39-project test. This is a descriptive synthesis. It keeps the original review slots in each study. It clusters shared project-weeks and repositories together when computing uncertainty. The [pooling script](../scripts/token-pool.mjs) verifies every count against the component studies.

| Ranking at 14,716 slots | Cases reached | Product cases | Changed lines |
|---|---:|---:|---:|
| Unslop findings | 1,091 | 809 | 47,488,068 |
| Size + findings | 1,155 | 857 | 54,720,105 |
| Matched characters | 1,200 | 959 | 43,721,958 |
| Matched token count | 1,202 | 966 | 40,167,189 |
| Intent | 1,211 | 973 | 34,130,178 |
| Intent + Unslop | 1,224 | 984 | 34,652,428 |

Intent gained 384 and lost 264 cases against findings alone. The net recall improvement was 2.79 percentage points (+1.61 to +4.08 by week, +1.47 to +4.52 by repository). Against size and findings the difference was +1.30 points (+0.16 to +2.52). Against characters it was +0.26 points (−0.55 to +1.08) and against token count +0.21 (−0.62 to +1.02). Adding findings to intent gained another 0.30 points (−0.02 to +0.62). The evidence is strongest for ranking over findings alone. It leaves a narrow difference between competing ways to count the code.

## Fixed review slots in the intent test

The held-out test of the intent score used **39 projects** and 51,815 eligible PRs. These repositories contributed 1,567 changes with a linked failure, including 1,121 product cases. At 10% of PRs in each project, a reviewer would open 5,200 changes.

| Ranking | Cases in queue | Recall | Changed lines in queue |
|---|---:|---:|---:|
| Unslop findings | 389 | 24.8% | 14.35 million |
| Matched characters | 424 | 27.1% | 13.31 million |
| Matched token count | 440 | 28.1% | 11.92 million |
| Intent tokenizer | 437 | 27.9% | 9.09 million |
| Intent + Unslop | 446 | 28.5% | 9.38 million |

**The extra code patterns did not clearly improve recall over characters.** The intent tokenizer picked up 62 additional cases and lost 49. This was a gain of 0.83 percentage points, with a paired 95% interval from −0.52 to +2.10 points. Resampling projects gave −0.70 to +2.25. The tokenizer did beat a ranking of Unslop findings alone by 48 cases, gaining 132 and losing 84. The difference was 3.06 points (+1.16 to +4.96 by project-week, +1.36 to +5.00 by project). For product cases the counts were 360, 351 and 312 for intent, characters and findings respectively. Restricting both the training and evaluation dates gave 263, 252 and 234 on the 2026 slice.

The raw blocking rule flagged 13,858 PRs with 20.49 million changed lines and reached 649 cases. Reusing both allowances per project and skipping changes that did not fit, the intent queue reached 818 cases in 13,396 PRs and 15.66 million lines. Its character control reached 782. With the balanced policy, both queues filled all 13,858 slots. They reached 841 and 842 respectively. That tie matters if a review team can reshuffle changes to use both budgets.

On **46 other projects** from the earlier edit and context tests, the same intent formula reached 756 cases versus 760 for characters and 710 for Unslop findings at 10,397 reviews each. They selected 20.18, 27.29 and 31.04 million changed lines respectively. This retrospective check used 103,726 PRs with 2,620 linked cases. The projects had already informed the design.

### A check against later edits

On the 39 projects, another method looked for a later fix touching a line traceable to the original PR. It marked 4,475 changes. Only 580 also had reviewed references. A later edit may be maintenance. A linked failure can also need repair in a completely different location. Neither measure supplies ground truth for the other.

Of the linked changes, 384 had traceable repairs within the eligible lines for localization. The model's top tenth of added lines per change reached a repaired line on 219 of these, as did its matched control. A length ranking reached 210. This analysis is conditional on a traceable edit. Use the line view to inspect the code and avoid treating a highlighted line as a diagnosed defect.

## A separate test of review effort

On the 39 projects an exploratory check found the average linked case after 48.65% of a repository's changed lines in the intent ranking, compared with 56.30% for the character control. This led to a [workload test](../benchmarks/workload-protocol.md) on 48,423 additional PRs in 17 familiar projects. These were the remaining eligible PRs after the original SHA cap. They share the same date range, projects and potentially some follow-ups with earlier PRs. They did not enter model fitting. The [code lock](../benchmarks/workload-lock.json) preceded the [evidence lock](../benchmarks/workload-outcomes.json). The second lock preceded ranking.

For each of 1,672 cases, count all changed lines up through the end of that PR in the ranking, divided by the total lines in its repository. Then average over cases. A smaller value means earlier in the queue. The line column is the planned endpoint. The next two columns use the share of PRs and the mean of both shares. The last column gives a separate count at 4,850 slots. Each method uses its original ordering for all four columns.

| Ranking | Lines | PRs | Equal weight | Cases at 10% of PRs |
|---|---:|---:|---:|---:|
| Intent | 51.15% | 33.09% | 42.12% | 421 |
| Characters | 58.37% | 32.98% | 45.67% | 436 |
| Token count | 55.00% | 33.24% | 44.12% | 422 |
| Intent + Unslop | 51.59% | 32.82% | 42.21% | 424 |
| Unslop findings | 64.12% | 33.43% | 48.77% | 411 |
| Size + findings | 67.02% | 32.33% | 49.67% | 423 |

Intent reached cases **7.22 percentage points earlier by lines** than the character control. Paired 95% intervals were +6.66 to +7.76 points by project-week and +5.60 to +8.82 by project. It led in 13 of the 16 projects with cases. Leaving out each project in turn gave +6.69 to +7.62. Capping each PR at its project's 95th percentile reduced the difference to 1.97 points (+1.49 to +2.44). Using weekly queues gave +4.60. Restriction to 1,106 product cases gave +7.59, to 1,452 cases with PR or commit evidence +7.24, and to complete analyses +7.25. The 2026 slice had 1,236 linked changes in 29,747 PRs and a gain of 7.54 points.

The difference by PR count was −0.11 points (−0.52 to +0.27). At 10% of PRs, intent selected 11.16 million changed lines and characters 13.92 million. At the actual blocking queue's two allowances, the balanced policy spent 14,688 slots on every method. Intent reached 887 cases, characters 891 and the original blocking queue 818. There was no stable advantage over characters at a fixed number of reviews.

### Why a line saving alone is insufficient

Commit hash order reached the average case at 50.8% of lines. Sorting by fewest changed lines reached it at 15.4%, though this required traversing 65.7% of the PRs on average. At 25% of changed lines that simple ordering opened 43,644 of 48,423 PRs and reached 1,304 cases. Intent opened 5,065 and reached 333. These stress checks show how much a result can depend on the relative cost of opening a PR versus reading it. They motivated a separate cost adjustment.

## Three-token patterns on 38 fresh repositories

Prior exploratory results for anonymous role triples were mixed. At 10% of PRs they reached 156 vs 159 cases for characters on the 12-project validation, 223 vs 217 on 20 projects, 530 vs 518 on 26, and 454 vs 428 on 39. A [new test](../benchmarks/triples-protocol.md) required positive paired differences against each of three comparators on 38 different repositories. See the [study lock](../benchmarks/triples-lock.json), [outcome lock](../benchmarks/triples-outcomes.json) and [evidence log](../benchmarks/defects-triples-review.csv).

**Role triples missed this test.** The 46,470 eligible PRs included 1,064 linked cases, 713 of them product cases. With 4,666 reviews, role triples reached 315 cases, including 239 product cases, in 17.27 million changed lines.

| Comparator | Cases reached | Difference for triples in recall | Paired 95% interval by week | By repository | Projects won / lost |
|---|---:|---:|---:|---:|---:|
| Characters | 328 | −1.22 pp | −2.87 to +0.48 | −3.20 to +1.50 | 10 / 12 |
| Raw token count | 321 | −0.56 pp | −2.26 to +1.24 | −1.99 to +1.60 | 11 / 11 |
| Unslop findings | 291 | +2.26 pp | −0.39 to +5.01 | −0.67 to +6.49 | 16 / 8 |

Omitting any one project left a deficit of 3–18 cases against characters, a deficit of 0–9 against token counts and a gain of 14–28 over findings. In the same order the 2026 test reached 206, 212, 212 and 179 cases in 26,109 PRs with 769 links. On complete analyses the counts were 304, 312, 309 and 281. In weekly queues they were 334, 330, 334 and 282. At the blocking rule's two allowances a balanced queue of 12,411 PRs reached 618 for triples, 627 for characters and 626 for token counts. The original rule reached 472.

A separate, secondary comparison reached **353** with intent, 340 with its character control, 340 with its token count control and 354 with intent plus two Unslop flags. The intent gain over its character control was 1.22 points (−0.49 to +2.95). These checks do not alter the test of role triples.

## How the comparison works

A case is a merged PR with a later public report of a regression, failure or omission in its behavior within 30 days. At least one accepted citation is required. Repeated reports count once. A product case needs at least one link about runtime behavior, performance, typing, packaging or a public interface. The broader endpoint also includes tooling, tests, documentation sites and build failures. A follow-up can be a PR, an issue or a Git commit. A merged fix is stronger evidence than a report, but neither ensures a true causal connection.

For the intent test, the 39 repositories were held out of fitting and feature design. First-parent history covers January 1, 2025 through November 15, 2026 UTC, with follow-up through December 18. The project cap was 4,500 unique merge SHAs in lexicographic order before file checks. After filtering, the sample contains 51,815 of 69,553 merged PRs. One AI reviewer screened candidate references, with scores hidden. Of 17,040 candidate references, 1,806 links were accepted and 319 uncertain references retained for audit. The [review log](../benchmarks/defects-replication-review.csv) gives the original PR, follow-up and reason for each decision. It omits administrative and unrelated references. The [study plan](../benchmarks/intent-protocol.md) and local SHA-256 locks for [code](../benchmarks/intent-lock.json) and [evidence](../benchmarks/intent-outcomes.json) record the order of the work. This was an internal retrospective test.

Each review queue ranks PRs **within** a repository. The top 10% rounds up separately in each repository, with full commit IDs breaking ties. Recall is the proportion of all linked cases in the queue. Precision is the proportion of queued PRs with a link. Average precision groups tied scores and weights repositories by their number of cases. Comparing gains and losses on the same cases avoids treating two overlapping review lists as independent samples.

For each prespecified comparison the main interval uses 4,000 paired bootstrap draws of project-weeks containing cases. The second interval resamples whole repositories with cases. Rankings and labels stay fixed. The intervals describe this sample. They omit label errors, feature selection, model-fitting variability and defects that were never linked. The primary comparison in the intent study uses the default tokenizer against its matched character control at 10%. All other budgets, subgroups and outcomes are descriptive. A gain over the detector ranking alone could reflect change volume or wording.

### What the controls hold fixed

- **Unslop blocking queue** includes exactly the PRs with a blocking finding from the historical evidence check. A second comparison uses its weakened-test flag. The raw flag has no natural order inside the flagged set.
- **Detector ranking** uses a regularized logistic model of Unslop findings to produce an ordering for arbitrary review fractions. The benchmark runs the [evidence code](../src/defect-model/evidence.ts) with the original change and parent test context. **Size + findings** adds change measurements.
- **Character control** keeps all title overlap, release note and wording signals. It substitutes source and test character volume for operation patterns and test names. Since overlap itself involves tokenization, this contrast isolates the extra edit patterns. **Token count** makes the same substitution using token volume. **Edit patterns alone** removes the message terms and wording from the default score.
- **Combined** adds two binary Unslop indicators to the default. Its corresponding control adds those same indicators to the character version. All scores use the original Git objects. The experiment does not use later descriptions, discussion, authorship or event labels as inputs.

### Where the evidence can mislead

Public follow-up links are a sparse proxy for real defects. Authors may be more likely to reference conspicuous, large, recent or well-described changes. An unlinked PR may be defective. The reviewer did not reproduce every failure. These are convenience samples of public JavaScript and TypeScript projects with surviving history. Results may differ in private projects, other languages, or workflows with different merge messages. The full test allows the fitted comparisons to train on contemporaneous projects. The 2026 replay uses only training outcomes that matured before 2026. Neither test simulates prospective deployment of the feature design. The observed associations cannot tell us whether code was written by AI or how many defects review would prevent.

Added plus deleted lines approximate work. They include generated files, lockfiles, tests and documentation. They do not measure reading time. Dual limits are set separately in each repository. One allocation scans in rank order and skips any indivisible PR exceeding the remaining lines. A second applies the [same line-price search](../src/defect-model/budget.ts) to every method to fill as many slots as possible. Methods can use different amounts of each allowance. Comparing both policies helps expose gains that depend on how the queue is filled.

## What the earlier experiments found

Each row below compares changes containing documented failures at the same number of review slots. The earlier projects were used to explore hundreds of feature combinations. A project used for feature selection can inform the design of a later experiment, but it cannot independently validate it.

| Evaluation | Changes | Cases | Reviews | Token method | Comparison |
|---|---:|---:|---:|---|---|
| Extra changes on three development projects | 1,164 | 96 | 118 | BPE + syntax 26 | Size + findings 24 |
| OpenClaw | 12,356 | 55 | 1,236 | BPE + syntax 23 | Size + findings 25 |
| OpenClaw, by week | 12,356 | 55 | 1,237 | BPE + syntax 28 | Size + findings 28 |
| Six new projects | 16,185 | 615 | 1,623 | BPE + syntax 142 | Size + findings 139 |
| Same six projects | 16,185 | 615 | 1,623 | Distinct identifiers 164 | Source characters 166 |
| Twelve new projects | 19,499 | 442 | 1,955 | Anonymous role triples 156 | Matched characters 159 |
| Twenty new projects | 24,517 | 822 | 2,464 | Edit features 226 | Same model without edits 219 |
| Twenty, 2026 only | 14,378 | 561 | 1,447 | Edit features 151 | Same model without edits 148 |

The first experiment used `o200k_base` and the TypeScript scanner separately. It counted overlapping 2–4 token sequences on each hunk side in JS/TS, keeping source and test code separate. It hashed sequences to 32-bit keys, so collisions are possible. Training retained terms seen in at least five documents, used log term frequency with smoothed inverse document frequency and L2 normalization, and fit regularized logistic regressions. The tokenizer only makes the pieces. The scorer decides how to weight them. A training-free score using the sum of square-root n-gram frequencies divided by three found 162 cases in the six projects. That was below the 166 found by source characters. The BPE + syntax gain over size plus findings was 0.49 percentage points, with a 95% interval of −3.03 to +3.78 points.

The second experiment counted distinct identifiers per file. The third replaced spellings with token roles and weighted existing code, new code and support files separately. The fourth compared exact changes to operations and names. Its 27 gains and 20 losses amounted to +0.85 points (−0.82 to +2.54). These results motivated checking whether a file's unchanged source contributes extra information.

For the fitted context model, sixfold project-grouped **development** checks used 39,235 landings with 1,288 documented cases from 27 projects. The full score recovered 434 cases, the same model using edits alone 423, and the matched baseline 400. A mature-training-only version recovered 291 of 922 cases against 271, but average precision fell from 0.151 to 0.148. These development comparisons include model selection. The later test groups and OpenClaw stayed out of this training pool.

Through the 39-project intent test the samples represent **207,132 distinct landings in 113 repositories**. Overlapping runs, including 2026 slices, appear more than once in the table. Never add their rows together.
