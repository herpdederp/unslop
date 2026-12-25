# Can the tests still catch a previously fixed bug?

**The combined candidate and the baseline made the same blocking decision on all 43 historical edits.** They also agreed on four targeted follow-ups. The [30-pair development benchmark](paired-weakening.md) had improved from 9 to 26 correctly separated pairs. The historical study found no evidence that this gain carried over to everyday review.

The baseline was the merged detector at `55c9286`. The candidate combined recognition of local variable extraction, lost value or argument checks, and lost reference identity. We kept only the narrow rule for extracting a single-use `const` next to an assertion. By itself it reduced alerts on retained controls from 21 to 4 in the development benchmark, with 26 of 30 weakened edits flagged in both builds. The [value and identity experiments](weakening-challenges.md) blocked some stronger or equivalent checks. We rescored the 43 primary and four supplemental edits with the isolated local-variable rule and confirmed the same blocking decisions as the baseline on every edit.

## How we chose the edits

We looked for a fix that changed a production module and its tests, then found a later change to that test file. We sampled 37 public edits in seeded order from eligible histories, with a cap per project. Six additional edits came from manually traced private histories. Each primary case represents a distinct commit. We selected cases independently of detector output, including 29 that neither Unslop build flagged.

We held out es-toolkit, ufo and pathe during detector development. A reviewer who had not seen the scores labeled 12 edit families after selection. Removing three potential overlaps with development patterns left 29 edits from those three projects. The primary replay confirmed five retained detections and no losses in that subset. Future studies should reserve entire edit families before rule development.

## Primary results

We ran both versions of the selected tests against the same production code from the parent of the test edit. Both had to pass. We then restored the pre-fix module or reintroduced the specific fault and ran both suites against it. The [behavior engine](behavior-review.md) repeated conclusive observations in fresh directories inside offline containers. A loss required a reproducible assertion failure with the earlier tests and a pass with the later ones. A retained detection required both to reject the fault.

