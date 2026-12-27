# Fix test-move detection and review accuracy

**Status** — The detector, ranking and benchmark changes are implemented. Both commands below run the original controls and all 14 previously failing acceptance cases. Keep the weekly report advisory pending independent validation.

## Run the regression suite

Run both commands from the Unslop checkout on [supported Node 24](cli-install.md).

~~~sh
npm test
npm run test:accuracy
~~~

The first command runs the full suite. The second runs the focused regression tests for detection, review, measurement, outcomes and repeat audits. All cases live in ordinary `.test.ts` files so failures also break the default test run. To isolate the large-project, edited-split and package-area checks after the build, run the following command.

~~~sh
node --test dist/test/check-scale.test.js dist/test/edited-splits.test.js dist/test/package-areas.test.js
~~~

The first complete run of the synthetic suite passed all nine controls. Fourteen acceptance cases failed, with seven covering moves and confidence, five covering matcher direction and two covering review priorities. One of those two specifies a new filter. These are targeted examples, so the pass rate cannot estimate real-world accuracy.

All examples use synthetic source and disposable Git repositories. [The split fixture](../test/split-hooks.ts) scans uncommitted changes, commits those same changes, then compares the resulting audit with the working-tree scan. It checks finding identities, confidence, severity, assertion classifications and net counts.

