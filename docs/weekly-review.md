# Review a week of changes

Run from a trusted [local CLI installation](cli-install.md) or a built Unslop checkout. Output stays local. Start with the ranked commits, check contextual changes, then use the full history to investigate.

~~~sh
node dist/src/audit-cli.js --repo /work/project --review --since 7d --top 10 --html --github OWNER/REPO > week.html
node dist/src/audit-cli.js --repo /work/project --review --after "$PREVIOUS_HEAD" --head "$CURRENT_HEAD" --json > week.json
node dist/src/audit-cli.js --repo /work/project --review --net-loss-only --top 5 --html > losses.html
node dist/src/audit-cli.js --repo /work/project --review --since 7d --exclude-commit "$IMPORT_SHA" --exclude-path 'vendor/**' --json > scoped.json
~~~

## Choose a reproducible range

- Use the full 40-character SHA from the last report's `head` as `--after`. That revision is excluded. The resolved `--head` is included. The base must be on its first-parent chain. Identical bounds select zero commits. A rewritten or missing base returns exit 2. Fetch missing history and check the previous report before choosing a replacement.
- An exact range ignores timestamps when selecting commits. The dates in its report span the observed committer times. To compare two consecutive reports, pass `--previous-after` with the older report's exclusive base. Otherwise the comparison walks back an equal number of first-parent commits. A missing comparison is labeled unavailable.
- Omit `--after` for time windows. Review mode defaults to seven days. The preceding window contains the same number of inclusive Git seconds and ends immediately before the current window. A duration ends at the committer time of an explicit `--head`, or at the current time if omitted. An explicit `--to` wins. Keep the full head SHA to repeat a relative window. Time selection can have gaps if commit clocks differ from landing order.
- A shallow clone can hide landings with newer timestamps behind an older commit. The review marks each affected time window as partial and names its boundary in `review.current.shallowBoundary` or `review.previous.shallowBoundary`. A boundary inside or newer than a window prevents that window from being audited. Fetch the missing history before comparing periods. Exact SHA ranges remain usable when the clone contains both endpoints and the intervening first-parent chain.
- The checker replays both windows with the current rules and profile. Blockers are assessed as of the end of **each** period. Previously reported counts may change under a new build. Compare the digests before reusing old reports.

## Exclude a bulk import

For a path-specific [measurement comparison](measurement.md), use `--include-path 'apps/shop/**'` and optionally `--exclude-merges`. Multiple include patterns form a union. Exclusions take priority. The last option removes merge commits from the review without adding side-branch commits. Match the resulting SHA sets against the external series. The full JSON lists them in `review.cohorts.previous` and `review.cohorts.current`. This scope applies to the weekly review only.

