# Change tokenizer benchmark results

The [study](../../docs/token-changes.md) covered 278,844 pull requests in 386 repositories. Of these, 10,075 had a public report attributing a failure to the change within 30 days. Each ranking selected 28,055 PRs under the same project limits on reviews and changed lines.

The change tokenizer reached 1,976 linked PRs. Unslop findings alone reached 1,651 and findings plus volume and file mix reached 1,904. The 95% interval for the gain over the stronger ranking included zero, so the first [decision step](../renew-protocol.md) failed.

## Reading the saved results

- [Method totals](renew-results.csv) cover all 53 rankings. Gains and losses count linked PRs unique to the change tokenizer or to the comparison method, respectively. The last three numeric columns give the difference in recall and its paired 95% interval in percentage points. The digest identifies the ordered selection of Git IDs.
- [Project totals](renew-projects.csv) give the review and line budgets, cases, and per-method counts. Each method has columns for all linked PRs reached, the product subset and the number of changed lines reviewed.
- [Study summary](renew-summary.json) preserves the aggregate fields of `renew-primary.json`, including the decision, coverage and all 208 paired comparisons. The per-project counts are in the CSV. JSON recall values are fractions.

## Secondary comparisons

| Question | Saved result |
|---|---|
| How do rankings compare at the exact cost of Unslop alerts? | [Alert budgets](renew-flags.json) |
| What changes under different budgets or subsets? | [Sensitivity checks and ranking metrics](renew-checks.json) |
| What if each decision has to be made at landing? | [Arrival decisions](renew-arrivals.json) |
| Does adding tokens to an existing score help? | [Combined rankings](renew-augment.json) |
| What happens for similar changes in one repository? | [Matched comparisons](renew-matched.json) |
| Do later edits, tests and public reports agree? | [Corroboration](renew-corroboration.json) and [blinded sample](renew-inspection.json) |
| Do earlier patches, reporting delays or one project explain the result? | [Training overlap](renew-overlap.json) and [additional checks](renew-robustness.json) |
| What did direct scoring from Git cost? | [Timing sample](renew-speed.json) |

The [review ledger](../defects-renew-review.csv) records accepted and uncertain references. A missing report leaves defect status unknown. The [replay guide](../README.md#change-tokenizer-on-a-separate-roster) describes the full run from Git history. Its generated per-PR scores, local mirrors and caches stay out of version control.