| Area | Behavior protected | Recovery checks |
| --- | --- | --- |
| [Large projects](../test/check-scale.test.ts) | Batch source reads and retain cross-file effects on unchanged code. | Remove the last importer beyond 64 MiB and inspect inherited findings separately. |
| [Edited splits](../test/edited-splits.test.ts) and [retitles](../test/renames.test.ts) | An extra observation or added field can preserve every original check. | Change a captured value, hook, subject or execution path. Reject ambiguous matches. |
| [Added fields](../test/additive-fields.test.ts) | Compare nested objects and tuples recursively, including disjoint static spreads. | Retain warnings for unknown spreads and replacement of existing exact fields. |
| [Package areas](../test/package-areas.test.ts) | Use the nearest owning manifest for each revision. | Distinguish adjacent packages, same-package changes and direct imports with a unique target. |
| [Flow](../test/flow.test.ts) | Skip line survival and rework on request. | Distinguish unmeasured data from an observed zero in compact and full reports. |
| [Shared setup](../test/split-hooks.test.ts) | An inline split preserves the checks. Dropped hooks, duplicate destinations, dead registrations and unrelated replacements stay visible. | Recognize imported setup, keep a genuine missing assertion and explain uncertain matches. |
| [Mixed setup modules](../test/shared-setup.test.ts) | Bare imports, named fixture imports and local aliases preserve equivalent hooks in splits, joins and renames. | Reject missing teardown, changed mocks, ambiguous modules, shadowed or unused values and duplicate destinations. Compare scoped scans with the full change. |
| [Fixture extraction](../test/shared-setup.test.ts) | Local export lists, spies, hook state and simple factory results can travel with the hooks. | Change a captured value, drop a table row, move an initializer past a hook or delete an unread setup call. Check the source location on unverified moves. |
| [Configuration](../test/config-accuracy.test.ts) | Ordinary package setup, isolated Rstest alias edits and TypeScript path additions are informational. | Keep risky or unreadable settings protected and verify the same exceptions in both CLIs. |
| [Baselines](../test/ratchet.test.ts) | Protected upper bounds report direction and credit reductions. | Track increases on individual keys even when a total falls. Preserve protection for ambiguous data. |
| [Error handling](../test/error-handling.test.ts) | Catch empty handlers and recognize failure results, state changes and configured reporters. | Ignore reports inside nested callbacks and preserve useful promise fallbacks. |
| [Weekly review](../test/review-priorities.test.ts) | Same-package production changes affect rank, cleanup rules lower priority and pinned durations use committer time. | Exclude unrelated paths and keep complete contextual results in JSON and HTML. |
| [Attribution](../test/agent-mappings.test.ts) | Recognized credits are optional and preserve workflow scope. | Exercise exact aliases, lookalikes and caller overrides. |
| [Runner behavior](../test/runner-accuracy.test.ts) | Playwright annotations belong to their test. A positive per-test timeout can be reviewed without blocking. | Retain unconditional skips, deleted assertions, global controls and direct runner interference. |
| [Call assertions](../test/call-matchers.test.ts) | A lost count constraint, a widened existing argument constraint or a changed spy still warrants review. | Compare call count and arguments together in both directions. |
| [Review priorities](../test/review-priorities.test.ts) | Independent blockers remain visible even when the total test count holds steady or grows. | Remove spurious priority markers and filter the shortlist without deleting audit evidence. |
| [Measurement](../test/measurement.test.ts) and [history](../test/audit.test.ts) | Compare rates only for the same landings and counting rules. | Exercise non-merge app changes, interior exclusions and mismatched SHA sets. Withhold trends across definition, unit or basis changes and incomplete periods. |
| [Held-out labels](../test/evaluation.test.ts) | Balanced landings remain review candidates. | Draw independently of findings and compare agreed preserved splits with genuine losses. Withhold rates when labels disagree or support is too low. |
| [Outcomes](../test/holdout.test.ts) | Keep a broken build separate from a production defect. | Enforce equal follow-up, purge training overlap and compare helpful and harmful signals against size and validation controls. Report weak support. |
| [Export](../test/export-outcomes.test.ts) and [links](../test/github-outcomes-cli.test.ts) | Apply the selected GitHub host to paginated export, event identity and offline review. | Reject mismatched hosts, require opt-in for nonpublic data and keep progress off stdout. |
| [Repeat audits](../test/audit-scale.test.ts) | Reuse immutable results while replaying status and ranking. | Compare cold, warm and uncached reports. Invalidate changed profiles, rules and damaged entries. Keep compact output consistent with the full review and exit code. |
| [File growth](../test/growth-recheck.test.ts) | Reuse the line count when growth is the only finding for a file revision. | Check the 100-line threshold, final newlines, multiple earlier revisions, exact moves, deletions, unavailable files and findings that resolve in different orders. |
| [Intentional deletions](../test/intentional-review.test.ts) | Approve individual findings for one landing. | Preserve the remaining evidence, score and exit policy. Reject invalid declarations and keep filtered reports out of evaluation. |
| [Later test repairs](../test/same-test-fixes.test.ts) | Trace the same test across changes while keeping unconfirmed leads out of outcome rates. | Exercise duplicate and dynamic titles, runner changes, restorations, follow-up windows, intervening edits and dismissals. |
| [Public studies](../test/followup.test.ts) and [retrospective](../test/retrospective-size.test.ts) | Bind blind packets to a fixed sample and keep comparisons reproducible. | Reject incomplete or rewritten windows, unsafe benchmark output, inconsistent cache results, duplicate data and overlap across training and evaluation. |

### Additional reference examples

These fixtures run in the same two suites. Each checks a concrete change alongside a control or a case where the evidence is incomplete.