Repeat `--exclude-commit` with full 40-character first-parent landing SHAs or `--exclude-path` with quoted repository-relative [globs](evidence.md#unattended-pipelines). Each exclusion applies to both review periods, including the eligible list, contextual entries, rankings and trends. Mixed commits retain their other paths. A commit with all its paths excluded drops out. Period boundaries stay fixed.

The full audit still tracks all status transitions, including restorations in an excluded commit. Its findings, endpoint counts, factory reports and `--fail-on-open` result stay unchanged. For a filtered review, net changes sum the retained per-landing deltas so an excluded import cannot reappear in the endpoint comparison. Excluding one side of a move may affect those deltas. Check `review.exclusions`, `excludedCommits` and `excludedPaths` in the review JSON. Use an unfiltered report for evaluation.

## Record an intentional deletion

When a reviewer confirms that a lost check was intentional, remove that specific finding from weekly priorities. Start with the full JSON report. Copy the landing's `commits[].commit` and the finding's `id` from `commits[].findings`. Store decisions in a trusted JSON file outside the audited checkout and its Git metadata. For example, replace these synthetic IDs with the reported values.

~~~json
[
  {
    "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "edit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "reviewer": "qa-1",
    "reason": "The retired endpoint is gone. The replacement has its own contract tests."
  }
]
~~~

~~~sh
unslop audit --repo /work/project --review --since 7d \
  --review-declarations /private/decisions.json --html > reviewed.html
~~~

Use one decision per commit and finding ID. A deleted test and each lost assertion have separate IDs, even when the report groups them together. Duplicate pairs, malformed IDs, blank reasons and invalid reviewer identifiers fail the command. Keep the file under reviewer control. The CLI records the supplied identity without authenticating it.

Only outstanding blocking `test-deletion` and `assertion-removed` findings in the selected current period qualify. Resolved, filtered, stale or unsupported entries count as unmatched. The same edit in a later commit requires a new decision. Undeclared blockers in the same test or commit remain eligible. Ranking and contextual review use the remaining evidence before applying `--top`. Declared losses cannot boost the concentration score or break ties. `--net-loss-only` still uses the measured net test count.

Full JSON records matching decisions in `review.declarations.applied`. The HTML report and `--all` show the reviewer and reason. Share those reports accordingly. Summary JSON keeps counts and a digest of the decision list. Both period totals, raw evidence, outcomes and `--fail-on-open` stay unchanged. Use an unfiltered run without declarations for [evaluation](evaluation.md). [Working-tree declarations](evidence.md#explain-an-intentional-change) have a separate format and effect.

## Read the shortlist

The [paired benchmark](paired-weakening.md) compares the ranking and detector on controlled test edits.

Each commit with at least one undeclared outstanding blocker enters the eligible pool once. Resolved signals, unknown statuses and informational events remain in the full audit. The same ranking appears in text, JSON and HTML. Use `--top` from 1 to 100, default 10. This also caps each additional section in text. JSON and HTML keep every safeguard and contextual entry. Use `--all` for the full text report. With `--github OWNER/REPO`, review links use the introducing parent for deletions. The HTML report works offline. Following an external link contacts GitHub.

**Potential test weakening** (`review.ranked`) contains direct evidence of changed checks. **Safeguard changes** (`review.safeguards`) lists complete, non-contextual commits whose direct signals concern only protected settings, runner behavior, suppressions or baseline allowances. Compact summary JSON gives the safeguard count in `review.safeguards`. Check both sections. A workflow edit can disable important checks. The safeguard list has its own ordering and stays visible with `--net-loss-only`. Mixed commits appear once in the test list with all their evidence. Only direct test signals contribute to their score. The eligible pool and raw severity are unchanged by this split.

By default, the shortlist includes direct evidence even when the test count holds steady or grows. Add `--net-loss-only` to rank only complete commits whose total test count fell across all changed files. The filter runs before `--top` and can omit weakened assertions or newly skipped tests. Text and HTML show a warning. JSON sets `review.netLossOnly` and includes `review.filterNotice`. The eligible pool, contextual review, period comparison, endpoint counts, findings and exit status stay unchanged. Use the unfiltered report for [evaluation](evaluation.md).

Rankings first consider whether the same commit weakens a test and edits production code in that package. A direct weakening with a production change ranks ahead of a test-only change. The review uses the nearest nested `package.json` with a name or dependency declarations. A marker that only sets the module format leaves ownership with the parent. A deleted file uses the parent revision's package. Without a nested owner, area names follow the existing path conventions such as `packages/name`, `apps/name`, `services/name` and the root area. It considers JavaScript and TypeScript paths and excludes tests and common setup, config, fixture and tooling files. Excluded paths cannot supply this priority. The `coChange` list identifies matching areas. The separate `imports` list records direct relative value imports from the test file to a uniquely resolved changed production file on the indicated side. Ambiguous imports, type-only imports, aliases and indirect paths can leave that list empty. Compare the code and test to verify that the test actually exercises the changed behavior.

A caller can mark policy cleanups using [profile subject patterns or PR labels](evidence.md#shared-profiles). These commits rank after other direct entries. Their findings, eligible status and exit behavior stay intact. The `policyCleanup` field records whether a subject or label matched. Within each priority group, the strongest direct signal sets the base score.

In HTML, expand a priority or history row to load its evidence. Search and filters cover the full history, including collapsed rows. Choose **Inspect all findings** to clear the filters and find that commit in the history.

| Strongest direct signal | Points |
| --- | ---: |
| Execution guard, focus, expected failure or runtime skip on an existing registration | 100 |
| Weaker matcher, swallowed failure, unreachable or bypassed assertion, mock of a changed module or self-comparison | 90 |
| Unmatched deletion with at least half of two or more tests lost in one file | 85 |
| Fewer literal parameter rows or property-test trials | 80 |
| Lost test or assertion | 70 |
| Literal assertion | 60 |
| Runner change or interference | 50 |
| Suppression | 40 |
| Protected setting or loosened baseline | 30 |

An extra direct group adds one point, up to nine. A test deletion and its missing assertions share a group by file and scope. Repeated findings in the same group retain their IDs. Ties favor the larger net assertion loss, capped by direct outstanding assertion removals. Next comes the number of direct widened matcher groups, then the later first-parent landing. Widenings of the same subject within one test count once. Text labels removed lines with `(parent)`. The first three loss groups are shown together with stronger evidence. HTML lets you expand the rest. JSON keeps all groups and `--all` includes the full finding history. Commit size, author and agent labels have no weight. Points are priorities for inspection, with no calibrated probability attached.

Incomplete commits and subjects suggesting cleanup or migration go to contextual review. Ambiguous rewrites, new guards and possible migrations between files cannot raise a direct score. If a commit also has independent direct evidence, the underlying contextual evidence remains visible there. These distinctions leave the original blockers and `--fail-on-open` behavior intact.

When a deleted test contains a lost assertion, the group keeps both the registration explanation and its underlying `assertions` with subject, confidence, location and reason where known. A directly observed missing payment check can belong to a contextual group when the replacement registration is ambiguous. This adds no extra score.

Use [optional GitHub review discussions](github-export.md#optional-review-discussions) to look for rationale on the same file. Coverage and capture time describe what was observable. Neither a discussion nor an approval dismisses evidence.

## Interpret changes over time

By default, net test, assertion and disabled counts compare endpoint trees. Weaker matchers, protected changes and suppressions by tool count historical events. Open blockers and outstanding findings describe the end of each period. Check skipped paths, parse errors, dynamic cases, uncertain assertions and gaps before drawing conclusions. The current audit retains every commit and finding. The preceding period is summarized.

Use [factory comparisons](factories.md) for attribution, [independent outcomes](outcomes.md) for later defects and [evaluation worksheets](evaluation.md) for human review. See the [benchmark procedure](p1-validation.md) for the pinned public runs.
