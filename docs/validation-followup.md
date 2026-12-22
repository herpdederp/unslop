# Public validation follow-up

Keep weekly priorities advisory. The additional checks establish how the software behaves on controlled examples and which comparisons the current data supports. Independent review time, precision, recall and incremental value for production incidents remain open.

## What changed

- [Review declarations](weekly-review.md#record-an-intentional-deletion) omit an approved test or assertion loss from weekly priorities. A decision applies to one full landing SHA and finding ID. Other findings, the raw audit and the exit policy remain intact.
- [Later repairs](outcomes.md#find-later-repairs-to-the-same-tests) can identify a subsequent fix touching the same test, even without an explicit reference. Each lead needs review before it contributes to an endpoint.
- The [retrospective](retrospective-size.md) compares size alone with size plus the archived weakening flag. Of six projects and 2,049 PRs, only Kody supported the final-week comparison. Adding the flag raised Brier error from 0.053873 to 0.060565 on the same 159 later PRs. The training rows were selected by an earlier matching exercise, validation status was missing, and an undocumented defect could appear as a zero. This result cannot establish predictive value on a fresh cohort.
- The [evidence request](evidence-request.md) lists the minimum useful examples, measurements and outcome records for checking the remaining claims without sharing an entire private repository.

## Prepare a reserved sample

We checked only revision metadata before fixing the [registered bounds](p1-validation.md#reserved-validation). For each project, count first-parent landings after its [original checkpoint](p1-windows.json). Take the **first** 40, regardless of the date, size or detector output. Leave an incomplete sample untouched. A rewrite or missing parent requires investigation.

| Project | Default branch observed on December 20, 2026 UTC | Later landings | Status |
| --- | --- | ---: | --- |
| [Solid](https://github.com/solidjs/solid) | `12369f247221a19f7e487864b83a1232094f06a7` | 20 | Await 20 more |
| [Rstest](https://github.com/web-infra-dev/rstest) | `cb48155a473eb93863970ba609f1beeb2ddf9433` | 0 | Await 40 more |
| [OpenClaw](https://github.com/openclaw/openclaw) | `5a82a24616417318835f7497f8af8d3c6820ef11` | 784 | 40 sampled, no exclusions |

The OpenClaw range starts after `2f90f0eeb0d882e2a92202c2f2a31f3ac7368e4b` and ends at `04c49567e22160df43c13b8144b436bfc64936f0`. The plan was recorded on December 20 at 22:26:50 UTC. It keeps the original targets and seed and adds an unstratified loss sample covering all 40 complete landings. The latest 30-day follow-up ends January 18, 2027 at 05:03:15 UTC. Any outcome evaluation needs records through at least that time. The packets contain no human judgments.

| Record | SHA-256 digest |
| --- | --- |
| Frozen plan | `205a2f06286377c88aebef1b7bccaf57eea6cf688e10aaa2dd0a224272e805ea` |
| Evaluation study | `03e693a45e8109f007ad6b457984e774a2aeccbbcb10bd09f27bb77c95fc445d` |

Use a trusted checkout, the pinned Git objects and a new directory outside the target repository. The [preparation script](../scripts/prepare-holdout.mjs) runs offline. Replace the project and observed tip for another registered project. Use the full observed tip, even if the selected head will be earlier.

~~~sh
npm run build
node scripts/prepare-holdout.mjs freeze --repo /work/openclaw \
  --project openclaw/openclaw --tip 5a82a24616417318835f7497f8af8d3c6820ef11 \
  --output reports/openclaw-study
node scripts/prepare-holdout.mjs prepare --repo /work/openclaw --output reports/openclaw-study
~~~

The parent directory must exist. If the first command reports missing landings, wait for more public history before preparing the study. The freeze records the ordered SHAs, targets, profile, detector rules, study code, rubric and runtime. The second command verifies these inputs before scanning the frozen range. Keep the original study files and build. Later builds can produce different digests.

Give each reviewer only their own `reviewer-a` or `reviewer-b` folder. Both contain a blank worksheet, instructions and links to the changes against their first parents in blind order. The coordinator keeps `freeze.json` and the entire `coordinator` directory private until both reviews finish. Archive each completed worksheet separately and follow the [scoring protocol](evaluation.md#4-score-and-interpret). Regenerating a worksheet from the saved audit must reproduce its study ID. Blank copies cannot establish review value.

The frozen audit predates the file-growth optimization below. Score the returned worksheets against the saved audit and targets. Keep the archived build with the coordinator files. The new ruleset digest identifies a different build even when the findings agree.

## Verify repository integrations

The public GitHub export used `--hostname github.com --progress` for Rstest on the main branch from December 15, 2026 UTC through December 18 at 14:09:26 UTC. It returned 60 merged PRs and two issues. The offline audit joined 39 of 40 pinned landings to their exact PR merge commits. The remaining landing was left unmatched. No landing had 30 days of follow-up at that cutoff. Private GitHub Enterprise connectivity still requires an authorized deployment. Host selection, link isolation and review deduplication have offline regression coverage.

## Compare later changes to the same tests

The historical replay covered October 1 through November 15, 2026 inclusive in UTC with 30 days of follow-up. Each run used Git alone. The three public archives already had some reviewed links. This makes them useful for checking what the matcher finds and misses. They cannot serve as an independent test of prediction.

| Repository and head | Landings | Complete and mature | Candidate pairs | Matched tests |
| --- | ---: | ---: | ---: | ---: |
| [Hono](https://github.com/honojs/hono/commit/e85c476c9122ce509be4d42e0f0500d45df02597) | 66 | 66 | 0 | 0 |
| [Vitest](https://github.com/vitest-dev/vitest/commit/eb03e649296d7eb08716bb824542d7056e13d74d) | 249 | 246 | 10 | 14 |
| [Query](https://github.com/TanStack/query/commit/40991b1632e48d50b43c0016fdf4253bd78bc62e) | 686 | 677 | 12 | 51 |
| **Total** | **1,001** | **989** | **22** | **65** |

Twelve partial landings were excluded. The 22 pairs connected 17 distinct original commits to 18 later commits. Removing the optional leads left identical outcome reports with the option enabled and disabled. There were no direct Git events. Across the three projects the Git outcome stage took 0.79 and 0.72 seconds with the option off, compared with 22.45 and 22.33 seconds with it on. These two passes reversed order and reused each in-memory audit. Keep the more expensive search opt-in.

Both commits in each pair mapped to public PRs by exact SHA. Among the 22 pairs, two matched previously confirmed product fixes, one had previously been excluded, and 19 had no prior assessment of that exact pair. Both confirmed matches were in the group with no blocking finding. Joining on the original commit alone would have credited another fix incorrectly.

The earlier screen covered 689 eligible originals and 129 distinct candidate pairs, including nine confirmed direct fixes. Of the seven confirmed fixes the matcher did not recover, four shared no test file, two modified different tests in a shared file and one removed or renamed the registration. The screen itself was selective. These counts cannot estimate precision, recall or the predictive value of weakening.

To reproduce the Vitest search, build the CLI and run the following command in a checkout with the pinned objects available. For another row, replace the repository and head with the corresponding commit above.

~~~sh
node dist/src/audit-cli.js --repo /work/vitest \
  --head eb03e649296d7eb08716bb824542d7056e13d74d \
  --from 2026-10-01 --to 2026-11-15 --follow-up-days 30 \
  --git-outcomes --same-test-fixes --json > repairs.json
~~~

Review the original and later diffs for each pair using the file, line and revision references in `outcomes.sameTestFixes`. Check whether the original change introduced the defect. A shared test can also reflect maintenance, a changed requirement or a later unrelated bug.

## Check file growth without repeatedly parsing a file

The first scale run revealed repeated parsing of a large generated file. A single later edit could trigger one full analysis per earlier unresolved growth finding. We stopped that run and excluded its timings. For a revision with only a growth finding, the scanner now stores the introducing parent's line count and counts the new contents once per edited path. It still compares each revision against its own parent. Other findings continue through the full evidence check.

The new count agreed with the old one on 16,386 inputs. We compared full reports before and after the change, excluding only the build-specific ruleset digest. All 53 landings in a [frequently edited Kody range](https://github.com/kody-hq/kody/compare/eac94ad184f99eebef4adc35372517be65ab4a4f...90e663d084f1d6a25c90721170bcab0b4bf1a51e) matched, including 3,947 findings. The run took 66.0 seconds before and 55.9 seconds after the change. Both periods and weekly rankings also matched for all 240 landings in the [original three public windows](p1-windows.json). These were single comparisons under varying machine load. They establish report parity on these samples. They cannot establish a typical speedup.

## Repeat the scale check

Use a local copy of [Kody](https://github.com/kody-hq/kody) with the full history and blobs for the pinned ranges and a new output directory outside it. The [benchmark](../scripts/benchmark-cache.mjs) reads local Git objects and does not execute the target project.

~~~sh
npm run build
node scripts/benchmark-cache.mjs --repo /work/kody \
  --head a7c5df19f7dfee8c18dd47b7ad2e6d954fc8f2e2 \
  --period 1500 --advance 50 --output reports/cache-study
~~~

Each run scans a 1,500-landing current period and its 1,500-landing predecessor. The initial head is 50 first-parent commits behind the supplied head. After the cold and warm passes, advancing both windows by 50 should reuse 2,950 landing analyses. Separate uncached runs at both heads provide the references. The script writes `verified.json` only if full and compact reports individually match the corresponding reference and all expected cache counts hold.

The timer starts inside a fresh Node process after imports. `auditMs` covers setup and the current audit, including changed-line counts and the 30-day Git outcome analysis. `reviewMs` covers the preceding audit and weekly comparison. `serializeMs` covers compact and full JSON serialization. The timer excludes process startup, final hashing and saving measurements. Peak resident memory is the cumulative high-water mark for Node and excludes Git subprocesses. A smaller serialized file does not imply a smaller peak. The optional same-test scan is measured separately.

Each result records `measuredSizes`, the number of mature landings with a known changed-line count. The [CLI comparison test](../test/followup.test.ts) checks this count and compares both report digests with the output of `audit --review --git-outcomes` on the same Git history.

### Observed results

**December 21, 2026 · Unslop `54fe31a`.** With batched Git object checks and reuse of identical requests within each audit, the warm Kody review took **2 min 28 s**. Advancing 50 commits took **10 min 14 s**. Full and compact reports matched their respective uncached SHA-256 digests at both heads. All 469 mature landings at the initial head and all 433 at the advanced head had changed-line counts. The [verified measurements](cache-benchmark-optimized.json) use the same six revision pins, profile, Node and Git versions as the previous study.

| Run | Elapsed seconds | Peak Node MiB | Landing hits | Landing misses | Reused finding checks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial head, no cache | 10,866.6 | 2,601.3 | — | — | — |
| Initial head, cold | 7,603.4 | 2,685.9 | 0 | 3,000 | 0 |
| Initial head, warm | 148.4 | 1,278.9 | 3,000 | 0 | 80,287 |
| Advanced 50, existing cache | 614.3 | 2,298.3 | 2,950 | 50 | 75,921 |
| Advanced 50, no cache | 5,019.6 | 3,299.1 | — | — | — |

The warm pass checked 53,159 Git objects in 25 batches. Those checks confirmed 628 distinct dependency requests across the two periods. Another 1,759 requests reused an answer within the same audit. No cached request required a full dependency lookup. After the advance, 473 dependency manifests added 97.7 MiB to the 246.2 MiB of landing data, bringing the cache to 343.9 MiB (+39.7%).

Compared with the two earlier warm runs, the new warm pass was **5.1–9.4× faster**. The 50-commit advance was **2.1× faster**. The cold pass took 70.8% longer and the two uncached passes took 53.1% and 99.5% longer. These comparisons span different builds and machine loads.

#### Same-build warm comparison

To isolate the two optimizations together, we ran the initial head three more times in fresh processes on `54fe31a`, all using the cache left after the advance. The middle process used a temporary Node import hook to set `cache.tests = (repo) => gitTests(repo)` in the benchmark worker. This makes [the cache](../src/audit/cache.ts) replay each original dependency request with the ordinary Git lookup. The control bypasses the batch and reuse counters, so its zero counters still represent a run with dependency validation enabled.

| Run order | Elapsed seconds | Peak Node MiB | Speedup over per-request checks |
| --- | ---: | ---: | ---: |
| Optimized | 72.7 | 1,473.9 | 10.3× |
| Per-request checks | 748.2 | 2,004.9 | — |
| Optimized | 59.9 | 1,454.2 | 12.5× |

All three reports matched the initial uncached reference in both formats. Each run reused 3,000 landings and 80,287 finding checks. Both optimized repeats checked 53,231 objects in 25 batches using the expanded cache. The two optimized runs averaged **66.3 seconds**, or **91.1% less time** than the control. This is a single comparison on Kody. It does not estimate typical performance across repositories or the effect of either optimization alone.

### Before batching and request reuse

**December 21, 2026 · Unslop `55c9286`.** The warm audit took **23 min 15 s** with all 3,000 landings cached. After advancing 50 commits, the audit took **21 min 30 s** with the existing cache. Compared with the uncached run at each respective head, elapsed time fell by **80.3%** and **48.7%**. Both full and compact JSON matched their uncached SHA-256 digests at each head. The [verified measurements](cache-benchmark.json) include the six revision pins, stage timings, sizes and digests.

| Run | Elapsed seconds | Peak Node MiB | Landing hits | Landing misses | Reused finding checks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial head, no cache | 7,096.3 | 2,820.8 | — | — | — |
| Initial head, cold | 4,452.2 | 2,835.9 | 0 | 3,000 | 0 |
| Initial head, warm | 1,394.9 | 2,113.8 | 3,000 | 0 | 80,287 |
| Advanced 50, existing cache | 1,290.4 | 3,074.1 | 2,950 | 50 | 75,921 |
| Advanced 50, no cache | 2,515.9 | 3,378.5 | — | — | — |

**Warm repeat.** After the five passes, a separate fresh process reran the initial head using a copy of the final cache. It took **756.1 seconds (12 min 36 s)**, 45.8% less time than the first warm pass. Both runs had 3,000 hits, zero misses, 80,287 reused checks and identical full and compact digests. Even the quicker repeat took over 16 times the historical 45.9 seconds. The two observations show how much elapsed time can vary at the same hit count.

The cache held 3,050 JSON files totaling 246.2 MiB after the advance, excluding filesystem overhead. Each file stores a landing analysis and its related finding checks. Even with all landings cached, the audit still reads Git history and blobs, checks the availability of requested source files, and rebuilds the report.

| Current period | Mature with changed-line counts | Pending | Partial or empty | Full JSON bytes | Compact JSON bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial head | 469 of 469 | 980 | 51 | 42,206,747 | 389,574 |
| Advanced 50 | 433 of 433 | 1,016 | 51 | 41,701,036 | 389,270 |

The rerun used Node 24.19.0 and Git 2.55.0.windows.3 on Windows x64. The local shallow clone contained 3,159 first-parent commits at the supplied head, covering all 3,050 needed for these two windows. The six pins and default profile matched the earlier study.

Each row is one fresh process. Available memory fell below 1 GiB during the initial uncached run. The cold pass finished sooner despite computing every landing, and the two uncached times differed substantially. Treat these as observations under varying load. The detector, cache implementation and outcome workload changed between studies, so the timings cannot isolate the cost of the changed-line calculation. The [three smaller replays](accuracy-regressions.md#measurement-and-repeat-audit-validation) measure weekly reviews without outcomes.

### Historical results before changed-line collection

The earlier Windows x64 run used Node 24.19.0 and the same Kody windows. It computed outcomes after the audit and omitted changed-line counts. Its warm pass took 45.9 seconds. Use the [latest measurements](#observed-results) for the complete workload.

| Run | Elapsed seconds | Peak Node MiB | Landing hits | Landing misses | Reused finding checks |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial head, no cache | 2,051.4 | 2,656.6 | — | — | — |
| Initial head, cold | 2,432.6 | 2,581.1 | 0 | 3,000 | 712 |
| Initial head, warm | 45.9 | 1,197.6 | 3,000 | 0 | 79,845 |
| Advanced 50, existing cache | 150.8 | 1,880.9 | 2,950 | 50 | 75,480 |
| Advanced 50, no cache | 1,335.4 | 2,409.6 | — | — | — |

A finding check compares an earlier file revision to later contents. Several landings can revisit the same pair of revisions even on a cold run. These checks are counted separately from whole landings. After the advance the cache contained 90,050 entries totaling 199.7 MiB of JSON, excluding filesystem overhead.

Both full and compact reports matched their respective uncached SHA-256 digests at each head. The initial report was 37,490,682 bytes in full and 187,894 bytes in compact form. After the advance those sizes were 38,151,633 and 187,659 bytes.

Only the current period supplied outcome observations. At the initial head, 469 of 1,500 landings were mature and 980 were pending. At the advanced head, 433 were mature and 1,016 were pending. The other 51 in each period were partial or empty. This exercise checks repeatability and resource use. It cannot establish the accuracy of outcome predictions.