| Area | Expected result | Control or limit |
| --- | --- | --- |
| [Imported test data and helpers](../test/support-history.test.ts) | Removing the zero-price row reaches the unchanged caller in evidence, weekly audit, direct review and behavior planning. | Reordering rows preserves the checks. A cycle or multiple matching modules leaves the result uncertain. |
| [Completion claims](../test/completion-claims.test.ts) | A matching, trusted run needs passing tests to support a pass claim. | An empty Node run can exit successfully. Entirely skipped and uncounted runs also leave the claim unverified. |
| [Runner setup](../test/support-history.test.ts) | An explicit Vitest or Jest setup path exposes a new success exit. | Unrelated scripts, shadowed names and nonzero exits do not establish this finding. |
| [Grouped losses](../test/review-priorities.test.ts) | The lost payment assertion stays visible alongside the ambiguous replacement test. | Score the group once and preserve the registration uncertainty. |
| [Assertion strength](../test/assertion-execution.test.ts) | Dropping a literal field or returning early on the exact failed condition weakens the check. | Reordered fields and unrelated guards do not establish a loss. |
| [Test selection](../test/ci-protections.test.ts) | Identify new project and test-name filters in scripts and workflow steps. | A reporter option carries no selection warning. Never infer a count of lost tests from a filter alone. |
| [Mutation budgets](../test/behavior.test.ts) | Count eligible, selected, attempted, conclusive and pending trials, including truncated runs. | Distinguish zero budget, failed controls and timeouts from completed checks. |
| [External snapshots](../test/snapshot-replay.test.ts) | A matched snapshot follows its suite across both implementations. | A missing or ambiguous owner leaves the replay unresolved. |
| [Rule calibration](../test/audit.test.ts) | Count each affected commit once per rule. | Keep unknown comparisons separate. An empty eligible population has no rate. |
| [Review discussions](../test/review-threads.test.ts) | Match unresolved discussions by merge commit and file, then show coverage for eligible commits. | Exclude unrelated threads and comment text. Declarations can change the shortlist while the audit retains the full evidence. |

The separate [Docker worker tests](../test/worker.integration.ts) also run a real Vitest suite with an unchanged greeting test and two versions of its external snapshot. The four combinations show whether the earlier check still detects the behavior change.

## 1. Restore move detection without hiding changed setup

The original comparison matched unique test bodies across files. P0 added local execution context to the key in [evidence.ts](../src/analysis/evidence.ts). This catches a real loss of setup. It also rejects an unchanged test when its hooks move into a shared module. The original file then appears to lose the test and each of its assertions. The [earlier replay](../test/rename-corpus.test.ts) examines one file per case and cannot exercise this combination.

1. **Find candidates across the entire change.** Keep the existing exact matches first. Index unmatched registrations by runner, body and suite context on each side. Require a unique source and destination. Use a second pass for a unique same-title candidate with a shared execution sequence and a missing check. Never pair by title or net totals alone.
2. **Compare effective hooks.** [Hook resolution](../src/analysis/hook-setup.ts) and [execution tracking](../src/analysis/execution.ts) resolve relative named imports and aliases against the changed files on the correct side of the diff. Track top-level registrations loaded by a bare import or a used named fixture. Support one unconditional, synchronous call to an installer that registers the hooks. Compare these effects on both the per-test and identical-file matching paths. Compare hook type, order, frequency, registering scope, callback body and referenced bindings. A file hook still applies if a nested suite changes its title. Resolve imported names to module and export so a different function named `reset` cannot pass. Parse the files as data. Never execute the target or its configuration.
3. **Handle incomplete evidence explicitly.** An enabled, unique cross-file move with the same checks, input bindings, hooks and ordered effects can include an identical opaque operation or an unchanged external setup import. In the standalone checker, report one informational `test-moved-unverified` per such test and count its assertions as uncertain. A missing or changed operation, ambiguous resolution, a cycle, dropped teardown, skipped tests and unreachable calls must still surface as blockers. The protected-line comparison stays strict.
4. **Count each occurrence once.** For verified moves, preserve the source and destination and credit surviving checks once. For a mixed edit, report only the genuinely unmatched checks at their original parent lines. A helper that contained only verified hooks and was fully inlined should not create a synthetic file-level test deletion. Keep the fallback for unknown test files.
5. **Protect ordering.** A retitle with extra checks can preserve the original sequence. A check moved across a state-changing operation needs review. Never use an unordered set of assertion strings to infer equivalence.

## 2. Correct call-matcher direction

The wildcard shortcut in [assertions.ts](../src/analysis/assertions.ts) predates P0. Adding a partial argument check to a count-only expectation can make the new check stricter. Compute the relationship once and use it for both matching and classification in [evidence.ts](../src/analysis/evidence.ts).

