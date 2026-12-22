# Sampling plan for a further test of token-based review

## Selection

The fixed-budget replication missed its first decision step. Preserve its results. Use separate projects for evaluating further development.

1. Keep all 76 unused projects in the [earlier public activity frame](external-frame.json). Use their original pinned tips.
2. Extend that search to lower-starred projects in the same two languages. Use up to 1,000 TypeScript results with 250 to 5,265 stars and up to 600 JavaScript results with 250 to 4,950 stars, in descending star order. The upper cutoffs are one below the earlier minima. Require public, unarchived non-forks, created before January 2025, pushed on or after November 1, 2026 and sized from 500 to 500,000 KiB according to GitHub.
3. Check language, repository identity and usable default-branch pins. Deduplicate names ignoring case against the previous search, earlier mirrors and previous pages. Check that the pinned commit is readable and count commits in the study period and all merged PRs to the default branch. Keep every project with 800 to 20,000 commits and 800 to 30,000 merged PRs. The combined frame is a convenience sample. It overrepresents active projects. Do not replace projects with missing data or no eligible changes.
4. Fix the selected roster and Git tips before collecting PRs. Use the [same eligibility and follow-up rules](priority-protocol.md) for the period from January 1, 2025 through November 15, 2026. Cap the sample at 4,500 distinct first-parent PR landings per project before excluding unsupported files and excessively large changes. Follow up for 30 days, using records through December 18, 2026. Report exclusions and check commit disjointness across earlier studies.

## Separation

Develop the next tokenizer using the earlier projects only. The new Git objects and PR records can be downloaded, tested for eligibility and scanned by the existing measurements in parallel. Keep them out of feature selection, fitting and design comparisons. Record the decision rule and weights before looking at the new evidence. Record the reviewed outcomes with the rankings hidden before comparing the scores. The reviewer is one AI system and the locks are local records without independent timestamps. The outcome measures public failure reports linked to a change. Missing reports leave the actual defect status unknown.
