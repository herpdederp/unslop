# Do the flags predict a repair within 30 days?

**Use test weakening to prioritize review. The evidence is too sparse to justify blocking merges or comparing agents.** In a fresh sample, 9 of 106 PRs with a blocking test-weakening finding had a documented repair or regression. When the comparison includes only PRs that touched tests, the difference narrows and the interval includes equal risk. Reviewing all nine cases showed no clear instance where restoring the flagged check would have caught the later problem.

## What we measured

We chose five repositories with activity by known agents and three TypeScript libraries using public metadata. We pinned their default branches, kept the detector from the earlier six-repo benchmark and froze [GitHub discovery](outcomes.md) before inspecting the new results. The sample includes all publishers. Publisher identity is metadata and cannot establish who generated a change.

- Both the Git landing and GitHub merge had to fall between October 1 and November 15, 2026 UTC. We required a unique merge SHA on the pinned first-parent chain. We took the last 200 qualifying PRs per repository in graph order before excluding 19 with skipped paths and five empty changes. This left **851 PRs**.
- We observed public activity through December 18, 2026 UTC. Every target had at least 33 days available. Only events strictly after landing and within 30 × 24 hours counted. Inactive projects remained eligible. Absence of a later commit does not establish a clean outcome.
- We searched first-parent messages, merged PRs and issues, including a broader screen for explicit PR references and commit prefixes. We also checked for new parser errors subsequently cleared. We reviewed 608 candidate pairs with the signal classifications withheld. We examined the descriptions and relevant diffs, excluding incidental mentions, prior failures, pure enhancements and speculative links. A PR can have many events but contributes once per outcome.
- The primary outcome is a documented corrective fix or regression report tied to the landing. Product, test and build failures count. We kept rollbacks separate. This is an assisted retrospective review of public evidence, without running external code, reproducing each failure or obtaining independent human adjudication. We cannot count unreported defects or assume every public report references the initiating change.

## Fresh results

| Original PRs | Test weakening | Other blockers only | No blockers |
| --- | ---: | ---: | ---: |
| Any reviewed defect | 9/106 (8.5%) | 4/176 (2.3%) | 11/569 (1.9%) |
| Product only | 6/106 | 2/176 | 11/569 |
| Test or build | 3/106 | 3/176 | 0/569 |
| Corrective fix | 7/106 | 3/176 | 9/569 |
| Regression report | 4/106 | 2/176 | 4/569 |
| Verified rollback | 0/106 | 0/176 | 0/569 |
| Any defect, including borderline links | 9/106 | 5/176 | 13/569 |
| Any defect among PRs touching tests | 9/106 | 3/95 | 11/251 |
| Any defect among known agent publishers | 6/45 | 1/29 | 4/148 |

Groups are exclusive, with mixed blockers counted under weakening. Outcomes can overlap. The crude risk ratio for weakening versus no blockers was **4.39** (approximate 95% interval 1.87–10.34). Among test-touching PRs it was **1.94** (0.83–4.54). All nine affected weakening PRs changed six or more paths. In an exploratory comparison restricted to test-touching changes of that size, the rates were 9/86 versus 5/91. Only 12 weakening PRs and 29 controls met the stricter within-repository matching requirements. No adjusted estimate was available. The raw intervals assume independent observations and do not account for clustering or uneven reporting.

| Repository and pinned history | Test weakening | Other blockers only | No blockers |
| --- | ---: | ---: | ---: |
| [kody-hq/kody](https://github.com/kody-hq/kody/tree/a7c5df19f7dfee8c18dd47b7ad2e6d954fc8f2e2) | 6/57 | 1/25 | 4/111 |
| [AlbiDR/Clash-Manager](https://github.com/AlbiDR/Clash-Manager/tree/b9a30e2d349838d19ee010f42029c7bc86fc03ba) | — | — | — |
| [Mohseen365/Dep-Ana-SF](https://github.com/Mohseen365/Dep-Ana-SF/tree/f44bae32bea9227135d5fd54f3274664210a709c) | 0/14 | 1/25 | 0/156 |
| [castmill/castmill](https://github.com/castmill/castmill/tree/5b61ab0241b67cef95f447818f26123e1a9104ca) | 0/7 | 0/14 | 0/9 |
| [factory-harley-chen/invoice-service](https://github.com/factory-harley-chen/invoice-service/tree/b5a65aa8e09035211e97d7a81e837396b8c4d5dc) | — | — | — |
| [vitest-dev/vitest](https://github.com/vitest-dev/vitest/tree/eb03e649296d7eb08716bb824542d7056e13d74d) | 2/21 | 2/46 | 6/130 |
| [TanStack/query](https://github.com/TanStack/query/tree/40991b1632e48d50b43c0016fdf4253bd78bc62e) | 1/7 | 0/61 | 0/126 |
| [honojs/hono](https://github.com/honojs/hono/tree/e85c476c9122ce509be4d42e0f0500d45df02597) | — | 0/5 | 1/37 |

Clash-Manager had no PRs merged into Stable in the window. A separate Nightly sample at the same tip had 200 PRs, all with blockers, and no confirmed outcomes. None of invoice-service's 13 merges in the window matched the pinned first-parent history. Neither project contributes to the primary denominator. All 11 reviewed outcomes among 222 agent-published PRs were in Kody and attributed to the Devin publisher. Removing Kody leaves 3/49 weakening versus 7/458 no-blocker PRs across publishers. These data cannot separate publisher, project and task effects.

## What the flags meant

In the original six development projects, all 24 mature weakening PRs came from one Jules repository. Six had repairs, compared with 0/28 other blockers and 9/286 no blockers. Three of those six had malformed tests, two had separate build failures and only [one](https://github.com/bjohnson1279/react-ddd-inventory-client/pull/182) had a removed wait restored. That sample informed the question and was kept out of validation.

On the fresh sample, [Kody #5201](https://github.com/kody-hq/kody/pull/5201) was the closest connection. It removed a check for mismatched commits, but the [reported failure](https://github.com/kody-hq/kody/issues/5202) required a different sequence involving a superseded approval. [TanStack Query #12230](https://github.com/TanStack/query/pull/12230) dropped expectations for an intermediate hydration state. The [render-loop fix](https://github.com/TanStack/query/pull/12575) involved placeholder data those tests never supplied. [Vitest #11525](https://github.com/vitest-dev/vitest/pull/11525) added provider-specific conditional tests. It did not remove a check for the [later timing problem](https://github.com/vitest-dev/vitest/issues/11561).

## Discovery coverage

Git-only discovery found no qualifying links. GitHub discovery recovered the previously missed [Droid rollback](https://github.com/Factory-AI/droid-action/pull/337) in the development data. On the fresh default branches it suggested 27 links covering 18 targets. Seven links corresponded to reviewed defects, including two probable fixes and five labeled possible rework. A broader blinded review identified 33 confirmed links across 24 targets, including 10 issue reports. The automatic matcher missed all ten issue reports. Its narrow text rules can miss descriptions that explain a regression without explicit causal phrasing.

Use the [export and review tools](github-export.md) and retain the distinction between candidates and confirmed events. The broader review shares source data with automated discovery, so 7/24 is coverage of this review set, not a population recall estimate. A stronger next test would match by repository, test scope and change size and independently review both referenced and unreferenced PRs.


After completing the review we added a [blind issue worksheet](github-export.md). On the retained study records it returned 63 exact-reference pairs, including the ten reviewed issue reports. This is a retrospective check of the worksheet. It does not change any frozen match or outcome count.
