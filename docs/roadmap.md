# Unslop roadmap

**Goal** — Help an engineering lead find the ten commits most worth reviewing in a week of changes. Each entry should show which behavior may have lost test coverage, where to inspect the change and how certain the evidence is.

Prioritize the local [history audit](audit.md) and [working-tree check](evidence.md). Keep the weekly report advisory. The hosted merge controller and agent hooks remain optional. Any expansion of enforcement needs separate validation and approval.

## Release plan

**Accuracy recovery** — The [regression suite](accuracy-regressions.md) now runs with `npm test` and covers shared setup extraction, call-matcher direction and review priorities. Keep the report advisory pending independent evaluation on fresh history.

The P0 and P1 tools are implemented locally. See the [P0 regression cases](p0-validation.md) and [P1 validation results](p1-validation.md). The version numbers below are proposed release targets. The evaluation tools are available, while timed human review, independent defect records and a reserved validation window are still needed to assess release readiness.

| Milestone | Priority | Deliverable | Ready when |
| --- | --- | --- | --- |
| v0.5.0 | P0 | More accurate test and assertion matching, net counts, Solid, Rstest and Biome support | Both local commands pass the regression cases below, including the combined Solid and Rstest fixture. |
| v0.6.0 | P1 | Ranked weekly report, reusable repository profiles and simpler installation | A reviewer can reproduce a report from two commits and inspect up to ten distinct changes without a hosted service. |
| v0.7.0 | P1 | Co-author attribution and comparisons across agents | Reports explain the source, coverage and uncertainty of each assignment. |
| v0.8.0 | P1 | Independent review and comparison with later defects | Results include misses, review effort and performance on previously unseen history. |
| v1.0.0 | Release decision | Validated standalone CLI and documented compatibility limits | Publish the benchmark results and assess each rule separately before considering optional enforcement. |

## P0 · Distinguish lost checks from refactoring

