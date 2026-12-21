# Compare measurements across periods

A change in counting rules can reverse a trend. Before combining an external series with an audit, agree on the revision bounds, included paths, excluded imports, treatment of merges, unit and denominator. Record the definition at each endpoint. Recount both sides when a definition changes, or show a break.

## Match the population

~~~sh
unslop audit --repo /work/shop --review --head "$HEAD_SHA" --after "$BASE_SHA" \
  --previous-after "$PRIOR_BASE" --include-path 'apps/shop/**' \
  --exclude-merges --exclude-commit "$IMPORT_SHA" --json > review.json
unslop evaluate trends --audit review.json --metrics measurements.json
~~~

Use `--exclude-merges` only for an external series that excludes merge landings. The audit always follows first parents. If the other series includes commits from side branches, recompute it for the same first-parent landings. A common date range or the same number of rows is insufficient.

Full reports include the selected SHA lists in `review.cohorts`. Build the lists in the measurements file from the external collection itself. Both full and [summary reports](audit.md#repeat-a-large-audit) store a digest of the sorted SHAs for each period. The evaluator compares both sets, disregarding order. Repeated IDs are invalid.

## Describe the measurements

The following example uses synthetic SHAs. Replace the lists and values with the actual observations.

~~~json
{
  "version": 1,
  "previous": ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  "current": ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
  "series": [
    {
      "id": "type-errors",
      "previous": {"unit":"errors","definition":"per-diagnostic","basis":"snapshot","value":12},
      "current": {"unit":"errors","definition":"unique-locations","basis":"snapshot","value":10}
    },
    {
      "id": "new-directives",
      "previous": {"unit":"introduced-directives","definition":"lint-v1","basis":"per-landing","value":3},
      "current": {"unit":"introduced-directives","definition":"lint-v1","basis":"per-landing","value":1}
    }
  ]
}
~~~

Use a stable identifier for each series, unit and definition. Change the definition when the scope, extraction method or deduplication changes. For example, counting scripts loaded at startup by a script picker changes an earlier method that counted only script tags. Archive both builds and rerun the same measurement, or mark different definition IDs. A missing observation is `null`.

- `snapshot` compares levels at the two endpoints. `total` compares sums within each period.
- `per-landing` accepts the numerator for each period. The evaluator divides by the corresponding matched landing count. An empty denominator withholds the result.
- Keep `static-declarations` separate from `executed-cases`. Parameter tables and loops can expand one declaration into multiple runs.
- Keep `suppression-inventory` separate from `introduced-directives`. Deleting a directive reduces the inventory while leaving the earlier introduction in history.

Each series returns a signed delta and direction, or nulls with reasons. The first example has a definition break. The second falls by two per landing if both periods have the matching single SHA. Missing observations, incomplete scans, gaps, cohort mismatches and changed units, definitions or bases suppress comparisons. The evaluator checks the metadata supplied to it. It cannot verify that the external tool used the declared method.

The output also preserves the audit's net static declarations and introduced directives by tool. Neither is a test-run count. Use [independent labels](evaluation.md#measure-preserved-splits-and-real-losses) to assess detection accuracy.
