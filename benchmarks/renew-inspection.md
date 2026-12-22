# Can a later test point to a new defect without a PR reference?

This is a separate diagnostic for the [388-project study](renew-protocol.md). A public link can be missing. Conversely, even when a repair edits a line added by a PR, the problem can predate that PR. Review code and test changes with the ranks hidden to check both possibilities. These inspections cannot change the primary labels or decision.

## Draw

Use the already defined 30-day fix-title, first-parent production line and net assertion increase criteria. For an original PR to enter the draw, the **same follow-up commit** must meet all three criteria. A single repair may touch several original PRs. Keep two groups.

- **Unmentioned** means no candidate reference to the original PR or Git ID in the follow-up search, even among rejected or uncertain references.
- **Named** means this very repair appears in the accepted references to the original PR or its Git ID. An issue alone cannot qualify.

Draw up to 200 unmentioned and 60 named pairs. Order all pairs by ascending SHA-256 of the ASCII string `review-1/ORIGINAL/REPAIR` using lowercase full commit IDs. Keep at most one pair per original and one per repair across both groups, and at most four per project per group. Apply limits greedily in that order. Keep insufficient evidence in the sample. The [draw script](../scripts/token-inspect.mjs) checks the original IDs in order and never reads a score file in draw mode.

## Inspection

After the public outcome lock and before reading the rankings, inspect the original and repair patches, including the code before each change, and the new or changed tests. Use Git content only. Cross-check proposed removed lines with `git blame --first-parent` in the repair parent, looking for the same path, origin and original line number. Inspect the relevant before and after hunks. Keep unavailable, oversized, sensitive and ambiguous evidence in the denominator as unclear. Avoid running code from the repositories. Review the mixed list with group labels hidden. An explicit reference in code, a familiar PR or earlier screening could reveal the group. This is a single AI review, without independent adjudication.

Record one reason and one disposition per pair. Count a newly introduced failure only when a concrete input or state, a wrong result and the corrected expectation are all evident in the code and test, and the original change accounts for the failure. A later requirement, title, comment or assertion count by itself is insufficient.

| Disposition | Evidence |
|---|---|
| regression | The working path existed before the original change. That change broke it and the repair covers the same case. |
| new | The original adds a broken path or feature. The repair and test show what that path should have done. |
| prior | The same defect was present before the original change. |
| unrelated | The test or repair addresses something else, including a subsequent requirement. |
| unclear | The evidence cannot distinguish these, the inputs cannot be reconstructed or inspection would be inappropriate. |

Freeze the dispositions before seeing the rankings. In each group report all dispositions and the number of **regression** and **new** PRs reached by each unchanged primary queue. Verify their selection digests. Report reach on the whole draw as context. This deliberately enriched sample omits most bugs, including fixes without a test increase. The project caps and deduplication also change its composition. Treat these as counts of inspected examples only, without statistical claims or extrapolation to unmarked PRs.
