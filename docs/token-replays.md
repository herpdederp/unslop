# Did the earlier code fail a later example?

A later fix and a new assertion can point at an older bug. We checked which changes actually altered the answer to a later example. This is a diagnostic check on the [356 development projects](token-changes.md#what-changed-during-development), separate from the new evaluation. The sample is too selective for an accuracy estimate.

## What changed

Of 622 calls to whole modules, 245 gave comparable answers on the original landing, just before the follow-up and on the follow-up. In 130, the answer was wrong by the later test's standard at the first two points and right at the last. **79 of those 130 also gave the wrong answer before the original change.** Only eight had previously matched, and seven came from one PR.

| Outcome for whole modules | Examples | Original PRs | Projects | Unslop findings | Findings + volume | BPE windows | BPE count | Code counts | Change tokenizer |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Comparable on the last three versions | 245 | 46 | 25 | 5 | 8 | 14 | 11 | 16 | 16 |
| Different twice, then matched | 130 | 34 | 19 | 4 | 8 | 11 | 9 | 15 | 15 |
| Already different before the change | 79 | 19 | 13 | 2 | 5 | 7 | 6 | 10 | 9 |
| File or export unavailable before the change | 43 | 15 | 13 | 3 | 4 | 4 | 3 | 6 | 7 |
| Matched before the change | 8 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |

The last three rows divide the 130 examples. A PR can have examples in multiple rows. Ranking columns count original PRs reached in the **unchanged** 10% PR and line queues for the entire sample. Each PR counts once in each row. Findings are ranked using the original calibration. An actual Unslop alert and a place in that ranked queue are different events. The code-count control keeps the message, path and file signals. Both it and the tokenizer reached 15 of the 34 PRs.

- [LLM Gateway #2897](https://github.com/mnfst/llm-gateway/pull/2897) tightened domain matching and began treating some company mail domains as consumer mail. The [seven examples](https://github.com/mnfst/llm-gateway/blob/3ce9566e688fc79ba55885ba27bf1a5fd245e748/packages/backend/src/crm-metrics/crm-metrics.filters.spec.ts#L145) matched before that change, failed afterward, and matched again with [#2907](https://github.com/mnfst/llm-gateway/pull/2907). The source file stayed identical between the landing and the parent of the fix. The public report also names the original change. All six rankings in the table missed this regression.
- The other example came from a [Supabase CLI test utility](https://github.com/supabase/cli/commit/0c6c4c9eedbf5544dcbec22b5a9728ece9264fb6). Its [later test](https://github.com/supabase/cli/blob/f54aba073337ead8bbb7f28d213b96074fb432e1/packages/cli-test-helpers/src/normalize.unit.test.ts#L19) asked the function to preserve a version using a new option. Earlier versions ignored that argument. The values really changed, but this alone cannot establish a regression. Unslop's ordinary blocking check flagged the PR.
- The [Super Productivity time parser](https://github.com/super-productivity/super-productivity/commit/c2b8bdc64e397a243b131c89fe04f308addd30d7) returned the wrong value for [`05:99`](https://github.com/super-productivity/super-productivity/blob/6025ccd03249b4d367b46d70823a4c20828f5d13/src/app/util/start-of-next-day.util.spec.ts#L62). The file was new at that path. That gives evidence of an incorrect result without a previously working version at that path.

We separately replayed 182 examples from 63 PRs using isolated functions and their local declarations. 87 changed from two mismatches to a match. Only 13 matched before the original landing. Four of these cover [Orval's handling of quoted parentheses in union types](https://github.com/orval-labs/orval/blob/297d5cf4ebe52f3a2a468c312af5bcd25ace8327/packages/core/src/utils/string.test.ts#L80) after [#2881](https://github.com/orval-labs/orval/pull/2881). The other nine followed [a feature revert in Traycer](https://github.com/traycerai/traycer/commit/d723eb4c7027b5b7af297ccd5b660c71b84ec9f9) motivated by a product decision. Neither PR was selected by the tokenizer or the two Unslop rankings. Function extraction can omit module initialization effects, so these counts stay separate.

## Sample and limits

1. Start with the [line traces](token-defects.md#did-the-follow-up-change-the-original-code) across the earlier 45, 99 and 212 projects. Find 28,108 follow-up commits with a recorded attribution or a fix-like title that replaced an introduced production line within 30 days. Require a source path edited in both commits. This does not require that every example exercise the exact replaced line.
2. Find newly added literal assertions in changed JS/TS tests that import a function from that path. Keep direct calls or a result declared immediately before the assertion. Compare the test with its previous version. The resulting 3,940 candidates include unavailable exports, repeated calls linked to different PRs and code with external dependencies.
3. Restrict to ordinary, non-sensitive logic with a local implementation. Review the repository, path and function list before replay. Keep the same four snapshots and freeze the inputs before joining the results to the review queues. The [ledger](../benchmarks/replay/cases.json) includes unsuccessful observations and the file and line of each assertion, without copying public code or storing literal input values.
4. Evaluate each example twice in fresh contexts, on the first parent of the original change, the change, the first parent of the follow-up and the follow-up. Use the same later arguments and expected value each time. Count definite value differences only. Missing exports, unsupported values, exceptions and inconsistent results stay separate. The project test runner, application state and test fixtures are absent. A new requirement can produce the same pattern as a regression.

## Reproduce the checks

Run this in the checkout with Node 24. It reads only the recorded results.

~~~sh
node benchmarks/replay/verify.mjs
~~~

The four characters in each result follow the snapshots above. `p` means match, `f` different, `m` missing export, `-` unavailable source or function, `e` exception and `?` unresolved. The `bits` field uses the names in the ledger header. `evidence` for a pair can differ from the original PR's overall linked status when there are multiple follow-ups.

To verify the original Git blobs and rebuild every input without running repository code, supply the [mirror map](../benchmarks/README.md) for the 52 projects in the ledger. This requires the exact locked TypeScript dependency and local Git objects including parents.

~~~sh
npm ci
npm run build
node benchmarks/replay/prepare.mjs repos.json
~~~

To repeat execution, review the [runner](../benchmarks/replay/isolated.mjs) and [guest](../benchmarks/replay/guest.cjs) first. This optional command executes **third-party code**. It requires local Docker with the same Linux Node 24.19.0 image already installed, by image ID. The runner verifies all payload hashes first. It uses disposable non-root containers with a read-only filesystem, no network, no host mounts and fixed resource limits. It has no host execution fallback. Only run it on a machine prepared for isolated evaluation.

~~~sh
node benchmarks/replay/isolated.mjs repos.json --docker
~~~