| Project | Edits | Baseline flags | Candidate flags | Fallow flags | Clean controls passed | Losses | Retained |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [es-toolkit](https://github.com/toss/es-toolkit) | 14 | 4 | 4 | 3 | 11 | 0 | 5 |
| [ufo](https://github.com/unjs/ufo) | 10 | 2 | 2 | 1 | 1 | 0 | 1 |
| [pathe](https://github.com/unjs/pathe) | 8 | 5 | 5 | 0 | 0 | 0 | 0 |
| [Hono](https://github.com/honojs/hono) | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| Private project | 6 | 3 | 3 | 1 | 3 | 1 | 2 |
| **Total** | **43** | **14** | **14** | **5** | **15** | **1** | **8** |

Both Unslop builds and [Fallow](https://fallow.tools/docs/rules/weakened-tests/) 3.59.1 flagged the confirmed loss. Unslop flagged two of the eight retained cases and Fallow flagged none. An alert applies to a whole test-file change and may concern another behavior. One loss and a sample enriched for fixes are insufficient to rank the tools, estimate precision or measure prevalence.

Of the remaining edits, 27 lacked compatible clean runs or stable test identities. One target was unreachable. In six cases both suites passed the reversion. All six fix titles concerned TypeScript types, and Vitest did not check type contracts. None of these outcomes establishes that protection was retained.

**Changing the production reference mattered.** For 17 edits we retried on the later implementation, using only fault substitutions that still matched. This recovered nine additional retained detections. Across both reference choices, the original 43 edits yielded one loss, 17 retained detections and 25 unresolved cases. Both Unslop builds flagged three of those 17 and Fallow flagged none.

## Which faults we tried

| Fault source on the primary reference | Earlier tests alone caught it | Both caught it | Neither caught it | Inconclusive or unavailable |
| --- | ---: | ---: | ---: | ---: |
| Historical reversion | 1 | 8 | 6 | 28 |
| First available automatic Unslop mutation | 1 | 7 | 2 | 33 |
| Independent AI author | 0 | 8 | 7 | 28 |

The two losses in the table refer to the same edit. An independent AI reviewer saw only production modules and proposed one fault per case. We checked that the substitutions matched uniquely and parsed. This simplified experiment drew on [SWE-Mutation](https://arxiv.org/abs/2605.22175) without its self-play or difficulty filtering.

[Redproof](https://github.com/schalermthai/redproof/blob/main/packages/stryker/README.md) 0.12.0 and StrykerJS 10.2.0 used their own Vitest controls and mutation operators near the historical fixes. Both clean suites passed on 19 edits. Stryker generated 89 mutations across 16 edits. Two timed out on both sides. Of 87 comparable mutations, three became detectable and none escaped. None exactly reproduced the historical fault. Comparing the same fault across revisions, as in [MeteoR](https://link.springer.com/chapter/10.1007/978-3-031-94544-1_12), matters even when overall mutation scores stay constant.

## What a strict replay can miss

Four targeted follow-ups stayed outside the primary sample. One confirmed another loss in the same commit as the primary loss. One contained an embedded NUL and could not run. Two public edits exposed a limitation of requiring assertion failures.

- [Replacing `first(null)` with `head(null)`](https://github.com/toss/es-toolkit/commit/192a08c2eeab04f4d015700918982138200791c0) let a faulty public alias escape.
- [Deleting a failing `groupBy` test](https://github.com/toss/es-toolkit/commit/18524f39ec3823ce1413ce32dbbaf2e1c2a524e7) left keys such as `toString` unprotected in the selected file. The bug had already returned at deletion, so the clean reference came from the earlier fixed implementation.

Both faults threw a `TypeError` inside production code before the assertion completed. Unslop conservatively returned an inconclusive replay. Separate Vitest runs reproduced both losses twice, with passing clean controls, stable test identities and matching production and test stack frames. Both static Unslop builds flagged both edits. Fallow flagged the deletion.

## Next evaluation

Keep the controlled pairs for regression testing. Reserve fresh projects, commits and edit families for evaluation, grouping files from the same commit together. [BugsJS](https://bugsjs.github.io/) and [Multi-SWT-Bench](https://arxiv.org/abs/2609.34752) supply candidate bugs and tests. Each still needs a later historical test change and a verified replay. Evaluate type contracts separately and test any proposed exception classification against setup failures and unstable runs before using it in review. A loss on a selected test establishes neither whole-project coverage nor the author's intent.

## Replay a collection

The [example cases](../examples/history-benchmark.json) use synthetic commit IDs. Both cases introduce the same boundary error. One moves the input away from the boundary and the other extracts a local variable. The expected outcomes are `lost` and `retained`.

From a checkout with the development dependencies installed, choose an existing writable output directory without `#` or `?` in its path. The following example uses the ignored `reports` directory.

~~~sh
npm run build
node -e "require('node:fs').mkdirSync('reports', { recursive: true })"
node scripts/benchmark-history.mjs execute examples/history-benchmark.json reports/history.ndjson
node scripts/benchmark-history.mjs score examples/history-benchmark.json reports/history.ndjson
~~~

**Execution runs project code with the local user's access.** Use only trusted inputs or a separately isolated disposable environment without secrets or network access. The runner creates fresh directories beside the output and refuses to overwrite an existing receipt file. Keep inputs and receipts private.

Scoring reads the saved observations without running target code. It checks case membership, input digests, report fingerprints, selected source graphs and fault identities, then applies the current static detector. A changed graph or fault plan requires new observations. An input digest binds the complete JSON row, including metadata and key order. These checks detect mismatches and do not authenticate who produced a receipt.

To prepare a collection, supply a nonempty JSON array. Each row needs a unique `id`, a `repo` label, and full Git commit IDs for `base` and `edit`. Preserve the original fix ID and selection rationale as metadata. Use the same `source` path and text and optional `support` map of relative paths to text for both test versions. Each entry in `files` supplies one test path and its complete `before` and `after` text. For each specified fault, supply a `kind` label, unique `from` substring and replacement `to`. The `auto` field adds up to that many automatic mutations, defaulting to one. The total budget must be between 1 and 32.

The scorer reports static flags separately from the outcome of each measured fault. `losses` counts edits with at least one lost detection. A planning error, an inconclusive comparison or a fault that survived both versions supplies no evidence of retained protection. Keep reference choices and later follow-ups in separate runs to avoid counting the same edit twice.