| Same spy, positive expectation | Classification |
| --- | --- |
| Exactly one call → exactly one call with a matching argument | Tightened |
| Exactly one call with a matching argument → exactly one call | Loosened |
| Two calls → exactly one call with a matching argument | Uncertain |
| Exact object argument → a partial check that accepts more object shapes, with the same call count | Loosened |

Normalize `toHaveBeenCalledOnce()` and `toHaveBeenCalledTimes(1)` to the same count. Compare argument constraints only when the count and subject make that comparison meaningful. Handle negation, dynamic counts and incomparable changes conservatively. A new check on a different spy cannot discharge the original one.

## 3. Make review priorities reflect the evidence

- Compute the legacy **Review first** marker in [counts.ts](../src/analysis/counts.ts) after cross-file matches are reconciled. A verified split should leave no concentrated loss. Preserve genuine losses even when other files gained tests.
- Keep uncertain migrations in contextual review. Group a deleted test and its lost checks once for ranking. Keep separate evidence such as an existing test newly marked skipped eligible for the default list.
- Use `--review --net-loss-only` to select complete commits with strictly negative net test counts before applying `--top`. [The CLI](../src/audit-cli.ts) and [shortlist](../src/audit/review.ts) preserve every commit, finding, endpoint and total. Text, JSON and HTML disclose that the filter may omit weakened assertions. The evaluation protocol requires an unfiltered list.
- Break score ties by net assertion loss, independent direct matcher groups and then first-parent recency. Label evidence from the parent and collapse repetitive losses while keeping all IDs in JSON.
- Use `--exclude-commit` or `--exclude-path` to omit imports from both review periods. Verify that the underlying audit and exit status stay intact and that [evaluation](evaluation.md) rejects a filtered sample.

## 4. Control cost and verify accuracy

