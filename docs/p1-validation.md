# P1 validation · 19 December 2026 UTC

The local CLI produces repeatable review lists for [Solid](https://github.com/solidjs/solid), [Rstest](https://github.com/web-infra-dev/rstest) and [OpenClaw](https://github.com/openclaw/openclaw). **Review value remains unproven.** The pilot found substantial potential noise. Keep the shortlist advisory.

All 372 automated tests and 11 policy replay cases passed. Type checking, lint, formatting and whitespace checks passed. The browser check on the Solid report verified parent references, the period comparison, navigation from the first ranked entry to all 20 of its findings, filter reset and the contextual list. The extracted standalone archive reproduced the Solid pilot score against the second audit.

## Pinned replays

[The plan](p1-windows.json) specifies three full revisions per repository. Each run selects 40 first-parent commits after the middle revision through the pinned head. The preceding 40 supply the comparison. These equal-size windows span different lengths of time.

The baseline and candidate agreed on the ordered commits, total findings and number of commits with a blocking signal at landing. The candidate uses the subset with blockers still open at period end to select review entries. The overlap column gives the number also in the ten most recent eligible commits.

| History | Findings | With blockers at landing | Ranked | Contextual | Overlap | Net tests, prior → current | Net assertions, prior → current |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Solid | 1,169 | 15 | 10 | 3 | 8 | +77 → +154 | +231 → +536 |
| Rstest | 328 | 13 | 10 | 2 | 8 | +51 → +89 | +166 → +321 |
| OpenClaw | 1,127 | 16 | 10 | 6 | 6 | −15 → +59 | −559 → +197 |

Each worksheet included all 40 current commits. No current files were skipped or reported parse errors. The current periods still contained 26, 572 and 4,160 uncertain assertion comparisons respectively. Those counts include repeated edits. No caller attribution map or CI or PR feed was supplied. All 120 producer assignments remained unknown. No producer comparison is supported by these windows.

## Repeatability and cost

Two passes produced byte-identical baseline JSON, candidate JSON, offline HTML and blank worksheets for each repository. The second build also exposes the evaluator through the common CLI entry point. Only the compiled command dispatchers changed between the candidate snapshots. The rules and scorer stayed the same.

The table reports seconds inside the common audit call and the checker's peak resident memory in KiB at that point. Each pair of numbers gives the first and second runs in order. Separate processes ran on the same Windows x64 machine with an Intel Core Ultra X7 358H, Node 24.19.0 and Git 2.55.0.windows.3. The memory reading includes module loading. It excludes Git child processes. The additional previous-period replay, outcome linking, sampling and HTML output follow the measurement. The baseline ran first on a shared machine. Cache state and load varied considerably, so these observations do not establish a speed advantage.

| History | Baseline seconds | Candidate seconds | Baseline peak KiB | Candidate peak KiB |
| --- | ---: | ---: | ---: | ---: |
| Solid | 42.810 / 10.639 | 10.134 / 16.689 | 537,428 / 539,040 | 516,920 / 552,884 |
| Rstest | 11.078 / 6.973 | 8.911 / 5.984 | 443,320 / 469,676 | 458,112 / 469,560 |
| OpenClaw | 14.414 / 11.573 | 13.180 / 11.789 | 535,516 / 539,976 | 541,336 / 538,504 |

| Frozen input | SHA-256 |
| --- | --- |
| Baseline compiled modules | `1d6a653a63773e2e31e076f4285532023d2d3eafb5d30152b64180cc88f637b5` |
| First candidate compiled modules | `93903073afba92fa41e68955aedf631b51ef358dd24ddc03cc8eea4575a55131` |
| Final candidate compiled modules | `467362fb7f0eb43209b9bde40ea908e8b79cb8d3ea75724cdac49283ee723834` |
| Baseline rules | `92dcb8b660c0b319b9d731735f95f8f267cc382bed6bdc9b44bfb853030fa74a` |
| Candidate rules | `8358017323793fc152555a61cfdc7715cfb81e99057386d673aa1181f158abbc` |
| Shared profile, no additional patterns | `04fb75c25e9f45cba52bf363ac9cd814a3b3987cb067f3a1da2a5400875f2ba9` |
| Dependency lock | `9d58a4345dddec590fa6f75a54caed04e664de0b768bad5a18f6bc1b66a374bb` |
| Standalone archive, 108,674 bytes | `f495c60f80470bd5609825f9889336c725d8ab8fb4fc258ef5273923bd3b876e` |

## Blind worksheet pilot

Two isolated model reviewers assessed the 40 Solid diffs against their first parents without the audit, rankings or each other's answers. The worksheet covered 15 flagged and 25 unflagged changes. They agreed on 35 preserved changes and two cleanups. Three disagreed on classification or actionability. Among the 37 agreements, 14 carried a flag and neither reviewer identified a genuine weakening. In particular, both described the highest-ranked commit, [21e6722](https://github.com/solidjs/solid/commit/21e6722f2d9c5f47eab359b7e3a6856a26419dc1), as cleanup. Inspect the reason a behavior disappeared before treating a concentrated test deletion as harmful.

The models read diffs without executing the upstream projects. Model agreement can reflect shared biases. Human timing was left blank. The scorer returns insufficient evidence for the overall precision, false-positive rate, recall and timed comparison. This exercise verifies the [sampling and scoring workflow](evaluation.md). It supplies no human accuracy or time-savings estimate.

## Later outcomes

The three current windows used a 30-day horizon ending at their pinned heads. All 120 observations were pending. A separate older OpenClaw cohort had enough follow-up. The available local history lacked some blobs for the full day, so the check used a contiguous interval with complete objects, 18:00:00 through 23:29:59 UTC on 16 November 2026.

~~~sh
node dist/src/audit-cli.js --repo /repos/openclaw.git \
  --head 2f90f0eeb0d882e2a92202c2f2a31f3ac7368e4b \
  --from 2026-11-16T18:00:00Z --to 2026-11-16T23:29:59Z \
  --git-outcomes --follow-up-days 30 --json > followup.json
~~~

All 50 landings had 30 days of Git observation. Of those, 27 carried a blocking signal and 23 did not. The Git matcher found no explicit qualifying references in either group. No independent defect or negative assessments were supplied. Relative risk is undefined, and the matched comparison has insufficient data. No conclusion about defect incidence follows from the absence of references. The [outcomes guide](outcomes.md) describes how to add reviewed incident and fix records.

## Reproduce the experiment

Use a trusted checkout, the [installation guide](cli-install.md) and Git repositories containing the pinned commits, parents and blobs. The [benchmark script](../scripts/benchmark-review.mjs) reads the projects through local Git. It never runs their code. Build the baseline in a separate directory under the checkout to reuse the same locked dependencies. The example uses a fresh directory and a new output path.

~~~sh
npm ci --ignore-scripts
npm run build
mkdir -p .work/p1-base reports
git archive 8ddf8e9b87e58446828050786050b87d24587624 src test package.json package-lock.json tsconfig.json | tar -xf - -C .work/p1-base
node node_modules/typescript/bin/tsc -p .work/p1-base/tsconfig.json
node scripts/benchmark-review.mjs --baseline .work/p1-base/dist --candidate dist \
  --plan docs/p1-windows.json --targets docs/p1-targets.json \
  --repo /repos/solid.git --repo /repos/rstest.git --repo /repos/openclaw.git \
  --output reports/study
~~~

Keep the output under the trusted checkout so the frozen modules can resolve dependencies. The script records the plan, environment, profiles, target digest and copies of compiled modules before measurement. It checks the build hashes again after each process exits. The baseline needs time bounds. The script verifies that both builds selected the requested endpoints without gaps and the same ordered commits. Each project gets both JSON audits, a candidate HTML report and a blind worksheet. Keep the manifest, frozen copies and completed worksheets with the study. The [installation matrix](cli-install.md#verified-matrix) covers clean installs and a missing dependency on a local mirror.

## Reserved validation

Reserve the **next 40 first-parent landings** after each pinned head for a separate study. These later windows were excluded from development replays. Before inspecting their diffs, record the actual end SHAs and verify ancestry. If history changes, document the break and select a fresh range. Preserve the [trial targets and seed](p1-targets.json). They require at least 70% precision and recall, at most 10% false positives among clean changes, at least 50% actionable ranked entries and at least one additional action under a shared limit of 3,600 person-seconds per list. These are proposed thresholds for the trial.

Have two independent human reviewers record judgments and time on fresh worksheets. Preserve disagreements, misses and per-rule denominators. Obtain independent follow-up records through each landing's deadline. Keep the study inconclusive where sampling intervals, missing labels or outcome coverage prevent a decision. If rules change after reviewing the results, reserve new history for the next evaluation.