The [working-tree check](evidence.md#test-and-assertion-counts) and [history audit](audit.md#net-change-and-historical-events) share the same comparison rules. Review unmatched losses even when a package gained tests overall.

- [x] Compare parsed tests across each complete change. Match exact moves first, then unique renames and helper extractions. Check setup, execution conditions, assertion subjects, order and repeated checks.
- [x] Classify assertions as preserved, added, tightened, loosened, removed or uncertain. Keep a changed expected value visible when its meaning requires judgment.
- [x] Show before, after and signed net counts for test declarations and assertions per file, package and commit. Keep unmatched removals visible beside the totals. Count disabled tests separately.
- [x] Calculate the weekly net change from the two endpoint trees. Count historical events separately so repeated edits to the same test do not inflate the final loss. Mark incomplete scans and dynamic cases explicitly.
- [x] Explain confidence using observable facts, such as a unique match, a missing assertion or several possible replacements. Flag suspected migrations and required cleanup for contextual review. Never exempt a change solely because of its title, size or unchanged totals.

### Acceptance cases

| Change | Expected result |
| --- | --- |
| Rename a test and add a stricter check on the same value | Show the rename and strengthening without a spurious deletion. |
| Move a test between files or into a uniquely called helper | Identify the move if the checks survive. Flag ambiguous ownership or changed setup for review. |
| Replace one test with an unrelated one | Show a net change of zero and retain the missing behavior for review. |
| Remove one of two identical assertions | Report one lost occurrence. |
| Replace an exact expectation with a weaker matcher | Identify the original subject and the widened check. |
| Disable an existing test or focus one suite | Show the execution change even when declaration counts are unchanged. |
| Remove half a feature's tests while adding unrelated tests elsewhere | Preserve the feature-level loss and rank the commit for review. |
| Remove obsolete tests during a documented migration | Show the rationale alongside the changes and retain the evidence for review. |

## P0 · Support Solid, Rstest and Biome

Support means both local commands can analyze representative changes without building the target, executing its configuration or installing its dependencies. Verify the two upstream repositories independently and test their combination in a separate application.

### [SolidJS · solidjs/solid](https://github.com/solidjs/solid)

Use Solid's [testing patterns](https://raw.githubusercontent.com/solidjs/solid/main/.cursor/rules/testing-patterns.mdc) and [package scripts](https://github.com/solidjs/solid/blob/main/packages/solid/package.json) to select fixtures. The upstream suite uses Vitest and has separate TypeScript checks.

- [x] Cover JavaScript, TypeScript, JSX and TSX, Vitest globals and imports, reactive primitives under `packages/solid/test/` and DOM rendering under `packages/web/test/`.
- [x] Follow assertions inside `createRoot` callbacks. Preserve the distinction between an initial DOM assertion and the assertion after a signal write and `flush()`. Include cleanup and disposal in the comparison.
- [x] Label negative type tests in `*.type-tests.ts` separately. Keep `@ts-expect-error` visible and distinguish its use in a type fixture from a new suppression in application code.

**Acceptance case** — Rename a TSX test while preserving its setup and checks. Then remove only the post-update DOM assertion. The first edit should produce a rename event and the second should identify the missing check even though the initial assertion remains.

### [Rstest · web-infra-dev/rstest](https://github.com/web-infra-dev/rstest)

Use the [test API](https://rstest.rs/api/runtime-api/test-api/test), [globals](https://rstest.rs/config/test/globals), [mocking utilities](https://rstest.rs/api/runtime-api/rstest/) and [configuration guide](https://rstest.rs/guide/basic/configure-rstest) as the compatibility references.

- [x] Resolve named and aliased imports from `@rstest/core`, including `test`, `it`, `describe`, `expect`, `rs` and `rstest`. Cover enabled globals, shadowed names and unrelated functions with the same names.
- [x] Recognize chained `.skip`, `.only`, `.todo`, `.fails`, `.skipIf` and `.runIf`. Distinguish a runtime `context.skip()` from an unconditional skip. Surface retry, timeout and mock changes.
- [x] Count `.each` and `.for` registrations once. Report changes to statically readable rows separately and mark runtime case counts unknown when the data is dynamic.
- [x] Protect root and nested `rstest.config.{mts,mjs,ts,js,cjs,cts}` files. Cover project lists, setup files, discovery filters and coverage settings. Support custom configuration paths through `--protect`.
- [x] Audit the runner's own history. Read the [project list](https://github.com/web-infra-dev/rstest/blob/main/rstest.config.mts) at the chosen revision. Group package tests, end-to-end fixtures and examples separately so fixtures demonstrating skips remain interpretable.

**Acceptance case** — An aliased Rstest test that changes from active to skipped must remain identifiable. A parameterized test with one removed row should show the lost row without reporting deletion of the whole test.

**Combined case** — Build a small Solid TSX fixture using Rstest and a DOM environment. Compare a harmless retitle, a removed post-update assertion and a newly skipped test. Require the same classifications from the working-tree check and a committed replay.

### Biome and repository settings

- [x] Recognize [Biome suppressions](https://biomejs.dev/guides/suppressions/) in supported source comments, including `biome-ignore`, `biome-ignore-all` and paired `biome-ignore-start` / `biome-ignore-end`. Record scope and rule, count a range once and ignore lookalikes in strings.
- [x] Cover `biome.json` and `biome.jsonc`. Use existing [protected paths](evidence.md#unattended-pipelines) for project-specific lint settings, setup scripts and `**/*-baseline.json`. Test overlapping globs and hidden files.

## P1 · Simplify setup

- [x] Verify clean installs on Node 24.14 and 24.19 against public npm and a local mirror. The [standalone installation guide](cli-install.md) covers the three-dependency archive, reproducibility checks and missing packages.
- [x] Share a caller-supplied [profile](evidence.md#shared-profiles) across both commands. Record its digest in each report. Keep it outside the audited checkout and preserve built-in protections.

## P1 · Make weekly review manageable

The [weekly review](weekly-review.md) ranks **distinct commits** and keeps all underlying findings available. The default [audit](audit.md) still shows up to ten recent outstanding findings.

~~~sh
unslop audit --since 7d --review --top 10 --html > week.html
unslop audit --after "$PREVIOUS_HEAD" --head "$CURRENT_HEAD" --review --json > week.json
~~~

- [x] **Choose the range.** Support an exclusive previous report SHA and an inclusive current head on the same first-parent chain. Record both revisions. Warn on rewritten or incomplete history. Keep time windows for ad hoc runs.
- [x] **Rank commits.** Prioritize disabled existing tests, weakened assertions and concentrated losses with no matching replacement. Group overlapping findings from one removed test. Put ambiguous rewrites and likely migrations in a separate review section. Use a stable tie-breaker and explain every ranking.
- [x] **Explain the evidence.** Include commit, affected package, test name, before and after counts, confidence rationale, status at the end of the period and links to the relevant lines. Point deletions at the parent revision.
- [x] **Show the trend.** Compare net test and assertion changes, disabled tests, weaker matchers, suppressions by tool and protected configuration changes with the previous period. Show skipped paths, outstanding findings and uncertainty. Compare periods under the same rules.
- [x] **Keep outputs consistent.** Provide the same ranking in text, JSON and offline HTML. Show fewer than ten entries when warranted. Preserve the full audit for investigation.

## P1 · Improve agent attribution

The [factory comparisons](factories.md) combine explicit commit mappings, CI records, Git trailers, GitHub PR metadata and author email mappings.

- [x] Read repeated `Co-authored-by` trailers using an explicit, caller-supplied alias map for agents and bots. Preserve multiple contributors and count each commit once in overall totals.
- [x] Show attribution source, confidence, conflicts and the share left unknown. Preserve stronger evidence and distinguish a publishing account from the agent that produced a change.
- [x] Compare similar work by package, task and change size. Show sample sizes and coverage over time. Keep agent identity out of the commit ranking.

## P1 · Measure accuracy and review value

The [benchmark](p1-validation.md) records the paired replays. The [evaluation CLI](evaluation.md) samples landings, reconciles two independent worksheets and compares review lists against [frozen targets](p1-targets.json). A blind model pilot exercised the workflow on Solid. The release assessment still requires independent human labels, timing and later outcomes.

1. Freeze baseline and candidate builds. Record the rules, profiles, Git bounds and environment for each run. Add the acceptance cases above to the permanent regression suite before tuning.
2. Replay pinned history from [OpenClaw](https://github.com/openclaw/openclaw), [Solid](https://github.com/solidjs/solid) and [Rstest](https://github.com/web-infra-dev/rstest). Reserve later, unseen windows for validation.
3. Have reviewers independently label a sample of flagged and unflagged changes, including changes outside the top ten. Separate genuine weakening, legitimate cleanup, preserved behavior and unresolved cases.
4. Compare the shortlist with reviewing the ten most recent eligible commits under the same time budget. Use [outcome analysis](outcomes.md) to investigate whether signals predict independently confirmed regressions, fixes or incidents over equal follow-up periods.

| Measure | How to report it |
| --- | --- |
| Review value | Actionable commits divided by reviewed shortlist entries, with minutes spent and time saved against the baseline |
| Detection quality | Per rule, report the share of flags confirmed (precision), the share of clean changes flagged (false-positive rate) and the share of genuine losses caught (recall). Include denominators, uncertainty and missed cases. |
| Coverage | Skipped paths, uncertain matches, unsupported syntax and unattributed commits |
| Cost | Wall time and peak memory on the same machine and revision range |
| Later defects | Documented defect rates for comparable flagged and unflagged changes, with assessment coverage and pending observations |

Set targets before evaluating the reserved history. Report insufficient evidence when labels or follow-up are incomplete. A lower finding count alone cannot demonstrate better accuracy.

## P2 · Broader analysis

Revisit bare empty `catch` blocks, duplication, complexity, unsafe casts and excessive mocking after the weekly report proves useful. The standalone checker already reports certain discarded errors, casts and mocks. Measure the additional value of each proposed rule against existing linters and repository tooling before adding another source of alerts.