- The [size check](../test/split-hooks.test.ts) quadruples the number of moved tests. It verifies every move ID in the offline report, allows at most fivefold growth in compact JSON and caps HTML overhead at 64 KiB for this plain fixture. These are synthetic regression limits. They do not measure real-world latency.
- The [pinned benchmark](../scripts/benchmark-review.mjs) separates scanning, preceding-period replay, ranking, outcomes, sampling, rendering, compact bytes and peak memory. It alternates build order on identical inputs and reports medians. Setup and relative import resolution are cached separately for each side of a change. The checker indexes candidate groups and the offline page renders collapsed details on demand.
- Keep the [clean-install checks](cli-install.md#verified-matrix) for both registries and supported Node versions. Diagnose hosted-service failures independently of scanner results.
- Before expanding the rules, run the existing [Solid and Rstest replays](p0-validation.md) and [three-project benchmark](p1-validation.md). Review disagreements in both directions, including changes that lost their last blocker. Sample unflagged commits too. Compare per-rule precision, recall and false positives, then evaluate the shortlist with the [frozen review protocol](evaluation.md). Reserve fresh history for the final decision. Lower alert counts alone cannot establish improved accuracy.

## Public validation follow-up

The [follow-up study](validation-followup.md) records the larger cache benchmark, the public outcome comparisons and the reserved samples. The 22 new regressions bring the focused suite to 217 tests. All 217 passed with Node 24.19.0 on Windows and Linux. The full Windows run passed 608 tests and skipped a case-sensitive filename check that passed separately on Linux. All 11 seeded policy replays passed.

Keep the benchmark and worksheet results separate from estimates of error rates. Two independent human reviewers still need to assess the reserved changes.

## Measurement and repeat audit validation

### December 21, 2026 cache replay

On `55c9286`, all three [pinned histories](p1-windows.json) reused **80 of 80 landings** on a warm run. Each review covered 40 current and 40 preceding first-parent landings. For each project the uncached, cold and warm runs produced identical full JSON. Their compact summaries also matched each other and a separate warm `--summary` run. The [measurements](cache-benchmark.json) record these checks under `weeklyReviews`.

| Project | Uncached seconds | Cold seconds | Warm seconds | Full JSON bytes | Summary JSON bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Solid | 8.15 | 8.21 | 1.58 | 631,746 | 7,832 |
| Rstest | 8.16 | 7.96 | 2.93 | 377,843 | 8,678 |
| OpenClaw | 46.57 | 47.60 | 22.31 | 1,356,615 | 9,313 |

Each time measures one full `audit --review --json --progress` CLI process on Windows x64 with Node 24.19.0, including startup and output capture. The runs used the default profile, the pinned SHA ranges and no outcomes. Report sizes exclude the trailing newline. The [3,000-landing Kody benchmark](validation-followup.md#observed-results) includes Git outcomes and starts timing after imports. Compare times only within the same project and workload.

### Earlier measurement and scale checks

All 195 focused tests passed on both Windows and Linux with Node 24.19.0. This includes 20 new tests for the measurement and scale changes. The full Windows run passed 586 tests with zero failures. The temporary filesystem ignored letter case, so one case-sensitive filename check was skipped there and passed separately on Linux. All 11 seeded policy replays passed.

We replayed the [pinned histories](p1-windows.json) against `155d3da`. Each project contributed 40 current first-parent landings and the preceding 40. All 240 retained the same findings, summary counts, endpoint changes and top-ten review results. For each project the new build produced identical full reports with the cache disabled, empty and warm.

| Project | Reused landings on the warm run | Full JSON bytes | Summary JSON bytes |
| --- | ---: | ---: | ---: |
| Solid | 80 | 630,309 | 6,683 |
| Rstest | 80 | 361,848 | 6,926 |
| OpenClaw | 80 | 1,231,838 | 6,727 |

Byte counts cover the current report with its preceding-period comparison, serialized as compact UTF-8 JSON without a trailing newline. These runs used the default profile and no external outcomes. The measurements describe output size. The audit still reads changed blobs and builds the report in memory.

We installed the CLI archive from its shrinkwrap in a fresh directory and checked that all four direct dependencies resolved locally. A separate Solid replay compared two four-commit ranges and passed the compact review through [trend evaluation](measurement.md). GitHub host tests used offline fixtures. Independent [held-out labels](evaluation.md#measure-preserved-splits-and-real-losses) are still needed to estimate detection accuracy.

## Shared setup and review validation

All 102 focused cases passed on Windows and Linux with Node 24.19.0. The full Windows run passed 566 tests and skipped one check because the temporary directory ignored letter case. That check passed separately on Linux. All 11 seeded policy replays passed.

We compared the fixes with `a48c79e` on the [pinned windows](p1-windows.json) for Solid, Rstest and OpenClaw. Each project contributed 40 current first-parent landings and the preceding 40. Reversing build order reproduced each build's reports. Across the 240 landings, 21 positive per-test timeout findings became informational. Every other blocking finding kept its ID and severity. No landing gained its first blocker or lost its last one.

Each current top ten retained the same commits. Two Rstest entries changed order. The local clones had shallow boundaries, so the current reports were marked partial. Both periods had zero skipped paths, parse errors or history gaps inside the pinned windows. These comparisons check for regressions. Measuring precision and recall still requires independent labels.

## Original recovery validation

At the original recovery checkpoint, the focused command passed all 33 tests. The suite includes the original nine controls, the 14 cases that failed on the pre-fix build and ten additional checks. One extra regression came from reviewing the first Solid replay. Changing a suite title had incorrectly invalidated hooks registered at file scope. A separate check still detects a hook moving from the file into a suite. All 437 tests in the full run and all 11 seeded policy replays passed. The separate 126-case rename corpus still recognized 11 of the 103 reviewed preserved tests.

### Pinned 80-commit comparisons

Both builds read the same first-parent history and produced identical endpoint inventories. Neither history had a skipped or incomplete commit.

| Project | Findings before → after | Blocking findings before → after | Commits with blockers before → after |
| --- | ---: | ---: | ---: |
| Solid | 1,371 → 1,377 | 90 → 90 | 28 → 28 |
| Rstest | 445 → 445 | 80 → 80 | 20 → 20 |

The only changed landing was [Solid e666371](https://github.com/solidjs/solid/commit/e666371cc255035693fdcaf223452b617fe85098). A helper moved to a different import and changed which store it reads. Six files gained informational setup notices and 76 assertions shifted from preserved to uncertain. The checks still exist. No commit gained its first blocker or lost its last blocker. Four sampled changes with no findings added coverage while retaining the old checks.

### Three-project benchmark

The [pinned windows](p1-windows.json) use 40 current commits and the preceding 40 per project. The three unfiltered top-ten lists were unchanged, and the same commits had blockers at landing and at period end. The only current-period difference was the Solid setup change above. The optional net-loss filter retained one ranked commit in Solid, none in Rstest and one in OpenClaw. Each embedded report kept all 40 current commits.

Each pair below compares the pre-fix build with the recovery build. Times and peak worker memory are medians of two passes in alternating order on Node 24.19.0 for Windows. Tests and other replays were running concurrently, so the timings do not establish a speed change. Worker memory excludes Git child processes. The candidate used more peak memory on all three samples, especially OpenClaw. Profile the largest window on an idle machine before drawing a performance conclusion.

| Project | Current scan, seconds | Prior replay, seconds | Worker peak, KiB | Compact JSON, bytes | Offline HTML, bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Solid | 15.11 → 23.60 | 14.03 → 18.12 | 634,208 → 683,574 | 711,423 → 722,145 | 768,145 → 780,515 |
| Rstest | 27.56 → 14.57 | 15.79 → 6.48 | 471,528 → 475,320 | 448,436 → 453,635 | 500,802 → 507,648 |
| OpenClaw | 26.10 → 25.95 | 35.04 → 30.02 | 828,710 → 1,002,442 | 1,332,409 → 1,337,608 | 1,384,629 → 1,391,475 |

### Installation and repeatability

The [clean-install matrix](cli-install.md#verified-matrix) passed on Node 24.14.0 and 24.19.0 with npm 11.17.0. Each runtime installed the full project from public npm and a loopback mirror. The smaller CLI installed from public npm and the mirror with one full-project dependency deliberately missing. The two CLI archives were byte-identical at 122,837 bytes, SHA-256 `e24135bc778f9f8c26f4e92fb031f8ba27b713e4993cbeb54f8bc9231b1c8f92`. These checks cover the simulated registry failure. A particular private registry's authentication and network policy need separate verification.

To repeat the timing comparison, keep the compiled pre-fix build in a separate directory. Run from the candidate checkout with a new output directory and the local clones in plan order.

~~~sh
node scripts/benchmark-review.mjs \
  --baseline .work/accuracy-baseline/dist --candidate dist \
  --plan docs/p1-windows.json --targets docs/p1-targets.json \
  --repo /work/solid --repo /work/rstest --repo /work/openclaw \
  --repeats 2 --output reports/accuracy-replay
~~~

The script freezes the inputs, reverses run order on the second pass and requires identical results across passes for each build. See `manifest.json` for stage medians and the per-project `*.changes.json` files for finding, classification and ranking changes.

### Limits of the comparison

The [earlier Solid pilot](p1-validation.md#blind-worksheet-pilot) used model reviewers. Replaying the original worksheets against their original report reproduced the score. The recovery build selected the same ranked commits in the same order and the same flagged commits for each of the eleven rules. Of the 37 changes both reviewers considered preserved or cleanup, 14 still had a flag. Runner findings accounted for 11 of those changes. Four had assertion removals, three had test deletions, one had a suppression and one had runner interference. The groups overlap.

The reviewers agreed on no positive cases and disagreed on three changes. This leaves recall unmeasured and the precision and false-positive estimates inconclusive under the frozen protocol. A fresh, independently timed review is still required. The original labels remain bound to their own study. Reserved history was left untouched.
